package com.loyshowdown.feature.battleui

import android.app.Application
import android.graphics.Bitmap
import android.os.Build
import android.util.Log
import java.io.File
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import com.loyshowdown.feature.battleui.contract.describe
import com.loyshowdown.feature.battleui.contract.FloatingAssistantCoinContract
import com.loyshowdown.feature.battleui.contract.MatchRecognizedPet
import com.loyshowdown.feature.battleui.contract.TeamMatchContract
import com.loyshowdown.feature.battleui.trace.BannerTraceRecorder
import com.loyshowdown.feature.battleui.contract.TeamMatchResult
import com.loyshowdown.feature.battleui.contract.FloatingBattleSessionContract
import com.loyshowdown.core.data.service.NameNormalizer
import com.loyshowdown.core.data.service.OcrServiceContract
import com.loyshowdown.feature.battleui.contract.RecognitionServiceContract
import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract
import com.loyshowdown.feature.battleui.contract.SampleContributorContract
import com.loyshowdown.feature.battleui.contract.SceneVoterContract
import com.loyshowdown.feature.battleui.contract.ScreenshotServiceContract
import dagger.hilt.android.lifecycle.HiltViewModel
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.initTemplates
import uniffi.loy_showdown_ffi.initMaskedTemplates
import uniffi.loy_showdown_ffi.initDigitTemplates
import uniffi.loy_showdown_ffi.recognizeDigits

/**
 * 阵容识别 ViewModel — 编排截图 → OCR → Rust Core 识别管线的完整流程。
 *
 * Phase 0 Spike 目标：
 * 1. 截图 → OCR → Rust Core 场景检测 + 阵容识别
 * 2. 识别结果通过 StateFlow 暴露给 UI
 * 3. 端到端延迟 < 3s
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞 UniFFI）
 */
@HiltViewModel
class LineupRecognitionViewModel @Inject constructor(
    private val application: Application,
    private val coinContract: FloatingAssistantCoinContract,
    private val screenshotService: ScreenshotServiceContract,
    private val ocrService: OcrServiceContract,
    private val recognitionService: RecognitionServiceContract,
    private val regionLoader: RegionConfigLoaderContract,
    private val bannerParser: BattleBannerParserContract,
    private val sceneVoter: SceneVoterContract<String>,
    val battleSession: FloatingBattleSessionContract,
    private val teamMatchContract: TeamMatchContract,
    /** 样本贡献器（B 批：对局代表帧 + 标定值回流；门禁在其内部，未开则静默不入队）。 */
    private val sampleContributor: SampleContributorContract,
    /** B13（ADR-203 D8）：assistant_rank_vision 埋点（每局首发界面探测一次）。 */
    private val eventTrackRepository: com.loyshowdown.core.data.repository.EventTrackRepository,
) : ViewModel() {

    companion object {
        private const val TAG = "LineupRecognitionVM"
        private const val INDEX_ASSET = "data/head_template_index.json"
        private const val BIN_ASSET = "data/head_templates.bin"
        private const val MASKED_INDEX_ASSET = "data/head-templates_template_index.json"
        private const val MASKED_BIN_ASSET = "data/head-templates_templates.bin"
        private const val DIGIT_INDEX_ASSET = "data/digit_template_index.json"
        private const val DIGIT_BIN_ASSET = "data/digit_templates.bin"
        /** 手动识别看门狗上限（2026-08-27）：正常分段耗时总和 < 5s，取 20s 纯兜底极端挂死。 */
        private const val RECOGNITION_TIMEOUT_MS = 20_000L
        /** 识别验证样本数量上限（实施规范 v1 §4.1，超限删最旧；PNG 无损单张较大，防磁盘膨胀）。 */
        private const val MAX_VERIFY_SAMPLES = 500
        /** 对局中场景（实时性 v2 场景内刷新适用范围：标签未变但画面变化时仍驱动精细识别）。 */
        private val BATTLE_SCENES = setOf("battle_4skills", "battle_7skills")
        /** 场景内刷新排除帧：阶段边界场景必须走正常投票流转，禁止用旧 battle_* 场景覆盖驱动。 */
        private val REFRESH_EXCLUDED_SCENES = setOf("starter_select", "battle_result")
        /**
         * 对局代表帧场景集合（B 批 §3.3 / D2）：首发选择 / 两档技能预备 / 结算。
         *
         * 横幅帧不在本集合内——横幅与场景判定**解耦**（可能落在任意场景标签下），
         * 由 `bannerEvents` 非空触发，采集侧另立 `banner` 合成键。
         */
        private val REPRESENTATIVE_SCENES = setOf(
            "starter_select", "battle_4skills", "battle_7skills", "battle_result",
        )
        /** 处于对局上下文中的场景（刷新「最近战斗帧」时间戳，驱动对局外收尾，2026-08-30）。 */
        private val ACTIVE_BATTLE_SCENES = setOf(
            "starter_select", "battle_4skills", "battle_7skills", "battle_result",
        )
        /** 对局外收尾阈值（2026-08-30）：会话在 BATTLE/RESULT 却这么久未识别到战斗场景 → 丢弃对局。 */
        private const val STALE_BATTLE_TIMEOUT_MS = 15_000L
        private var templatesLoaded = false

        /**
         * 加载头像模板到 Rust Core 全局识别管线（仅首次生效）。
         *
         * OnceLock 语义确保仅首次调用实际生效，后续调用静默忽略。
         * 失败时记录警告日志，不影响识别流程（仅无头像匹配）。
         */
        private fun ensureTemplates(context: android.content.Context) {
            if (templatesLoaded) return
            try {
                val indexJson = context.assets.open(INDEX_ASSET).use { input ->
                    input.bufferedReader().readText()
                }
                val binData = context.assets.open(BIN_ASSET).use { input ->
                    input.readBytes()
                }
                val count = initTemplates(indexJson, binData)
                Log.i(TAG, "头像模板加载完成: count=$count")
                templatesLoaded = true
            } catch (e: Exception) {
                Log.w(TAG, "头像模板加载失败（不影响识别，仅无头像匹配）: ${e.message}")
                templatesLoaded = true // 标记已尝试，避免重复失败日志
            }
        }

        /**
         * 加载掩码模板（ADR-033 Phase 2）到 Rust Core 全局识别管线（仅首次生效）。
         *
         * 读取 `data/head-templates_template_index.json`（索引，含 colorFingerprint 两级定位字段）
         * 与 `data/head-templates_templates.bin`（每模板 4608 字节 = 2304 灰度 + 2304 掩码连续存储），
         * 调用 [initMaskedTemplates] 传入全局识别管线。加载成功时 Rust 侧自动置 `use_masked=true`，
         * 使 [recognizeLineup] 走掩码 NCC 匹配路径；失败（B10）保持 `use_masked=false`、
         * 自动回退同源模板路径，本方法仅 log、不阻断识别。
         *
         * OnceLock 语义确保仅首次调用实际生效，后续调用静默忽略（与 [ensureTemplates] 同构）。
         */
        private fun ensureMaskedTemplates(context: android.content.Context) {
            if (maskedTemplatesLoaded) return
            try {
                val indexJson = context.assets.open(MASKED_INDEX_ASSET).use { input ->
                    input.bufferedReader().readText()
                }
                val binData = context.assets.open(MASKED_BIN_ASSET).use { input ->
                    input.readBytes()
                }
                val count = initMaskedTemplates(indexJson, binData).toInt()
                Log.i(TAG, "掩码模板加载完成: count=$count (use_masked=${count > 0})")
                maskedTemplatesLoaded = true
            } catch (e: Exception) {
                // B10：失败不崩溃，Rust 侧自动回退同源模板路径。
                Log.w(TAG, "掩码模板加载失败（自动回退同源模板路径,B10）: ${e.message}")
                maskedTemplatesLoaded = true // 标记已尝试，避免重复失败日志
            }
        }

        /**
         * 加载数字模板到 Rust Core（BattleCD 位图字体，0-9 NCC 匹配）。
         *
         * 与 [ensureTemplates] 同构；失败不阻断识别（仅无数字匹配）。
         * init_digit_templates 仅首次生效。
         */
        private fun ensureDigitTemplates(context: android.content.Context) {
            if (digitTemplatesLoaded) return
            try {
                val indexJson = context.assets.open(DIGIT_INDEX_ASSET).use { input ->
                    input.bufferedReader().readText()
                }
                val binData = context.assets.open(DIGIT_BIN_ASSET).use { input ->
                    input.readBytes()
                }
                val count = initDigitTemplates(indexJson, binData)
                Log.i(TAG, "数字模板加载完成: count=$count")
                digitTemplatesLoaded = true
            } catch (e: Exception) {
                Log.w(TAG, "数字模板加载失败（不影响识别，仅无数字匹配）: ${e.message}")
                digitTemplatesLoaded = true
            }
        }

        private var maskedTemplatesLoaded = false
        private var digitTemplatesLoaded = false
    }

    // ── 状态 ──
    data class UiState(
        val isRecognizing: Boolean = false,
        val result: RecognitionResult? = null,
        val error: String? = null,
        val screenshot: Bitmap? = null,
        /**
         * 样本贡献引导弹窗触发信号（Sticky，2026-08-24 方案2）。
         *
         * 用户决策：对局中单次识别不弹，仅当**首场完整对局流程结束**（识别到 battle_result
         * 结算界面、经 [driveBattleSession] 写完对局历史）后置 true，此后保持不再复位；
         * 配合 [SettingsDataStore.sampleOnboardingShownFlow] 的一次性展示标记，
         * 保证每个安装只引导一次。悬浮球手动/自动两条识别路径共用同一 VM 实例。
         */
        val sampleOnboardingEligible: Boolean = false,
    )

    data class RecognitionResult(
        val myTeam: List<RecognizedPet>,
        val enemyTeam: List<RecognizedPet>,
        val sceneType: String,
        /** 段位等级（§4.2）："master_below"/"master_above"/"unknown"。 */
        val tier: String,
        val confidence: Double,
        val ocrText: String,
        val elapsedMs: Long,
        /** 区域文本键值对（region_texts_json 解析结果，§4.1 起供结算/首发玩家名提取）。 */
        val regionTexts: Map<String, String> = emptyMap(),
        /** 数字区模板匹配结果（BattleCD 0-9 NCC：skill_N_damage/hp_percent/pet_energy → "379"）。 */
        val digitValues: Map<String, String> = emptyMap(),
        /** 我方队伍匹配结果（按置信度降序，由 [TeamMatchContract] 产出）。 */
        val teamMatches: List<TeamMatchResult> = emptyList(),
        /** 全局 OCR 文本框（截图像素坐标，debug overlay 叠加定位用，2026-08-29）。 */
        val ocrTextBoxes: List<OcrServiceContract.OcrTextBox> = emptyList(),
    )

    data class RecognizedPet(
        val name: String,
        val displayName: String? = null,
        /** 形态业务键 form_uid 字符串（空串=未解析；2026-09-07 由 Int 改 String，对齐 contract）。 */
        val formId: String,
        /** 形态名（命中模板 form 字段，空串=默认形态；form 级识别 2026-08-27）。 */
        val formName: String = "",
        val skills: List<String>,
        val hpPercent: Double? = null,
        /**
         * 槽位头像匹配置信度（ffi recognize_lineup 返回；识别验证导出用，实施规范 v1 §3.2）。
         */
        val confidence: Double = 0.0,
        /**
         * 该槽是否为随机精灵（Rust v2 问号角标像素判定透传，2026-09-08）。
         * true = 随机占位（无确定精灵，不参与头像/阵容匹配与引擎带入），面板显示「随机」。
         */
        val isRandom: Boolean = false,
    )

    /**
     * 横幅识别流 JSONL 落盘器（ADR-103 批 A2）：进程级单例，异步追加
     * `filesDir/banners/banner_trace.jsonl`（含门控失败行 = 错字表增补原料；本机不上传）。
     */
    private val bannerTrace: BannerTraceRecorder by lazy { BannerTraceRecorder.default(application) }

    private val _uiState = MutableStateFlow(UiState())

    /** 最近一次识别到战斗场景的时间戳（对局外收尾基准，2026-08-30；0=尚无基准）。 */
    private var lastBattleSceneAtMs = 0L

    /**
     * B13：assistant_rank_vision 本局已上报标记（每局一次）。
     * 新对局的两个 `battleSession.reset()` 复位点（对局外收尾 / 新对局首发页）清零。
     */
    private var rankVisionReported = false
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /**
     * 样本贡献引导弹窗开关（壳层唯一消费信号，布尔派生流）。
     * App 壳层只订阅此流而非整个 [uiState]：识别会话期间 [UiState] 高频发射
     * （识别进度/截图/结果等十余处 `copy`），整包订阅会让任一次发射连锁重组整个
     * App 壳。初始 false 与 [UiState.sampleOnboardingEligible] 缺省一致。
     */
    val sampleOnboardingEligible: StateFlow<Boolean> = _uiState
        .map { it.sampleOnboardingEligible }
        .stateIn(viewModelScope, SharingStarted.Lazily, false)

    // ── B 批（2026-09-10）· 对局代表帧采集状态 ────────────────────────

    /**
     * 本局已采集代表帧的场景键（一局一场景一帧，防同场景重复入队）。
     * 会话切换（[battleSession] 的 `startedAt` 变化 = 新对局）时清空。
     */
    private val capturedFrameScenes = mutableSetOf<String>()

    /** [capturedFrameScenes] 对应的对局标识（= `battleSession.data.startedAt`，0=未对齐）。 */
    private var capturedFrameSessionAt = 0L

    /**
     * **本局横幅技能闭集**（累积池，ADR-099 闭集对齐 · Android 同构 = ADR-103 批 A1）：
     * 识别出的双方**实际携带技能**（[UiState.result] 的 myTeam/enemyTeam 各槽 skills）
     * 按局累积去重——首发整队识别建立底集，对局中场景内刷新持续补充（新精灵/换人技能）。
     *
     * 语义对齐桌面「协议当局技能池」（实际携带技，非图鉴全学习面）：闭集越紧对齐越准，
     * G5 携带率默认技是猜测值**不入池**（宁缺勿错，防猜测名拉偏对齐——L1-019）。
     * 对局切换（startedAt 变化）时清空。
     */
    private val bannerSkillPool = linkedSetOf<String>()

    /** [bannerSkillPool] 对应的对局标识（同 [capturedFrameSessionAt] 模式）。 */
    private var bannerSkillPoolSessionAt = 0L

    /**
     * 当前对局会话 id（B 批：样本按局归包，供训练侧聚合）。
     *
     * 由 [battleSession] 的 `startedAt` 派生（F5 统一执行态与业务态：会话开始时刻即对局标识，
     * 不另立第二真相）；未开局（startedAt=0）返回空串。MainActivity 上报纠正帧样本时取同一值。
     */
    val currentSessionId: String
        get() = battleSession.data.startedAt.takeIf { it > 0 }?.let { "s$it" } ?: ""

    /** 应用版本名（样本 meta；不依赖各模块 BuildConfig 生成开关）。 */
    private val appVersion: String by lazy {
        runCatching {
            application.packageManager.getPackageInfo(application.packageName, 0).versionName
        }.getOrNull().orEmpty()
    }
    /**
     * 自动记录单轮识别完成回调（由 MainActivity 注入为 floatingService.notifyAutoRecognitionDone）。
     *
     * 每次 [recognizeFromAutoScreenshot] 完成与否都会回调一次，用于复位轮询防重入
     * 并决定下一轮节奏；参数 = 本轮是否稳定识别到对局场景（空闲降频判断）。
     */
    var onAutoRecognitionDone: ((Boolean) -> Unit)? = null

    /**
     * 对局态变化回调（会话态驱动轮询节奏，2026-09-10）。
     *
     * 每次自动识别完成后，若 [battleSession.inBattle] 相较上次上报发生变化即回调一次，
     * 参数 = 当前是否在对局中。MainActivity 转发到 FloatingBallService（AutoRecordPoller），
     * 使对局中恒定 200ms 轮询、**永不降频**——横幅/技能面板仅在动画瞬间可见，档位一旦被
     * 单帧误判坠到 3s/8s，动画段整段漏拍 → 回合推不动。
     */
    var onBattleActiveChanged: ((Boolean) -> Unit)? = null

    /** 上次上报的对局态（去重，仅在翻转时回调 [onBattleActiveChanged]）。 */
    private var lastReportedInBattle = false

    /**
     * 上报对局态（[battleSession.inBattle]）变化，仅在翻转时回调 [onBattleActiveChanged]。
     *
     * 由自动识别路径在驱动完会话后调用——以会话相位为唯一真相（L1-018），避免用单帧
     * detectedBattle 结果驱动降频导致误判。
     */
    private fun reportBattleActiveIfChanged() {
        val inBattle = battleSession.inBattle
        if (inBattle == lastReportedInBattle) return
        lastReportedInBattle = inBattle
        Log.i(TAG, "对局态变化: inBattle=$inBattle（会话 phase=${battleSession.phase}）")
        onBattleActiveChanged?.invoke(inBattle)
    }

    /**
     * 自动记录模式「稳定对局帧」识别结果回调（由 MainActivity 注入，驱动自动引擎，实施规范 v1 §5.1）。
     *
     * 仅在多帧投票稳定且命中对局场景时回调，携带当帧识别结果、稳定场景与本帧解析出的
     * 横幅事件（含双方侧）；MainActivity 在自动模式下据此自动开局 / 推进引擎：
     * - 首个 battle_* 稳定帧 → 自动 startEngine（首发 = 当前出战精灵索引，无需选首发交互）
     * - 后续 battle_* 帧 → 我方横幅事件 → 动作推断 → executeAction 推进
     */
    var onAutoStableFrame: ((RecognitionResult, String, List<BattleBannerParserContract.BattleEvent>) -> Unit)? = null

    /**
     * 复位场景识别（2026-08-30 · 录制回前台重判）：由 MainActivity 在目标应用重新进入前台
     * （含录制授权完成 moveTaskToBack 回游戏）时调用。
     *
     * 实际实现效果：清空 [sceneVoter] 滑动窗口与 currentStable，让识别管线从「当前帧」重新
     * 投票——避免授权/切前台期间残留的旧 battle_* 投票（窗口多数派）在新对局首发页误驱动
     * 战斗助手。仅复位识别态，**不**复位 [battleSession]（进行中的对局会话保留）。
     * 同时把「最近战斗帧」基准清 0，由下一帧对局场景重建（不影响对局外收尾语义）。
     */
    fun resetSceneRecognition() {
        sceneVoter.reset()
        lastBattleSceneAtMs = 0L
        Log.i(TAG, "resetSceneRecognition: 已清空场景投票器（录制/回前台重判）")
    }

    /**
     * 识别验证模式（实施规范 v1 §4.1，2026-08-27）：由悬浮测试页开关控制（内存态，重启复位）。
     * 开启后手动/自动识别完成时自动导出 recog_verify 样本（截图 + result.json + regions_used.json + meta.json），
     * 供开发机对照标注与评估。数据与 sample_contrib/ 物理隔离，不进 SampleContributor 队列。
     */
    var verifyModeEnabled: Boolean = false

    /** 实时识别结果日志器（session JSONL，每帧追加，供对比/校准/上传）。 */
    private val recognitionLogger = RecognitionLogger()

    /**
     * 将 Bitmap 转换为 RGBA8888 原始字节数组。
     */
    private fun bitmapToRgba(bitmap: Bitmap): ByteArray {
        val buffer = ByteBuffer.allocate(bitmap.byteCount)
        bitmap.copyPixelsToBuffer(buffer)
        return buffer.array()
    }

    /**
     * 从悬浮窗截图触发识别（手动记录模式，直传 Bitmap）。
     * 由 MainActivity 在 onScreenshotCaptured 回调中调用。
     *
     * 性能优化（2026-08-27）：截图不再经「PNG 落盘 → decodeFile 重解码」往返，
     * 直接消费 Service 传来的 Bitmap（省去全屏 PNG 压缩+解码合计数百 ms）；
     * 验证模式样本落盘由 [exportRecogVerify] 按需负责。
     */
    fun recognizeFromScreenshot(bitmap: Bitmap) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isRecognizing = true, error = null)
            val startTime = System.currentTimeMillis()
            try {
                _uiState.value = _uiState.value.copy(screenshot = bitmap)
                // 识别看门狗（2026-08-27 双保险）：识别管线为同步阻塞 FFI 调用，
                // 协程无法中途打断；到期未完成时先行复位 UI 提示重试，
                // 后台线程跑完后自行释放 Rust 管线锁（杜绝「识别中」无限停留）。
                var finished = false
                val watchdog = launch {
                    delay(RECOGNITION_TIMEOUT_MS)
                    if (!finished && _uiState.value.isRecognizing) {
                        Log.w(TAG, "手动识别超过 ${RECOGNITION_TIMEOUT_MS}ms 未完成，复位 UI")
                        _uiState.value = _uiState.value.copy(
                            isRecognizing = false,
                            error = "识别超时，请重试",
                        )
                    }
                }
                try {
                    val rawResult = runRecognitionFromBitmap(bitmap, startTime)
                    // 我方队伍匹配：将识别结果与所有已保存队伍做置信度匹配（§队伍匹配）
                    val result = enrichWithTeamMatches(rawResult)
                    // 驱动对局会话状态机（§4.1/§4.3）：场景流转 + 结算玩家名累积 + 首发建立精灵映射
                    val events = driveBattleSession(result)
                    // Debug overlay 数据更新（2026-08-29：手动路径同样上屏，此前仅自动路径）
                    updateDebugOverlayData(result, bitmap, events)
                    // 识别验证样本导出（实施规范 v1 §4.1）：验证模式开启时保存截图+识别结果供开发机对照
                    exportRecogVerify(bitmap, result, trigger = "manual")
                    // 实时识别日志落盘（session JSONL，供对比/校准/上传）
                    logRecognitionResult(result, events, trigger = "manual")
                    _uiState.value = _uiState.value.copy(isRecognizing = false, result = result)
                } finally {
                    finished = true
                    watchdog.cancel()
                }
            } catch (e: Exception) {
                // 2026-08-31 诊断：异常曾长期静默（仅写 state），用户只看到「识别中…」后无下文。
                // 识别失败必须可见可查——打印堆栈供 logcat 定位（如 FFI 崩溃/越界像素读取）。
                Log.e(TAG, "手动识别异常: ${e.message}", e)
                _uiState.value = _uiState.value.copy(
                    isRecognizing = false,
                    error = e.message ?: "Unknown error",
                )
            }
        }
    }

    /**
     * 从自动轮询截图触发识别（自动记录模式，直传 Bitmap）。
     * 由 MainActivity 在 onAutoScreenshotCaptured 回调中调用。
     *
     * 与 [recognizeFromScreenshot] 的区别（全自动记录，2026-08-23）：
     * - 结果先经 [sceneVoter] 多帧投票，仅当出现「改变的稳定场景」才驱动状态机/更新 UI；
     * - 不置 isRecognizing（避免自动记录期间 UI 闪加载态）、不缓存截图（省内存）；
     * - 每轮结束（含失败）都回调 [onAutoRecognitionDone]，供轮询复位防重入 + 空闲降频。
     *
     * 场景内刷新（实时性 v2 §5 阶段 C′，2026-08-28）：[contentChanged] 为哨兵判定的
     * 「画面有变化」。此前「稳定场景变化才输出」的投票语义使同场景中段帧（回合推进、
     * 横幅出现）完全不触发精细识别——回合推进依赖场景标签抖动，常漏拍。现在：
     * - 场景标签变化（投票输出）→ 完整精细识别（原路径不变）；
     * - 场景标签未变但**画面有变化**且当前在对局场景 → 以 [SceneVoterContract.currentStable]
     *   为 sceneOverride 跑精细识别（横幅/HP 事件捕获），由 MainActivity 的横幅快照
     *   去重（autoLastMyBanner）防止重复推进引擎；
     * - 画面无变化帧不会到达本方法（哨兵已在服务层跳过）。
     *
     * @param contentChanged 哨兵判定画面有变化（true 含静默兜底强制轮）
     */
    fun recognizeFromAutoScreenshot(bitmap: Bitmap, contentChanged: Boolean = false) {
        viewModelScope.launch {
            var detectedBattle = false
            try {
                val startTime = System.currentTimeMillis()
                // 分段计时（2026-08-27）：粗判阶段耗时（OCR + 场景检测），定位自动轮询帧开销
                val coarseStart = startTime
                // §4.4「先粗判、后精细」：先仅 OCR + recognizeScene 粗判场景（低成本，无 12 槽头像匹配），
                // 经多帧投票稳定且命中对局场景后，才复用同一 OCR 结果进入完整精细识别，
                // 避免无关帧（如结算后主界面）白白跑完整识别触发游戏防作弊/耗电。
                val (sceneType, ocrResult) = detectSceneCoarse(bitmap)
                Log.i(TAG, "分段耗时[auto粗判] ${System.currentTimeMillis() - coarseStart}ms（OCR+场景）")
                // 对局外收尾（2026-08-30 真机修复）：玩家手动点「结束对局」回主界面后，Rust
                // 场景检测器输出 unknown，而 onSceneDetected("unknown") 不改变 phase → 会话卡在
                // BATTLE/RESULT → inBattle 恒 true → 战斗浮窗残留。检测会话超时未识别到任何
                // 战斗场景 → reset 丢弃本次对局（不写历史），并重发 uiState 撤浮窗。
                if (maybeDiscardStaleBattle(sceneType)) {
                    _uiState.value = _uiState.value.copy(result = null, isRecognizing = false)
                }
                val stable = sceneVoter.record(sceneType)
                if (stable == "starter_select") {
                    // 新对局边界（2026-08-28 真机修复）：清投票窗口与 currentStable。
                    // 此前投票器跨局不复位，上一局中途退出（无结算帧）时 currentStable
                    // 残留 battle_*，新对局首发页的画面变化会误触发场景内刷新（以 battle_*
                    // 场景驱动首发画面）→ 悬浮窗停留在战斗态、点球提示「识别战场中」。
                    sceneVoter.reset()
                }
                if (stable != null && stable != "unknown") {
                    detectedBattle = true
                    runFineRecognitionAndDrive(bitmap, ocrResult, startTime, stable)
                } else if (contentChanged) {
                    // 场景内刷新：标签未变但画面有变化（回合推进/横幅），以当前稳定场景驱动。
                    // 门禁（2026-08-28）：① 会话必须已处于 BATTLE（防首发页/结算页残留误刷）；
                    // ② 当前帧粗判为 starter_select/battle_result 时绝不刷新（阶段边界帧走
                    // 正常投票流转，防止用旧 battle_* 场景覆盖驱动）。
                    // battle_result 兜底（2026-08-29 真机定位）：winner 框偶发误读会把 current
                    // 稳定成 battle_result，而原门禁仅放行 battle_* → 识别从此锁死（横幅停拍、
                    // overlay 冻结「无新数据」）。会话仍处 BATTLE 时允许 battle_result 场景内
                    // 刷新：粗判为对局场景的帧继续跑精细识别，Rust 以下一帧区域文本自行纠正。
                    val current = sceneVoter.currentStable
                    val sessionInBattle = battleSession.phase ==
                        FloatingBattleSessionContract.Phase.BATTLE
                    val refreshableScene = (current != null && current in BATTLE_SCENES) ||
                        (current == "battle_result" && battleSession.inBattle)
                    if (refreshableScene && sessionInBattle && sceneType !in REFRESH_EXCLUDED_SCENES
                    ) {
                        detectedBattle = true
                        runFineRecognitionAndDrive(bitmap, ocrResult, startTime, current)
                    }
                }
                // 会话态上报（2026-09-10）：先于 onAutoRecognitionDone 上报对局态，使轮询
                // 侧在复位防重入调度下一轮前已拿到最新档位（对局中 → 200ms 不降频）。
                reportBattleActiveIfChanged()
                onAutoRecognitionDone?.invoke(detectedBattle)
            } catch (e: Exception) {
                onAutoRecognitionDone?.invoke(false)
            }
        }
    }

    /**
     * 对局外收尾（2026-08-30 真机修复）：会话卡在 BATTLE/RESULT 而玩家已手动结束对局回主界面。
     *
     * 背景：Rust 场景检测器只输出 starter_select / battle_4skills / battle_7skills /
     * battle_result / unknown。主界面不在其列 → 输出 unknown；而 [FloatingBattleSession.onSceneDetected]
     * 对 unknown 无分支、不改 phase → 会话永久停在 BATTLE → [FloatingBattleSessionContract.inBattle]
     * 恒 true → MainActivity 的 uiState collector 一直 showBattleOverlay → 战斗浮窗残留。
     *
     * 收尾语义（用户已拍板 2026-08-30）：**丢弃本次对局**——超过 [STALE_BATTLE_TIMEOUT_MS]
     * 未识别到任何战斗场景即判定对战已结束，调用 [FloatingBattleSessionContract.reset]（phase→IDLE，
     * 不写历史），撤浮窗。
     *
     * 防误杀：仅当 phase 处于 BATTLE/RESULT（对局进行中/结算中）才判定；且以「最近一次战斗场景
     * 帧」为时间基准，任何战斗场景帧都会续期——对局内回合推进/技能动画不可能连续这么久读不出
     * 战斗场景，阈值取值安全。starter_select 亦属战斗场景，新对局首发页会自动刷新基准。
     *
     * @return true = 已重置会话（丢弃对局），调用方需重发 uiState 触发 collector 撤浮窗。
     */
    private fun maybeDiscardStaleBattle(sceneType: String): Boolean {
        val now = System.currentTimeMillis()
        if (sceneType in ACTIVE_BATTLE_SCENES) {
            // 处于对局上下文：刷新「最近战斗帧」基准，不触发收尾。
            lastBattleSceneAtMs = now
            return false
        }
        val phase = battleSession.phase
        if (phase != FloatingBattleSessionContract.Phase.BATTLE &&
            phase != FloatingBattleSessionContract.Phase.RESULT
        ) {
            return false
        }
        if (lastBattleSceneAtMs == 0L) {
            // 尚无基准（如会话直接进入 BATTLE 而无首发帧），以当前帧为起点给足窗口。
            lastBattleSceneAtMs = now
            return false
        }
        if (now - lastBattleSceneAtMs > STALE_BATTLE_TIMEOUT_MS) {
            Log.i(
                TAG,
                "对局外收尾：已 ${now - lastBattleSceneAtMs}ms 未识别到战斗场景，" +
                    "丢弃本次对局（reset 不写历史，原 phase=${battleSession.phase}）",
            )
            battleSession.reset()
            sceneVoter.reset()
            lastBattleSceneAtMs = 0L
            rankVisionReported = false  // B13：新对局重新计 rank_vision 一次
            return true
        }
        return false
    }

    /**
     * 自动识别的精细识别 + 会话驱动公共段（场景变化 / 场景内刷新两路复用）。
     *
     * 核心修复（2026-08-28 结算场景漏识别）：精细识别（含区域 OCR + Rust recognize_lineup）
     * 能检测到粗判遗漏的场景变化（如 battle_result 依赖 winner_player_name 区域文本，
     * 粗判 recognizeScene 仅用全局文本无法判定）。修复后：
     * - 用精细识别的 [RecognitionResult.sceneType] 驱动会话（而非粗判投票值）；
     * - 若精细场景与粗判不同，更新 sceneVoter 并以精细场景驱动；
     * - 区域加载仍用粗判场景（保证头像匹配配置正确），但 battle_result 的文本区域
     *   （winner_player_name）始终由 RegionConfigLoader 合并到 regionTexts 中（打破鸡生蛋）。
     */
    private suspend fun runFineRecognitionAndDrive(
        bitmap: Bitmap,
        ocrResult: OcrServiceContract.OcrResult,
        startTime: Long,
        scene: String,
    ) {
        val rawResult = runRecognitionFromOcr(
            bitmap, ocrResult, startTime, sceneTypeOverride = scene,
        )
        val result = enrichWithTeamMatches(rawResult)
        // 精细识别场景与粗判不同时，更新投票器并以精细场景驱动会话（2026-08-28 修复）。
        // 典型场景：粗判 battle_4skills → 精细识别 battle_result（winner_player_name 非空）。
        val fineScene = result.sceneType
        val driveScene = if (fineScene != scene && fineScene != "unknown") {
            sceneVoter.record(fineScene)  // 强制更新投票器，使 currentStable 同步
            fineScene
        } else {
            scene
        }
        val events = driveBattleSession(result, sceneOverride = driveScene, sceneStable = true)
        // 发布前兜底（2026-08-31 真机）：MainActivity 以 result.sceneType 做浮窗门控，若精细识别
        // 结果 sceneType=unknown 而 driveScene 已确认为对局场景，直接发布 unknown 会触发 hideBattleOverlay
        // （浮窗闪烁）。此处把 unknown 更正为驱动场景，保证 UI 门控读到稳定对局场景。
        val publishedResult = if (result.sceneType == "unknown" && driveScene != "unknown") {
            result.copy(sceneType = driveScene)
        } else {
            result
        }
        _uiState.value = _uiState.value.copy(result = publishedResult)
        // 改3 · 首发帧留存（2026-09-07）：自动轮询默认不缓存大位图以省内存，
        // 但首发场景需保留识别帧——供 MainActivity 在面板确认后作为「纠正后样本」
        // 的截图配对（SampleContributor 训练链路）。非首发场景不缓存，守既有
        // 「自动路径不缓存截图」约定。因首发画面静止，哨兵跳过变化 → 此帧即面板
        // 触发时的同一帧，确认时读取到的正是用户所见的首发画面。
        if (publishedResult.sceneType == "starter_select") {
            _uiState.value = _uiState.value.copy(screenshot = bitmap)
        }
        // Debug overlay 数据更新（2026-08-28 识别区域可视化）
        updateDebugOverlayData(result, bitmap, events)
        // 识别验证样本导出（实施规范 v1 §4.1）：验证模式开启时保存截图+识别结果供开发机对照
        exportRecogVerify(bitmap, result, trigger = "auto")
        // 实时识别日志落盘（session JSONL，供对比/校准/上传）
        logRecognitionResult(result, events, trigger = "auto")
        // B 批（2026-09-10）：对局代表帧采集（场景各 1 帧 + 标定值回流；修 G1/G2/G3）
        captureRepresentativeFrames(bitmap, result, driveScene, events)
        // 自动引擎驱动：稳定对局帧回调（实施规范 v1 §5.1），MainActivity 据此开局/推进
        onAutoStableFrame?.invoke(result, scene, events)
    }

    // ── B 批（2026-09-10）· 对局代表帧采集（实施规范 B 批 §4.1）────────

    /**
     * 对局代表帧采集：自动链路（[runFineRecognitionAndDrive]）此前**完全不产样本**——只有用户
     * 手动点球经 [RecognitionService] 才入队，且不含标定值、无场景去重（G1/G2/G3）。
     *
     * 实际实现效果：
     * - 场景键 = 本帧驱动场景（`starter_select` / `battle_4skills` / `battle_7skills` /
     *   `battle_result`），横幅帧另立 `banner` 键（横幅与场景判定解耦，见 [driveBattleSession]）；
     * - **一局一场景一帧**：同场景重复帧不再入队；同一帧若既是场景帧又是横幅帧则产出两条
     *   （同源不同语义）；
     * - 每帧携带 `regionsUsedJson`（本次实际生效标定，含 family_id/platform_family/override_hit）
     *   与统一的 `bucket`（= `family_id`，B 批 v1.1 单一来源，不再按比例自算）；
     * - 上传时机不变：仍由 A 批闸门在「对局结束闲时」统一释放（本方法只入队，对局中不发）。
     *
     * 首发帧说明：本方法产出 `source=auto_representative`（承载**当帧识别原值**）；用户面板
     * 确认后的纠正帧由 MainActivity 另行上报（`source=corrected`，承载**真值**）。两者并存互补，
     * 自动模式（无面板交互）下也保证首发帧不丢。
     *
     * 未开局（会话未开始）、或门禁未开（[SampleContributorContract] 内部判定）时静默跳过。
     */
    private suspend fun captureRepresentativeFrames(
        bitmap: Bitmap,
        result: RecognitionResult,
        driveScene: String,
        bannerEvents: List<BattleBannerParserContract.BattleEvent>,
    ) {
        val startedAt = battleSession.data.startedAt
        if (startedAt <= 0) return
        if (battleSession.phase == FloatingBattleSessionContract.Phase.IDLE) return
        // 会话切换（新对局）→ 复位去重集合，避免上一局记录压制本局首帧
        if (startedAt != capturedFrameSessionAt) {
            capturedFrameSessionAt = startedAt
            capturedFrameScenes.clear()
        }

        val width = bitmap.width
        val height = bitmap.height
        val bucket = regionLoader.familyId(width, height)
        val platformFamily = regionLoader.platformFamily(width, height)
        val sessionId = currentSessionId
        val labels = buildFrameLabels(result)
        if (labels == "[]") return

        suspend fun emit(sceneKey: String, sceneForRegions: String) {
            if (!capturedFrameScenes.add(sceneKey)) return
            val meta = JSONObject()
                .put("client_id_hint", sampleContributor.clientIdHint())
                .put("captured_at", System.currentTimeMillis())
                .put("source", "auto_representative")
            runCatching {
                sampleContributor.capture(
                    screenshotJpeg = bitmapToJpeg(bitmap),
                    scene = sceneKey,
                    // B 批 v1.1：bucket 与 regions_used.family_id 同源（RegionConfigLoader 单一来源）
                    bucket = bucket,
                    platform = "android",
                    labelsJson = labels,
                    // 横幅帧的区域过滤仍按底层场景取（SCENE_MAP 无 banner 条目）
                    regionsUsedJson = regionLoader.regionsUsedDetail(sceneForRegions, width, height),
                    platformFamily = platformFamily,
                    frameRole = "representative",
                    sessionId = sessionId,
                    metaJson = meta.toString(),
                    // 帧尺寸（B 批 2026-09-10 补）：契约此前无该参数，自动帧入包 meta.resolution 恒 0x0
                    imageWidth = width,
                    imageHeight = height,
                )
                Log.i(TAG, "代表帧入队 scene=$sceneKey session=$sessionId family=$bucket")
            }.onFailure {
                Log.w(TAG, "代表帧样本入队失败 scene=$sceneKey: ${it.message}")
            }
        }

        if (driveScene in REPRESENTATIVE_SCENES) emit(driveScene, driveScene)
        if (bannerEvents.isNotEmpty()) emit("banner", driveScene)
    }

    /**
     * 代表帧标签 JSON（契约同识别路径：`{side, slot, pet_name, form_id, confidence}`）。
     *
     * 与 [RecognitionService] 手动路径口径一致（供给侧统一，不另立字段名 L1-012）；
     * 置信度取**槽位级** `pet.confidence`（识别路径用的是整帧均值，代表帧更适合槽位级）。
     */
    private fun buildFrameLabels(result: RecognitionResult): String {
        val arr = JSONArray()
        fun put(side: String, slot: Int, p: RecognizedPet) {
            arr.put(
                JSONObject()
                    .put("side", side)
                    .put("slot", slot)
                    .put("pet_name", p.name)
                    .put("form_id", p.formId)
                    .put("confidence", if (p.confidence.isFinite()) p.confidence else 0.0),
            )
        }
        result.myTeam.forEachIndexed { i, p -> put("my", i, p) }
        result.enemyTeam.forEachIndexed { i, p -> put("enemy", i, p) }
        return arr.toString()
    }

    /** 截图 → JPEG 字节（代表帧上传；质量 85，与手动识别路径的编码取向一致）。 */
    private fun bitmapToJpeg(bitmap: Bitmap, quality: Int = 85): ByteArray =
        ByteArrayOutputStream().use { out ->
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
            out.toByteArray()
        }

    /**
     * 更新 debug overlay 数据（识别区域 + OCR 文本框 + 场景信息 + 横幅解析事件）。
     *
     * 由手动/自动识别完成后调用，写入 [DebugOverlayData] 单例供 overlay view 绘制。
     * view 自刷新轮询单例（250ms），此处无需主动通知 service invalidate。
     * 坐标一律归一化为横屏比例（view 侧按方向换算像素，2026-08-29 重构）。
     */
    private fun updateDebugOverlayData(
        result: RecognitionResult,
        bitmap: Bitmap,
        events: List<BattleBannerParserContract.BattleEvent>,
    ) {
        val data = com.loyshowdown.feature.battleui.contract.DebugOverlayData
        data.sceneType = result.sceneType
        data.lastElapsedMs = result.elapsedMs
        data.lastTimestamp = System.currentTimeMillis()
        data.frameCount += 1
        data.myBannerRaw = result.regionTexts["my_skill_banner"] ?: ""
        data.enemyBannerRaw = result.regionTexts["enemy_skill_banner"] ?: ""
        data.regionTexts = result.regionTexts
        data.digitValues = result.digitValues
        data.bannerEventLines = events.map { it.describe() }
        // 全局 OCR 文本框归一化（截图像素 → 0..1 比例；零尺寸兜底防除零）
        val bw = bitmap.width.coerceAtLeast(1).toFloat()
        val bh = bitmap.height.coerceAtLeast(1).toFloat()
        data.ocrBoxes = result.ocrTextBoxes.map { tb ->
            com.loyshowdown.feature.battleui.contract.DebugOverlayData.OcrBoxInfo(
                text = tb.text,
                leftRatio = tb.box.left / bw,
                topRatio = tb.box.top / bh,
                rightRatio = tb.box.right / bw,
                bottomRatio = tb.box.bottom / bh,
            )
        }
    }

    /** debug overlay 刷新回调（由 FloatingBallService 设置）。 */
    var onDebugOverlayInvalidate: (() -> Unit)? = null

    /**
     * 识别验证样本导出（实施规范 v1 §4.1，2026-08-27）。
     *
     * 验证模式（[verifyModeEnabled]）开启时，手动/自动识别完成分支调用本方法，向
     * `files/recog_verify/{device}/{epochMs}_{seq:03d}/` 写入：
     * - shot.png：识别原图（PNG 无损，复用已解码 Bitmap，避免二次解码）
     * - result.json：识别结果（§3.2，对齐 ffi 实际返回字段）
     * - regions_used.json：本次实际使用的区域矩形（§3.3，供开发机对照叠加）
     * - meta.json：设备/分辨率/时间/触发方式
     * - ocr_debug.json（可选）：OCR 全局文本 + 各区域文本原文（2026-08-27 场景误判诊断）
     *
     * 实际实现效果：
     * - 数据与 sample_contrib/ 物理隔离（独立目录，不进 SampleContributor 队列）；
     * - 数量上限 [MAX_VERIFY_SAMPLES]，超限删除最旧样本目录；
     * - 导出失败仅记日志，不阻断识别主流程。
     *
     * @param force 强制采样（忽略验证模式开关）：手动识别判定非预期场景时的自动诊断，
     *              只收失败帧，量小且最有分析价值。
     * @param ocrText 本次全局 OCR 文本原文（供 PC 端按 Rust 锚点逐个核对命中情况）。
     * @param regionTextsJson 区域→文本映射 JSON 原文（结算/玩家名等区域锚点证据）。
     */
    private suspend fun exportRecogVerify(
        bitmap: Bitmap,
        result: RecognitionResult,
        trigger: String,
        force: Boolean = false,
        ocrText: String? = null,
        regionTextsJson: String? = null,
    ) {
        if (!verifyModeEnabled && !force) return
        var errDir: File? = null
        try {
            val root = File(application.filesDir, "recog_verify")
            // 设备目录：Build.MODEL 去非法字符（跨平台目录名安全）
            val deviceDir = File(root, Build.MODEL.replace(Regex("[^a-zA-Z0-9_-]"), "_"))
            // 数量上限：删除最旧样本目录（目录名 = epochMs_seq 字符串排序即时间排序）
            val existing = deviceDir.listFiles()
                ?.filter { it.isDirectory }
                ?.sortedBy { it.name }
                .orEmpty()
            if (existing.size >= MAX_VERIFY_SAMPLES) {
                existing.take(existing.size - MAX_VERIFY_SAMPLES + 1).forEach { it.deleteRecursively() }
            }
            // 目录名 {epochMs}_{seq:03d}：seq 三位补零保证字符串排序 = 时间排序；同毫秒递增
            val epochMs = System.currentTimeMillis()
            var seq = 0
            var candidate = File(deviceDir, "${epochMs}_${seq.toString().padStart(3, '0')}")
            while (candidate.exists()) {
                candidate = File(deviceDir, "${epochMs}_${(++seq).toString().padStart(3, '0')}")
            }
            val dir = candidate
            if (!dir.mkdirs()) return
            errDir = dir

            // 写盘整体移入 IO 线程（2026-08-27 修复 ANR）：PNG 无损压缩全屏大图属
            // IO 级重活，此前在 Main 协程同步落盘，与 bitmapToRgba/ensureTemplates 一起
            // 构成首帧识别主线程卡死的另一环。本函数已声明 suspend，内部切 IO 执行
            // 完整写盘（目录创建/枚举也在块内），调用点均在协程上下文，非阻塞。
            withContext(Dispatchers.IO) {
            // 各 JSON 文件独立容错写入（2026-08-27 教训：此前单 try 包全部文件，
            // result.json 序列化 NaN 一抛就连带 ocr_debug.json 全丢——失败帧无证据可查）。
            fun writeJson(name: String, producer: () -> String): Boolean =
                try {
                    File(dir, name).writeText(producer())
                    true
                } catch (e: Exception) {
                    Log.w(TAG, "样本文件 $name 写入失败: ${e.message}")
                    false
                }

            // shot.png：PNG 无损（规范 §3.1；真机存储压力大时可评估降 JPEG）
            File(dir, "shot.png").outputStream().use { out ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
            }
            writeJson("result.json") { buildResultJson(result).toString() }
            writeJson("regions_used.json") {
                regionLoader.regionsUsedDetail(result.sceneType, bitmap.width, bitmap.height)
                    .ifEmpty { "{}" }
            }
            writeJson("meta.json") {
                JSONObject()
                    .put("device", Build.MODEL)
                    .put("resolution", "${bitmap.width}x${bitmap.height}")
                    .put("captured_at", epochMs)
                    .put("trigger", trigger)
                    // 实施规范 v1 §3.1：meta 需含 app_version，便于跨版本对比指标退化归因
                    .put(
                        "app_version",
                        try {
                            application.packageManager
                                .getPackageInfo(application.packageName, 0).versionName ?: "unknown"
                        } catch (_: Exception) {
                            "unknown"
                        },
                    )
                    .toString()
            }
            // 场景误判诊断证据（2026-08-27）：存 OCR 原文，锚点匹配分析放 PC 端脚本
            //（锚点常量唯一真相源在 scene_detector.rs，设备端不复制关键字防契约分叉）
            if (ocrText != null) {
                writeJson("ocr_debug.json") {
                    JSONObject()
                        .put("global_text", ocrText)
                        .apply {
                            if (regionTextsJson != null && regionTextsJson.isNotBlank()) {
                                put("region_texts", JSONObject(regionTextsJson))
                            }
                        }
                        .toString()
                }
            }
            Log.i(TAG, "识别验证样本已导出: ${dir.absolutePath}")
            }
        } catch (e: Exception) {
            // 整体兜底仍留 error.txt 落盘：logcat 缓冲会轮空，目录内证据必须自持
            Log.w(TAG, "识别验证样本导出失败: ${e.message}")
            try {
                File(errDir ?: return, "error.txt").writeText(e.stackTraceToString())
            } catch (_: Exception) {
            }
        }
    }

    /** [RecognitionResult] → JSON；confidence/hpPercent 非有限值消毒为 0.0/null
     *（2026-08-27：Rust NCC 纯色区 0/0 → NaN，JSONObject.put(NaN) 抛异常致整份样本丢失）。 */
    private fun buildResultJson(result: RecognitionResult): JSONObject {
        fun petJson(p: RecognizedPet, slot: Int): JSONObject = JSONObject()
            .put("slot", slot)
            .put("form_id", p.formId)
            .put("pet_name", p.name)
            .put("form_name", p.formName)
            .put("display_name", p.displayName ?: JSONObject.NULL)
            .put("skills", JSONArray(p.skills))
            .put(
                "hp_percent",
                if (p.hpPercent?.isFinite() == true) p.hpPercent else JSONObject.NULL,
            )
            .put("confidence", if (p.confidence.isFinite()) p.confidence else 0.0)
        return JSONObject()
            .put("scene_type", result.sceneType)
            .put("tier", result.tier)
            .put("confidence", if (result.confidence.isFinite()) result.confidence else 0.0)
            .put("my_team", JSONArray(result.myTeam.mapIndexed { i, p -> petJson(p, i) }))
            .put("enemy_team", JSONArray(result.enemyTeam.mapIndexed { i, p -> petJson(p, i) }))
            // 全字段对齐（2026-08-31）：输出任意区域 OCR 文本，供标定 / 评估反查。
            .put("region_texts", JSONObject(result.regionTexts))
    }

    /**
     * 将当帧识别结果追加到 session JSONL 日志。
     *
     * 首次命中对局场景时自动开启 session，结算场景自动关闭。
     * 日志写入在当前协程上下文执行（IO 已由调用方在 viewModelScope 中保证）。
     */
    private fun logRecognitionResult(
        result: RecognitionResult,
        events: List<BattleBannerParserContract.BattleEvent>,
        trigger: String,
    ) {
        // 首次进入对局场景 → 开启 session
        if (!recognitionLogger.hasActiveSession && result.sceneType in BATTLE_SCENES) {
            val appVer = try {
                application.packageManager.getPackageInfo(application.packageName, 0).versionName
                    ?: "unknown"
            } catch (_: Exception) { "unknown" }
            recognitionLogger.startSession(appVersion = appVer)
        }
        if (!recognitionLogger.hasActiveSession) return

        // 构建团队 JSON（复用 buildResultJson 的子结构）
        fun petJson(p: RecognizedPet): JSONObject = JSONObject()
            .put("form_id", p.formId)
            .put("pet_name", p.name)
            .put("form_name", p.formName)
            .put("display_name", p.displayName ?: JSONObject.NULL)
            .put("skills", JSONArray(p.skills))
            .put("confidence", if (p.confidence.isFinite()) p.confidence else 0.0)

        // 区域文本
        val regionJson = JSONObject()
        result.regionTexts.forEach { (k, v) -> regionJson.put(k, v) }
        // 数字值
        val digitJson = JSONObject()
        result.digitValues.forEach { (k, v) -> digitJson.put(k, v) }
        // 横幅事件
        val eventsJson = JSONArray()
        events.forEach { ev ->
            val eventType = when (ev) {
                is BattleBannerParserContract.Switch -> "Switch"
                is BattleBannerParserContract.UseSkill -> "UseSkill"
                is BattleBannerParserContract.TraitEffect -> "TraitEffect"
                is BattleBannerParserContract.Surrendered -> "Surrendered"
                is BattleBannerParserContract.Fainted -> "Fainted" // ADR-103 批 A4
                is BattleBannerParserContract.Unknown -> "Unknown"
            }
            eventsJson.put(
                JSONObject()
                    .put("side", ev.side.name)
                    .put("event", eventType)
                    .put("raw", ev.raw),
            )
        }

        recognitionLogger.appendFrame(
            sceneType = result.sceneType,
            confidence = result.confidence,
            myTeam = JSONArray(result.myTeam.map { petJson(it) }),
            enemyTeam = JSONArray(result.enemyTeam.map { petJson(it) }),
            regionTexts = regionJson,
            digitValues = digitJson,
            trigger = trigger,
            elapsedMs = result.elapsedMs,
            events = eventsJson,
        )

        // 结算场景 → 关闭 session
        if (result.sceneType == "battle_result") {
            recognitionLogger.endSession()
        }
    }

    /**
     * Bitmap → OCR → Rust Core 识别的公共管线（手动路径，2026-08-23）。
     *
     * 手动 [recognizeFromScreenshot] 使用：OCR 后直接执行完整精细识别。
     * 自动路径 [recognizeFromAutoScreenshot] 走「先粗判、后精细」（§4.4）：[detectSceneCoarse]
     * 只做 OCR + recognizeScene（低成本），命中相关场景后才经 [runRecognitionFromOcr]
     * 复用同一 OCR 结果执行完整识别，避免无关帧跑 12 槽头像匹配。
     */
    private suspend fun runRecognitionFromBitmap(bitmap: Bitmap, startTime: Long): RecognitionResult {
        // 分段计时（2026-08-27）：OCR 段单独计，与场景/阵容段区分定位瓶颈
        val ocrStart = System.currentTimeMillis()
        val ocrResult = withContext(Dispatchers.IO) {
            ocrService?.recognize(bitmap)
                ?: throw IllegalStateException("OcrService not initialized")
        }
        Log.i(TAG, "分段耗时[manual OCR] ${System.currentTimeMillis() - ocrStart}ms")
        // diagOnSceneMiss=true（2026-08-27）：manual 是用户主动触发、量小，
        // 判非首发时强制导出诊断样本供锚点分解分析；auto 轮询量绝不开启。
        return runRecognitionFromOcr(
            bitmap, ocrResult, startTime,
            sceneTypeOverride = null, diagOnSceneMiss = true,
        )
    }

    /**
     * 粗判场景（§4.4「先粗判、后精细」第一步，2026-08-23）。
     *
     * 自 2026-08-31 改为基于外部截图的 v2 探针场景判定（[RecognitionServiceContract.recognizeSceneFromBitmap]）：
     * 复用校准探针锚点（start_lineup_confirme「确认首发」高优先级）+ recognizeSceneV2，与精细识别
     * 同源自洽——首发页左侧出战列表每帧多达 6 处「60级」，整屏 OCR 文本缺失「确认首发」时会被
     * 抢判为 battle_4skills（2026-08-27 事故）。同时免去整屏 OCR 这一大头耗时。
     *
     * 命中于对局相关场景后才进入精细识别，避免无关帧（主界面/结算后）裸跑完整识别。
     *
     * @return 粗判场景类型 + 本次识别用 OCR 结果；返回的 [OcrServiceContract.OcrResult]
     *         text/boxes 为空（v2 模式无整屏 OCR），识别文案经 [RecognitionResult.regionTexts] 携带。
     */
    private suspend fun detectSceneCoarse(bitmap: Bitmap): Pair<String, OcrServiceContract.OcrResult> {
        val sceneStart = System.currentTimeMillis()
        val sceneType = withContext(Dispatchers.IO) {
            // 对局上下文门禁（2026-09-18）：结算唯一判据为 aux_1 感叹号图标颜色匹配，
            // 可能被暖色动画误触发，故传会话态 inBattle（phase ∈ STARTER_SELECT/BATTLE/RESULT）。
            recognitionService.recognizeSceneFromBitmap(bitmap, battleSession.inBattle)
        }
        Log.i(TAG, "分段耗时[coarse 场景] ${System.currentTimeMillis() - sceneStart}ms（v2 探针）")
        return sceneType to OcrServiceContract.OcrResult(text = "", confidence = 0f, textBoxes = emptyList())
    }

    /**
     * 精细识别（§4.4 拆分，供手动/自动复用）：已持有 OCR 结果（含文本框）时，
     * 执行「区域配置 → RGBA → Rust recognize_lineup」的完整阵容识别。
     *
     * @param sceneTypeOverride 已粗判出的场景（auto 路径传投票稳定场景，避免重复 recognizeScene，
     *                          并保证区域配置与驱动场景一致）；null = 内部重新 recognizeScene（manual 路径）。
     * @param diagOnSceneMiss 判定为非首发选择时强制导出诊断样本（2026-08-27，仅 manual 启用；
     *                        auto 轮询量大会刷盘绝不开启）。附带 OCR 全局/区域文本原文，
     *                        供 PC 端锚点分解脚本核对「确认首发」等关键字的实际识别结果。
     */
    private suspend fun runRecognitionFromOcr(
        bitmap: Bitmap,
        ocrResult: OcrServiceContract.OcrResult,
        startTime: Long,
        sceneTypeOverride: String?,
        diagOnSceneMiss: Boolean = false,
    ): RecognitionResult {
        // 线程约束（2026-08-27 修复 ANR）：全屏 RGBA 拷贝属 IO 级重活，先前裸跑在 Main 协程
        // 卡死主线程 → ANR。此处仍切 IO；RGBA 仅供下方 BattleCD 数字模板匹配复用，
        // 识别主链路的 RGBA 转换在服务内各自完成。
        val rgbaBytes = withContext(Dispatchers.IO) { bitmapToRgba(bitmap) }

        // 确保头像模板已加载（仅首次生效，OnceLock 语义；读 assets + Rust FFI init 均 IO 级重活）
        withContext(Dispatchers.IO) { ensureTemplates(application) }
        // ADR-033 Phase 2：同源模板之后增量加载掩码模板（成功则 Rust 侧 use_masked=true
        // 走掩码 NCC 路径；失败 B10 自动回退同源路径，本方法内部已兜底，不阻断识别）。
        withContext(Dispatchers.IO) { ensureMaskedTemplates(application) }

        // 经 RecognitionService 按 model_meta.json 的 roi_enabled 分派（ADR-034 阶段一）：
        //   roi=true  → 两遍 ROI（v2：Pass1 探针 recognizeSceneV2 判场景 → Pass2 按场景 ROI → recognizeLineupV2）
        //   roi=false → v1 全屏（历史行为）
        // 此前自动路径直接调 FFI recognizeLineup（v1 全屏）绕过该分派，roi_enabled 对自动识别形同虚设。
        var lineupMs = 0L
        val lineStart = System.currentTimeMillis()
        val lineResult = withContext(Dispatchers.IO) {
            // 传入已粗判的稳定场景（2026-08-31）：Pass1 探针间歇返回 unknown 时，服务内以该场景
            // 回退取 ROI（保证横幅区域被采样）并覆盖 scene_type，修复浮窗闪烁与横幅帧漏检。
            // inBattle 同 detectSceneCoarse：结算判定门禁由会话态会话提供。
            recognitionService.recognizeLineupFromBitmap(bitmap, sceneTypeOverride, battleSession.inBattle)
        }
        lineupMs = System.currentTimeMillis() - lineStart
        Log.i(TAG, "分段耗时[阵容识别] ${lineupMs}ms（管线=roi 分派）")
        val parsed = lineResult.toRecognitionResult(ocrResult.text, startTime, ocrResult.textBoxes)
        // 数字模板匹配（2026-08-29 BattleCD 0-9 NCC，闭集）：对局场景下对
        // skill_N_damage / *_hp_percent / *_pet_energy 区域做数字识别，
        // 结果进 digitValues（伤害 → "379"、HP → "330/330" 形式过滤 '/' 后 "330330"）。
        // 模板未加载/Rust 未初始化时静默返回空（仅无数字，不影响主链路）。
        if (parsed.sceneType == "battle_4skills" || parsed.sceneType == "battle_7skills") {
            ensureDigitTemplates(application)
            val digitValues = runDigitRecognition(rgbaBytes, bitmap, sceneTypeOverride ?: parsed.sceneType)
            if (digitValues.isNotEmpty()) {
                Log.i(TAG, "数字模板匹配: $digitValues")
                return backfillHpPercent(parsed.copy(digitValues = digitValues), digitValues)
            }
        }
        // 场景误判诊断采样（2026-08-27）：手动识别判定为非首发选择时强制导出失败帧，
        // 附带 OCR 全局/区域文本原文——PC 端锚点分解脚本据此核对「确认首发」等锚点的
        // 实际识别结果（漏识别/错识别/锚点设计缺陷三类根因分别对症）。
        if (diagOnSceneMiss && parsed.sceneType != "starter_select") {
            exportRecogVerify(
                bitmap, parsed,
                trigger = "manual_diag",
                force = true,
                ocrText = ocrResult.text,
                regionTextsJson = regionTextsToJson(parsed.regionTexts),
            )
        }
        return parsed
    }

    /**
     * HP 数字回填（ADR-013 S0-4）：敌方场上精灵屏显百分比（标定「右侧场上精灵HP（百分比）」），
     * 数字模板命中且可解析为 0..100 时回填到敌方唯一在场槽（battle 帧 ROI 每侧仅 1 个头像区）。
     * 我方屏显为绝对值（「左侧…HP（绝对值）」），识别层无法换算百分比，不回填——绝对值误当
     * 百分比会让展示层校正恒满血（correctStateWithRecognition 按 maxHp×pct/100 覆盖）。
     * 回填打通下游两处恒死路径：错位探针（此前无 hpPercent 恒跳过）与敌方 HP 展示校正。
     * 解析失败/越界/多槽一律保守跳过（保持 null 原状，下游按缺失处理）。
     */
    private fun backfillHpPercent(
        result: RecognitionResult,
        digitValues: Map<String, String>,
    ): RecognitionResult {
        val raw = digitValues["enemy_hp_percent"]
            ?: digitValues["battle7_enemy_hp_percent"]
            ?: return result
        val pct = raw.filter { it.isDigit() }.toDoubleOrNull() ?: return result
        if (pct !in 0.0..100.0) return result
        if (result.enemyTeam.size != 1) return result
        return result.copy(enemyTeam = listOf(result.enemyTeam[0].copy(hpPercent = pct)))
    }

    /**
     * 数字区域批量识别（BattleCD 0-9 NCC，闭集模板匹配）。
     *
     * 从 [RegionConfigLoader.loadCalibrationRegions] 取当前场景下
     * `_damage`/`_hp_percent`/`_pet_energy` 区域（含 rotation），组 regions_json
     * 调用 Rust recognize_digits（内部按标定旋转反校正采样 + 去底色），
     * 返回 id → 数字串映射（如 {"skill_1_damage":"379"}）。
     */
    private fun runDigitRecognition(
        rgbaBytes: ByteArray,
        bitmap: Bitmap,
        sceneType: String,
    ): Map<String, String> {
        return try {
            val calib = regionLoader.loadCalibrationRegions(bitmap.width, bitmap.height)
                ?: return emptyMap()
            val scene = when (sceneType) {
                "battle_4skills" -> "battle"
                "battle_7skills" -> "battle_7skills"
                else -> return emptyMap()
            }
            val arr = org.json.JSONArray()
            for (cr in calib.values) {
                if (cr.scene != scene) continue
                val id = cr.id
                if (!id.endsWith("_damage") && !id.endsWith("_hp_percent") && !id.endsWith("_pet_energy")) continue
                arr.put(
                    org.json.JSONObject().apply {
                        put("id", id)
                        put("x", (cr.leftRatio * bitmap.width).toInt())
                        put("y", (cr.topRatio * bitmap.height).toInt())
                        put("w", ((cr.widthRatio * bitmap.width).toInt()).coerceAtLeast(4))
                        put("h", ((cr.heightRatio * bitmap.height).toInt()).coerceAtLeast(4))
                        put("rotation", cr.rotation)
                    }
                )
            }
            if (arr.length() == 0) return emptyMap()
            val raw = recognizeDigits(
                rgbaBytes, bitmap.width.toUInt(), bitmap.height.toUInt(), arr.toString(),
            )
            if (raw.isBlank()) return emptyMap()
            buildMap {
                val obj = JSONObject(raw)
                obj.keys().forEach { key -> put(key, obj.optString(key)) }
            }
        } catch (e: Exception) {
            Log.w(TAG, "数字模板匹配失败（忽略，仅无数字）: ${e.message}")
            emptyMap()
        }
    }

    /**
     * 将服务层 [RecognitionServiceContract.LineupResult] 映射为 VM 内部 [RecognitionResult]
     * （2026-08-31 接管旧 parseRecognitionResponse）。
     *
     * 服务层已统一解析 Rust 产物（含 formId 反查[服务层 parseLineupResult]、region_texts、confidence），
     * 此处仅做字段直映：petName→name、rest 一一对应；elapsedMs 以调用方传入的
     * [startTime] 计算（与手动路径识别耗时口径一致）。
     */
    private fun RecognitionServiceContract.LineupResult.toRecognitionResult(
        ocrText: String,
        startTime: Long,
        ocrTextBoxes: List<OcrServiceContract.OcrTextBox> = emptyList(),
    ): RecognitionResult {
        fun mapPet(pet: RecognitionServiceContract.RecognizedPet): RecognizedPet = RecognizedPet(
            name = pet.petName,
            displayName = pet.displayName,
            formId = pet.formId,
            formName = pet.formName,
            skills = pet.skills,
            hpPercent = pet.hpPercent,
            confidence = pet.confidence,
            isRandom = pet.isRandom,
        )
        return RecognitionResult(
            myTeam = myTeam.map(::mapPet),
            enemyTeam = enemyTeam.map(::mapPet),
            sceneType = sceneType,
            tier = tier,
            confidence = confidence,
            ocrText = ocrText,
            elapsedMs = System.currentTimeMillis() - startTime,
            regionTexts = regionTexts,
            ocrTextBoxes = ocrTextBoxes,
        )
    }

    /**
     * 区域文本 Map → JSON 字符串（供 [exportRecogVerify] 的 regionTextsJson 参数写盘）。
     * 与 result.json 的 region_texts 对象字段一致（键=区域 id，值=该区域 OCR 文本）。
     */
    private fun regionTextsToJson(texts: Map<String, String>): String {
        val obj = JSONObject()
        texts.forEach { (key, value) -> obj.put(key, value) }
        return obj.toString()
    }

    /**
     * 为识别结果注入我方队伍匹配信息（按置信度降序）。
     *
     * 仅在有我方识别结果时执行匹配；失败时静默降级（返回原结果，不含匹配信息）。
     */
    private suspend fun enrichWithTeamMatches(result: RecognitionResult): RecognitionResult {
        if (result.myTeam.isEmpty()) return result
        return try {
            // 匹配键优先取形态名（formName = 物种/形态，与已保存队伍槽位的物种名对齐）；
            // pet_name（name）实际是 OCR 出的玩家昵称/花名，与队伍槽位物种名不匹配。
            // 空时回退 pet_name，保证单形态识别仍有匹配机会。
            // （匹配键修正 2026-08-30：原用 it.name 昵称 → 命中率极低）
            val matchNames = result.myTeam.map {
                it.formName.takeIf { n -> n.isNotBlank() } ?: it.name
            }
            val matches = teamMatchContract.matchTeams(
                matchNames.map { MatchRecognizedPet(name = it) },
            )
            result.copy(teamMatches = matches)
        } catch (e: Exception) {
            Log.w(TAG, "队伍匹配失败（降级：无匹配信息）: ${e.message}")
            result
        }
    }

    /**
     * 驱动对局会话状态机（§4.1 打通结算判定链路 + §4.3 横幅事件接入，2026-08-23）。
     *
     * 手动 / 自动两条识别路径共用：识别结果先经 [FloatingBattleSessionContract.onSceneDetected]
     * 完成阶段流转，再针对关键场景处理「需要额外区域文本/识别信息」的会话数据：
     * - **横幅常驻探测（阶段 1 · G1，2026-09-04）**：每帧先 [probeBannerEvents] —— 任一横幅区域
     *   命中 ADR-012 句式白名单即解析事件并返回，**与场景判定解耦**（横幅帧被判
     *   battle_result/unknown 等非 battle 场景也不漏拍；battle_7skills 敌方 key
     *   battle7_enemy_skill_banner 一并消费，修复此前漏解析）。
     * - **starter_select**：从区域文本提取首发界面双方玩家名（left=我方、right=敌方 假设，可翻转）
     *   —— 填充 [FloatingBattleSessionContract] 的 myPlayerName / enemyPlayerName，供结算胜负匹配；
     *   并（§4.3）以当次识别出的双方阵容构建「自定义精灵名 ↔ 精灵」映射，供横幅解析反查精灵名。
     * - **battle_result**：从区域文本提取胜利方名字，调 [FloatingBattleSessionContract.onResultScene]
     *   判定胜负并 [FloatingBattleSessionContract.finish] 写历史。语义：Rust 仅报「结算界面」，
     *   谁赢由 VM 拿名字与首发记录匹配决定（§4.1 设计决策）。
     *
     * @param result 当帧识别结果（含场景、区域文本、双方阵容，供各场景分支取用）
     * @param sceneOverride 覆盖场景（auto 路径经多帧投票得到稳定场景）；null = 用 [RecognitionResult.sceneType]
     * @param sceneStable 场景是否经多帧投票确认（auto 稳定帧 true；手动路径单帧 false——
     *   保留状态机「对局中识别到 starter_select 不重置」的防误触语义，仅稳定帧可解卡）
     * @return 本帧解析出的横幅事件。阶段 1（G1）起**横幅帧恒非空、与场景判定解耦**：
     *   任一横幅区域 OCR 命中 ADR-012 句式白名单即返回解析事件（不再被 battle_* 分支门控），
     *   供自动引擎驱动消费（实施规范 v1 §5.1 / 回合推进主线方案阶段 1）；非横幅帧返回空表。
     */
    private suspend fun driveBattleSession(
        result: RecognitionResult,
        sceneOverride: String? = null,
        sceneStable: Boolean = false,
    ): List<BattleBannerParserContract.BattleEvent> {
        val sceneType = sceneOverride ?: result.sceneType
        val regionTexts = result.regionTexts
        // 上一局残留解卡（2026-08-28 真机修复）：中途退出对局不会产生结算帧，会话停在
        // BATTLE/RESULT（状态机对「对局中识别到 starter_select」故意不重置，防战斗中锚点
        // 误触打断对局）。多帧投票确认的 starter_select（3/5 票）是新对局强证据 → 先复位
        // 残留会话，否则新对局全程 inBattle=true：战斗浮窗不撤、点球永远提示「识别战场中」。
        if (sceneStable && sceneType == "starter_select" &&
            (battleSession.phase == FloatingBattleSessionContract.Phase.BATTLE ||
                battleSession.phase == FloatingBattleSessionContract.Phase.RESULT)
        ) {
            battleSession.reset()
            rankVisionReported = false  // B13：新对局重新计 rank_vision 一次
            Log.i(TAG, "新对局首发页（稳定帧），复位上一局残留会话（原 phase=${battleSession.phase}）")
        }
        battleSession.onSceneDetected(sceneType)
        // 横幅常驻探测（回合推进主线方案阶段 1 · G1，2026-09-04）：
        // 横幅解析不再依赖 scene 判定——本帧任一横幅区域命中 ADR-012 句式白名单
        // （isBannerText：使出了/召唤了/特性/力竭/逃跑/投降）即视为横幅帧，与场景解耦：
        // 横幅帧即使被判 battle_result / unknown / starter_select（识别滞后或误判），
        // 回合动作也不丢（横幅 = 「影子时钟」：出现即上局操作已被选中并展示）。
        // key 全集：my_skill_banner（我方 4/7 技能统一前缀）、enemy_skill_banner（敌方
        // 4 技能）、battle7_enemy_skill_banner（敌方 7 技能原生 key——toPipelineId 仅
        // 归一 ally 侧，battle_7skills 下敌方横幅此前从未被消费，G1 实证漏拍点）。
        // 噪声治理：白名单未命中（HP/技能名/军师面板等常驻文本）→ 返回空表，不进横幅流。
        val bannerEvents = probeBannerEvents(sceneType, regionTexts)
        if (bannerEvents.isNotEmpty()) {
            battleSession.recordBannerEvents(bannerEvents)
            return bannerEvents
        }
        // G6 随机精灵指示器探测（2026-09-04，基准 L11）：battle 场景探测存活指示器
        // 区域（问号=随机 / 星星=正常）。识别形态待真机采样制作模板（同 head/digit NCC
        // 模板流程）——无模板证据前不产出「随机」判定（防统计污染：enemyHasRandom 保持 false）。
        probeRandomIndicators(sceneType, regionTexts)
        when (sceneType) {
            "starter_select" -> {
                // 首发界面玩家名区域（lineup_selection scene）：left=我方、right=敌方（假设，可翻转）。
                // 仅在非空时覆盖，避免把上一场残留名覆盖为空。
                val my = regionTexts["left_player_name"]
                val enemy = regionTexts["right_player_name"]
                if (!my.isNullOrBlank()) battleSession.updateMyPlayerName(my)
                if (!enemy.isNullOrBlank()) battleSession.updateEnemyPlayerName(enemy)
                // §4.3：构建「自定义精灵名 ↔ 精灵」映射，供战斗横幅四类句法解析反查精灵名。
                battleSession.updateLineupPets(
                    myPets = result.myTeam.map { it.toPetRef() },
                    enemyPets = result.enemyTeam.map { it.toPetRef() },
                )
                // G7 双方分数（2026-09-04，基准 L3「双方的分数」）：首发界面分数区域解析。
                // 候选 key 覆盖 left/right 前缀（玩家名同侧惯例）与 my/enemy 前缀两种标定形态；
                // 命中任一即写入（实现侧非空防抖）。区域尚未标定前 regionTexts 无对应 key →
                // 打诊断日志（含 keys 全集）定位缺标定，不阻断首发主流程。
                probeStarterScores(regionTexts)
            }
            "battle_result" -> {
                // 结算界面：胜利方玩家名区域文本非空 → 判定胜负后写历史。
                // 若胜利名未识别到（空），onResultScene(null) 返回 draw；仅当处于对局中才写历史，
                // 避免非对局帧（如应用重启后首次结算）写入空对局。
                if (!battleSession.inBattle) return emptyList()
                val winner = regionTexts["winner_player_name"]
                val decision = battleSession.onResultScene(winner)
                battleSession.finish(decision)
                // 浮窗助手扣费（洛奕币消耗，5 币/局，2026-08-25 用户方案）：
                // 结算完成后异步扣费，成功弹「洛奕币 -5」，余额不足弹提示（静默失败不阻断）。
                deductFloatingAssistant()
                // 样本贡献引导（方案2，2026-08-24）：仅当「首场完整对局流程结束」
                // （battle_result 结算写完历史）才置触发信号；对局中途的单次识别不弹（用户决策）。
                // Sticky 置 true 后不再复位，配合 DataStore 一次性展示标记只引导一次。
                _uiState.value = _uiState.value.copy(sampleOnboardingEligible = true)
            }
        }
        return emptyList()
    }

    /**
     * 横幅常驻探测（回合推进主线方案阶段 1 · G1，2026-09-04）。
     *
     * 从本帧区域文本中探测横幅事件，与场景判定解耦（[driveBattleSession] 每帧先调本方法）：
     * - 命中 key 全集 = my_skill_banner（我方，battle/battle7 前缀统一后）/ enemy_skill_banner
     *   （敌方 4 技能）/ battle7_enemy_skill_banner（敌方 7 技能原生 key）；
     * - 任一 key 文本命中 ADR-012 句式白名单（[BattleBannerParserContract.isBannerText]）→ 本帧为
     *   横幅帧，逐 key 解析**全部非噪声行**事件（ADR-103 批 A5：粘连多行如「特性行+技能行」
     *   各自成事件，不再只取首行；横幅是回合的「影子时钟」：出现即上局操作已被选中并展示）；
     * - 未命中白名单（横幅区被 HP/精灵名/技能面板等常驻文本灌入）→ 判为噪声帧返回空表，
     *   不进横幅事件流（对齐 [BattleBannerParserContract.Unknown.droppedAsNoise] 噪声治理语义）。
     *
     * **识别流落盘（ADR-103 批 A2）**：全部非空横幅区原文（**含未过门控的**——新错字形态
     * 只能从门控失败行发现）经 [BannerTraceRecorder] 异步追加 JSONL，本机 filesDir 不上传；
     * 过门控的行随解析事件一起落（raw × 闭集候选 × 收敛结果 = 离线可重放原料）。
     *
     * 我方横幅解析用本侧精灵映射优先、对侧兜底；敌方横幅同理（§4.3 反查语义不变）。
     *
     * @param sceneType 当前场景（落盘行上下文，非门控条件）
     * @param regionTexts 本帧区域文本（含横幅 key；非横幅场景可能缺失，命中为空即返回空表）
     * @return 解析出的横幅事件列表；本帧无横幅 / 全为噪声时返回空表
     */
    private fun probeBannerEvents(
        sceneType: String,
        regionTexts: Map<String, String>,
    ): List<BattleBannerParserContract.BattleEvent> {
        val myBannerRaw = regionTexts["my_skill_banner"]
        val enemy4BannerRaw = regionTexts["enemy_skill_banner"]
        val enemy7BannerRaw = regionTexts["battle7_enemy_skill_banner"]
        // ADR-103 批 A4：居中力竭通知（无侧别区域——名义侧别取 MY，真实侧别由解析器
        // 主语反查/magicOwner 补充信号决定）。移动端标定含此区域即生效，无则该 key 恒空零事件。
        val faintedRaw = regionTexts["fainted_notice"]
        data class SideRaw(
            val side: BattleBannerParserContract.Side,
            val raw: String,
            val gated: Boolean,
            val primary: List<BattleBannerParserContract.PetRef>,
            val secondary: List<BattleBannerParserContract.PetRef>,
        )
        // 门控判定前先繁→简折叠（2026-09-17，L1-016：映射表在 Rust Core 单一真相源）。
        val sideRaws = listOfNotNull(
            myBannerRaw?.takeIf { it.isNotBlank() }?.let {
                SideRaw(BattleBannerParserContract.Side.MY, it, BattleBannerParserContract.isBannerText(NameNormalizer.tradToSimp(it)), battleSession.myPets, battleSession.enemyPets)
            },
            enemy4BannerRaw?.takeIf { it.isNotBlank() }?.let {
                SideRaw(BattleBannerParserContract.Side.ENEMY, it, BattleBannerParserContract.isBannerText(NameNormalizer.tradToSimp(it)), battleSession.enemyPets, battleSession.myPets)
            },
            enemy7BannerRaw?.takeIf { it.isNotBlank() }?.let {
                SideRaw(BattleBannerParserContract.Side.ENEMY, it, BattleBannerParserContract.isBannerText(NameNormalizer.tradToSimp(it)), battleSession.enemyPets, battleSession.myPets)
            },
            faintedRaw?.takeIf { it.isNotBlank() }?.let {
                SideRaw(BattleBannerParserContract.Side.MY, it, BattleBannerParserContract.isBannerText(NameNormalizer.tradToSimp(it)), battleSession.myPets, battleSession.enemyPets)
            },
        )
        if (sideRaws.isEmpty()) return emptyList()
        // ADR-103 A2：门控失败行先落盘（无解析产物），再判「本帧是否横幅帧」
        for (sr in sideRaws) {
            if (!sr.gated) {
                bannerTrace.record(sceneType, sr.side, sr.raw, gate = false, event = null, candidates = emptyList(), sessionId = currentSessionId)
            }
        }
        if (sideRaws.none { it.gated }) {
            return emptyList()
        }
        val skillCandidates = accumulateBannerSkillPool()
        val events = buildList {
            for (sr in sideRaws) {
                if (!sr.gated) continue
                val evs = bannerParser.parseAll(sr.side, sr.raw, sr.primary, sr.secondary, skillCandidates)
                // ADR-103 A2：过门控行随解析事件落盘（同 raw 多行事件各自成行）
                for (ev in evs) {
                    bannerTrace.record(sceneType, sr.side, sr.raw, gate = true, event = ev, candidates = skillCandidates, sessionId = currentSessionId)
                }
                addAll(evs)
            }
        }
        // 诊断日志：输出解析后的横幅事件类型和内容（横幅帧量少，不刷屏）
        events.forEach { e ->
            Log.d(TAG, "横幅事件解析: side=${e.side} type=${e::class.simpleName} raw=${e.raw.take(60)}")
        }
        return events
    }

    /**
     * 累积并返回本局横幅技能闭集（ADR-103 A1，见 [bannerSkillPool]）。
     *
     * 每横幅帧调用：先把最新识别结果的双方技能并入池（幂等 set 语义，帧级开销可忽略），
     * 对局切换时清空重建；返回池快照供 [bannerParser.parse] 闭集对齐。
     * 空串与「未收录」回落名不入池（非真实候选，混入拉低对齐质量）。
     */
    private fun accumulateBannerSkillPool(): List<String> {
        val sessionAt = battleSession.data.startedAt
        if (sessionAt != bannerSkillPoolSessionAt) {
            bannerSkillPoolSessionAt = sessionAt
            bannerSkillPool.clear()
        }
        _uiState.value.result?.let { res ->
            for (pet in res.myTeam.asSequence() + res.enemyTeam.asSequence()) {
                for (skill in pet.skills) {
                    val t = skill.trim()
                    if (t.isNotEmpty() && !t.contains("未收录")) bannerSkillPool.add(t)
                }
            }
        }
        return bannerSkillPool.toList()
    }

    /**
     * G6 随机精灵指示器探测（2026-09-04，基准 L11「双方是否有携带随机精灵」）。
     *
     * battle/battle_7skills 场景存在存活指示器区域（标定 id：ally/enemy_pet_alive_indicator
     * 与 battle7_ 前缀变体，RegionConfigLoader 区域文件已含，但**未纳入 ROI/regionTexts 消费**——
     * 图案（问号/星星）非文本，OCR 不可读）。
     *
     * 落地状态与日志策略：
     * - 模板识别（问号 combat_0051=随机 / 星星 star_on_white_base=正常）需要真机采样 +
     *   NCC 模板资产制作（同 head/digit 模板流程），本轮未接入 → 本方法仅当
     *   regionTexts 意外含 indicator key 时打诊断日志（识别侧未来接 ROI 后可核对）；
     * - **无模板证据前不置 [FloatingBattleSessionContract.updateEnemyHasRandom]=true**
     *   （防统计污染：误标随机会把正常局排除出阵容统计）；
     * - 接入点预留：模板就绪后在本方法内对 indicator key 做图案判定再调 update 方法。
     */
    private fun probeRandomIndicators(
        sceneType: String,
        regionTexts: Map<String, String>,
    ) {
        if (sceneType != "battle_4skills" && sceneType != "battle_7skills") return
        // 候选 indicator key（battle 前缀已归一 my_/enemy_；battle7 敌方保持原生前缀）
        val indicatorKeys = listOf(
            "my_pet_alive_indicator", "enemy_pet_alive_indicator",
            "battle7_enemy_pet_alive_indicator",
        )
        val present = indicatorKeys.filter { regionTexts[it]?.isNotBlank() == true }
        if (present.isNotEmpty()) {
            Log.d(
                TAG,
                "G6 随机指示器探测：indicator 区域出现文本（非图案语义，疑似误关联）：" +
                    present.joinToString { k -> "$k=${regionTexts[k]}" } +
                    "——随机判定待模板接入（本轮不置 enemyHasRandom）",
            )
        }
    }

    /**
     * G7 双方分数探测（2026-09-04，基准 L3「双方的分数」）。
     *
     * starter_select 首发界面：玩家名区域 left=我方、right=敌方（既有惯例），分数区域标定
     * key 形态不确定（left_score / my_score 两类前缀都可能）→ 候选 key 全集都探测，
     * 命中非空文本即写入会话（[FloatingBattleSessionContract.updateMyScore/updateEnemyScore]，
     * 实现侧非空防抖）。未标定（regionTexts 无对应 key）时仅打一次诊断日志定位缺标定。
     *
     * @param regionTexts 本帧区域文本（含 left/right_player_name 及可能的分数 key）
     */
    private fun probeStarterScores(regionTexts: Map<String, String>) {
        // 候选 key：left/right 前缀（与玩家名同侧）∪ my/enemy 前缀（管线统一前缀）。
        val myCandidates = listOf("left_score", "my_score")
        val enemyCandidates = listOf("right_score", "enemy_score")
        val myScore = myCandidates.firstNotNullOfOrNull { k ->
            regionTexts[k]?.takeIf { it.isNotBlank() }
        }
        val enemyScore = enemyCandidates.firstNotNullOfOrNull { k ->
            regionTexts[k]?.takeIf { it.isNotBlank() }
        }
        if (myScore != null) battleSession.updateMyScore(myScore)
        if (enemyScore != null) battleSession.updateEnemyScore(enemyScore)
        // B13（ADR-203 D8）：assistant_rank_vision——每局首发界面**只报一次**（命中与否直接
        // 量化识别缺口：缺读数不是「0 名」，是没识别到）。source 恒 vision（纯视觉裁定，
        // ADR-119 D3）；与桌面 assistantAutoPoller 同口径。埋点失败不影响主流程。
        // 每局去重 = [rankVisionReported]（battleSession.reset 的两个新对局复位点清零）。
        if (!rankVisionReported) {
            rankVisionReported = true
            runCatching {
                val payload = com.google.gson.JsonObject().apply {
                    addProperty("my_hit", myScore != null)
                    addProperty("enemy_hit", enemyScore != null)
                    addProperty("source", "vision")
                }
                eventTrackRepository.trackEvent(
                    com.loyshowdown.core.data.analytics.TrackEvents.ASSISTANT_RANK_VISION,
                    payload,
                )
            }.onFailure { Log.w(TAG, "rank_vision 埋点失败（吞掉）: $it") }
        }
        // 诊断：任一侧都未命中且本帧存在玩家名（确认是首发界面）→ 分数区域疑似未标定。
        // 只在「完全未命中」时打（命中即静默），避免每帧刷屏。
        if (myScore == null && enemyScore == null) {
            val hasPlayerName = regionTexts["left_player_name"]?.isNotBlank() == true ||
                regionTexts["right_player_name"]?.isNotBlank() == true
            if (hasPlayerName) {
                Log.d(
                    TAG,
                    "G7 分数探测：首发界面未命中分数区域 key（候选 my/enemy|left/right_score），" +
                        "keys=${regionTexts.keys}——疑似未标定，分数不上会话（不阻断）",
                )
            }
        }
    }

    /**
     * 浮窗助手扣费（洛奕币消耗，5 币/局，2026-08-25 用户方案）。
     *
     * 每局结算后经 [FloatingAssistantCoinContract] 异步扣费：
     * - 成功：弹统一轻提示「洛奕币 -5」（金额取自服务端响应 deducted）；
     * - 余额不足（insufficient_balance 异常）：弹「洛奕币余额不足」；
     * - 其他失败/未登录：静默（Log.w），不阻断对局主流程。
     */
    private fun deductFloatingAssistant() {
        viewModelScope.launch {
            try {
                val referenceId = "floating_${System.currentTimeMillis()}"
                coinContract.deductFloatingAssistant(referenceId)
            } catch (e: Exception) {
                if (e.message?.contains("insufficient_balance") == true) {
                    Log.w(TAG, "洛奕币余额不足")
                } else {
                    Log.w(TAG, "浮窗助手扣费失败（静默）: ${e.message}")
                }
            }
        }
    }

    /** [RecognizedPet] → 横幅解析精灵映射（§4.3：自定义名 displayName + 官方名 petName + formId）。 */
    private fun RecognizedPet.toPetRef(): BattleBannerParserContract.PetRef =
        BattleBannerParserContract.PetRef(
            petName = name,
            displayName = displayName,
            formId = formId,
        )

    /**
     * 执行阵容识别（通过 ScreenshotService 截图）。
     */
    fun recognizeLineup() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isRecognizing = true, error = null)
            val startTime = System.currentTimeMillis()

            try {
                val result = withContext(Dispatchers.IO) {
                    // inBattle：手动路径同样受结算判定门禁约束（会话态真值）。
                    recognitionService?.recognizeLineup(battleSession.inBattle)
                        ?: throw IllegalStateException("RecognitionService not initialized")
                }

                val elapsed = System.currentTimeMillis() - startTime
                // 驱动对局会话状态机（P2b 骨架，2026-08-22）：场景流转 + 对局数据累积
                battleSession.onSceneDetected(result.sceneType)
                _uiState.value = _uiState.value.copy(
                    isRecognizing = false,
                    result = RecognitionResult(
                        myTeam = result.myTeam.map { pet ->
                            RecognizedPet(
                                name = pet.petName,
                                displayName = pet.displayName,
                                formId = pet.formId,
                                formName = pet.formName,
                                skills = pet.skills,
                                hpPercent = pet.hpPercent,
                                isRandom = pet.isRandom,
                            )
                        },
                        enemyTeam = result.enemyTeam.map { pet ->
                            RecognizedPet(
                                name = pet.petName,
                                displayName = pet.displayName,
                                formId = pet.formId,
                                formName = pet.formName,
                                skills = pet.skills,
                                hpPercent = pet.hpPercent,
                                isRandom = pet.isRandom,
                            )
                        },
                        sceneType = result.sceneType,
                        tier = result.tier,
                        confidence = result.confidence,
                        ocrText = "",
                        elapsedMs = elapsed,
                    ),
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isRecognizing = false,
                    error = e.message ?: "Unknown error",
                )
            }
        }
    }

    /**
     * 清除识别结果。
     */
    fun clearResult() {
        _uiState.value = UiState()
    }

    override fun onCleared() {
        super.onCleared()
        ocrService?.close()
    }
}