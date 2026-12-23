package com.loyshowdown.app.overlay

import android.util.Log
import com.google.gson.JsonObject
import com.loyshowdown.core.data.analytics.TrackEvents
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.online.SkillMechanicJson
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.feature.battleui.LineupRecognitionViewModel
import com.loyshowdown.feature.battleui.LineupRecognitionViewModel.RecognizedPet
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicInteger
import uniffi.loy_showdown_ffi.FfiIndividualValues
import uniffi.loy_showdown_ffi.FfiPetBaseStats
import uniffi.loy_showdown_ffi.FfiPetStats
import uniffi.loy_showdown_ffi.battleEnd
import uniffi.loy_showdown_ffi.benchEntryPreview
import uniffi.loy_showdown_ffi.battleReplaceRuntimeSkill
import uniffi.loy_showdown_ffi.battleSetCarriedSkills
import uniffi.loy_showdown_ffi.battleStart
import uniffi.loy_showdown_ffi.battleStateJson
import uniffi.loy_showdown_ffi.battleStep
import uniffi.loy_showdown_ffi.battleStepBoth
import uniffi.loy_showdown_ffi.battleUpsertSidePet
import uniffi.loy_showdown_ffi.calculatePetStats
import uniffi.loy_showdown_ffi.previewSkillDamagesV2
import uniffi.loy_showdown_ffi.previewSkillVariants as ffiPreviewSkillVariants
import uniffi.loy_showdown_ffi.rankEnemySkillCandidates
import uniffi.loy_showdown_ffi.speedLineJson
import uniffi.loy_showdown_ffi.battleSwitchOptionsJson
import uniffi.loy_showdown_ffi.enemyActionValuesJson
import uniffi.loy_showdown_ffi.threatKoRowsJson
import uniffi.loy_showdown_ffi.resolveDisplayedDamage as ffiResolveDisplayedDamage
import uniffi.loy_showdown_ffi.searchBestActionOnSession
import uniffi.loy_showdown_ffi.sessionAdvice
import uniffi.loy_showdown_ffi.wishStrikeViewJson
// ADR-297 P0-2b：决策快照边界（映射 / 建议行 join / 窗口 / 版本戳 / 校验）
import uniffi.loy_showdown_ffi.battleActionIdForSkillSlot
import uniffi.loy_showdown_ffi.battleActionIdForSwitch
import uniffi.loy_showdown_ffi.battleDecisionAdviceRowsJson
import uniffi.loy_showdown_ffi.battleDecisionSnapshotCheckJson
import uniffi.loy_showdown_ffi.battleDecisionStampJson
import uniffi.loy_showdown_ffi.battleLegalActionWindowJson
import uniffi.loy_showdown_ffi.battleLegalActionsJson
import com.loyshowdown.feature.battleui.AdviceUi
import com.loyshowdown.feature.battleui.honestWinRate
import com.loyshowdown.feature.battleui.parseAdvice

/**
 * 悬浮助手战斗引擎管理器（2026-08-26 · 战斗引擎接入）。
 *
 * 职责：
 * - 管理 Rust Core 战斗引擎会话生命周期（battleStart / battleStep / battleEnd）
 * - 从识别结果 + PetRepository 补全精灵数据（六维、技能参数、特性、血脉）
 * - 构建 SnapBattle JSON（对齐 DebugBattleViewModel.buildSnapshotJson 格式）
 * - 解析引擎返回的状态快照为 OverlayState（扩展版，含完整战斗信息）
 * - 提供 AI 推荐动作（MCTS searchBestActionOnSession · 会话态搜索，2026-09-02）
 *
 * 注意：Rust BattleState 为进程级单例，本管理器启动前必须确保无其他活跃会话。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-013（FFI 调用经 IO 线程）、L2-017（非阻塞主线程）
 */
class FloatingBattleEngineManager(
    /** ADR-176：对手价值网资产拷贝/挂载需要应用上下文。 */
    private val appContext: android.content.Context,
    private val petRepository: PetRepository,
    /** ADR-048 F-5：运营埋点（`assistant_advice_shown` 为北极星核心动作之一）。 */
    private val eventTrackRepository: EventTrackRepository,
    /** ADR-206 D7：敌方技能携带率（本服真实数据第一级，`/analytics/pet-skill-usage`）。 */
    private val analyticsRepository: com.loyshowdown.core.data.repository.AnalyticsRepository,
) {

    /**
     * 「阵容未揭示」挂起留痕去重（2026-11-10 报错 61）：同一侧连续挂起只记一行，
     * 避免每帧刷屏；侧别变化或恢复后重置。
     */
    @Volatile
    private var lastUnrevealedLineupSide: Int = -1

    /**
     * ★ ADR-423 D1：协议实际伤害查找表（技能名 → 最新一行 `ObservedDamage`）。
     *
     * 数据来源 = FFI `damage_ledger_json()`（`DamageLedger::latest_by_skill`），
     * 由 `refreshObservedDamage()` 从 `ProtocolCaptureProbe.state.value.damageLedgerJson` 刷新。
     * 不在此处聚合（L1-016：伤害账单点在 Rust `DamageLedger`）。
     */
    @Volatile
    private var observedDamageLookup: Map<String, SkillCellObservedDamage> = emptyMap()

    /** 从 probe state 刷新伤害查找表（每次面板重建前调用）。 */
    @androidx.annotation.WorkerThread
    fun refreshObservedDamage() {
        val json = com.loyshowdown.app.capture.ProtocolCaptureProbe.state.value.damageLedgerJson
        if (json.isBlank()) return
        runCatching {
            val root = org.json.JSONObject(json)
            val latest = root.optJSONArray("latest") ?: return
            val map = mutableMapOf<String, SkillCellObservedDamage>()
            for (i in 0 until latest.length()) {
                val row = latest.getJSONObject(i)
                val name = row.optString("skill_name", "") ?: continue
                if (name.isBlank()) continue
                map[name] = SkillCellObservedDamage(
                    damage = row.optInt("damage", 0),
                    round = row.optInt("round", 0),
                    hpAfter = row.optInt("hp_after", 0),
                )
            }
            observedDamageLookup = map
        }.onFailure {
            Log.w(TAG, "refreshObservedDamage 解析失败: ${it.message}")
        }
    }

    /**
     * ★ ADR-423 D2：能力矩阵判定结果（`CapabilityMatrix::to_json` 的消费端）。
     *
     * `advisor_allowed == false` ⇒ 军师页停发胜率/建议，顶部显示结论句；
     * `estimate_allowed == false` ⇒ 伤害预估格显灰 + 原因。
     * 判定单源在 Rust `capability::evaluate`，此处只消费不复算（L1-016）。
     */
    @Volatile
    private var capabilityAdvisorAllowed: Boolean = true
    @Volatile
    private var capabilityConclusion: String? = null

    /** 从 probe state 刷新能力矩阵（与 refreshObservedDamage 同时机）。 */
    @androidx.annotation.WorkerThread
    fun refreshCapability() {
        val json = com.loyshowdown.app.capture.ProtocolCaptureProbe.state.value.capabilityJson
        if (json.isBlank()) return
        runCatching {
            val root = org.json.JSONObject(json)
            capabilityAdvisorAllowed = root.optBoolean("advisor_allowed", true)
            capabilityConclusion = root.optString("conclusion", "").ifBlank { null }
        }.onFailure {
            Log.w(TAG, "refreshCapability 解析失败: ${it.message}")
        }
    }

    /** 军师是否允许（能力矩阵判定；false = 停发建议/胜率）。 */
    fun isAdvisorAllowed(): Boolean = capabilityAdvisorAllowed

    /** 能力矩阵结论句（null = 无降级）。 */
    fun capabilityConclusionText(): String? = capabilityConclusion

    companion object {
        private const val TAG = "FloatingBattleEngine"

        /**
         * 军师算力档位合法域（实时性方案 v2，2026-08-28）。
         *
         * FFI 路径预算来自 `ai_bridge::grade_config`（非 battle-ai/ai_config.rs 表）：
         * Free=200ms/200 rollout、Standard=800ms/600、Elite=2000ms/1500。
         * 默认档见 [advisorGrade]（M2 2-4 起可配置，原 "Standard" const 硬编码已移除）。
         */
        val VALID_ADVISOR_GRADES = listOf("Free", "Standard", "Elite")

        /**
         * 占位槽下发的占位名（2026-09-10 对局补槽）。
         *
         * `SnapPet.name` 为必填字段，面板随机/空槽无确定精灵、无 PetForm，故以占位名
         * 满足契约；引擎侧以 `is_placeholder=true` 标记该槽仅保序不参战，UI 据
         * [OverlayPet.isPlaceholder] 显示「随机」而非本名。
         */
        private const val PLACEHOLDER_PET_NAME = "随机"
    }

    /** 引擎是否持有活跃会话。 */
    var isActive: Boolean = false
        private set

    /**
     * 本局段位（G4 · 2026-09-04）：master_above / master_below / unknown。
     *
     * 由 [startEngine] 在开局成功时写入；对局中增量匹配等决策读取
     * （大师以下敌方不预设、识别到新精灵时增量补匹配）。随 endEngine 复位。
     */
    var tier: String = "unknown"
        private set

    /**
     * 我方共鸣魔法名（队伍带入 / 协议 `0x132c f35`；ADR-313）。
     *
     * 用途：传给 `wish_strike_view_json` 判定「我方确证通道」是否成立；引擎侧
     * `team_spec.resonance_magic` 是同一事实的规则态副本（此处只为视图层兜底，
     * **不写回引擎**）。
     */
    private var myResonanceMagic: String? = null

    /**
     * 我方当前出战精灵的**协议血脉系别**（creature `f47` → 元素英文名；ADR-313 P1）。
     *
     * 只喂愿力冲击视图（协议优先、队伍配置兜底）；**不写回引擎规则态**（避免影响 AI 搜索）。
     */
    var myActiveBloodElement: String? = null

    /** 当前引擎状态快照（原始 JSON 字符串）。 */
    private var currentStateJson: String? = null

    /**
     * 本局注入的槽位配置快照（推断页「配置推算」的数据源，ADR-206 D2）。
     *
     * 直接存 [startEngine] 实际注入引擎的表——不在 `OverlayState` 里复制一份，
     * 避免「面板显示的配置 ≠ 引擎实际用的配置」二次真相（L1-016）。
     */
    private var mySlotConfigs: Map<Int, EnemyPetConfig> = emptyMap()

    /**
     * 敌方技能携带率（ADR-206 D7 第一级）缓存：键 = 精灵名。
     *
     * 只有服务端 `sample_sufficient=true` 才放进缓存（阈值以下不进缓存、不下发百分比，
     * L1-019）；未达闸/无数据 ⇒ 装配层回落学习面顺序。
     */
    private val skillUsageCache = mutableMapOf<String, List<Pair<String, Double>>>()
    private var skillUsageInflight = false
    private var enemySlotConfigs: Map<Int, EnemyPetConfig> = emptyMap()

    /**
     * 开局快照时两侧发入引擎的 formId 列表（下标 0=我方 1=敌方）。
     *
     * 引擎 state_to_json 不携带 form_uid，回读 OverlayPet 时按槽位回填（引擎按
     * 快照槽序回显、不重排，见首发契约），供 reconcileSkillSlot 技能库反查等
     * 消费；空串 = 该槽随机/未知形态。随 endEngine/开局失败清空。
     */
    private var engineSideFormIds: List<List<String>> = emptyList()

    /**
     * 只读查询某侧各槽 formId（下标 0=我方 1=敌方；占位/未知槽为空串）。
     *
     * 用途（2026-09-11 r8.8 对局补槽的槽位选择依据）：上层以本列表判定
     * 「某 formId 是否已在引擎该侧槽中」（去重）与「首个空槽（占位槽）下标」
     * （[upsertSidePet] 的原位替换目标）。引擎未活跃/已复位时返回空列表。
     *
     * @param sideIdx 0=我方 1=敌方
     */
    fun sideFormIds(sideIdx: Int): List<String> = engineSideFormIds.getOrNull(sideIdx) ?: emptyList()

    /**
     * 最近一次 [startEngine] 失败原因（开局失败诊断强化，2026-09-08）。
     *
     * 现状（用户反馈「技能识别/伤害完全不生效」的传导链）：识别/纠正后 formId 空白
     * （头像未命中 / 随机精灵）→ completeSidePets 全量跳过 → 空队伍防御直接拦下 →
     * 引擎不活跃 → reconcile / 伤害预览 / 军师整链为空，用户侧只有日志无可见原因。
     *
     * 本字段由 startEngine 在成功时置 null、失败（空队伍防御 / 异常）时写入可读原因，
     * MainActivity 在开局失败点读取并弹 BriefNote 引导「识别不足 → 回首发界面纠正」。
     * 随 endEngine 复位。
     */
    var lastStartError: String? = null
        private set

    /**
     * 值①「实测伤害百分比」缓存（2026-09-10 · D1/§6.1）。
     *
     * key = `"side:petIdx:slotIdx"` → 由屏显单次伤害经 [resolveDisplayedDamage] 换算所得
     * 的百分比。缓存原因：引擎每次返回状态 JSON 都会经 [parseSidePets] 重建 OverlaySkill，
     * 若不带缓存，MainActivity 写入的实测值会被下一次刷新冲掉。
     * [applyDisplayedDamage] 在每次状态重建后统一回灌。随 [endEngine]/新开局长清空。
     */
    private val displayedDamagePercents = mutableMapOf<String, Double>()

    /** 当前扩展版 OverlayState（供面板渲染）。 */
    private val _overlayState = MutableStateFlow(OverlayState(scene = "battle", phase = "BATTLE", tier = "", confidence = 0.0))
    val overlayState: StateFlow<OverlayState> = _overlayState.asStateFlow()

    /** 上一次 AI 推荐（供面板展示）。 */
    private val _aiRecommendation = MutableStateFlow<AiRecommendation?>(null)
    val aiRecommendation: StateFlow<AiRecommendation?> = _aiRecommendation.asStateFlow()

    /**
     * 军师五区块建议（M2 2-1 · ADR-044 D1：消费既有 FFI `sessionAdvice()`，经
     * feature/battle-ui 顶层 `parseAdvice` 解析——与 AI 对战页 BattleViewModel
     * **同一入口同一解析器**，保证浮窗④与对战页五区块同源一致）。
     */
    private val _aiAdvice = MutableStateFlow<AdviceUi?>(null)
    val aiAdvice: StateFlow<AdviceUi?> = _aiAdvice.asStateFlow()

    /**
     * 技能面未落地态（ADR-253，2026-11-02 · 报障 #53 复盘）。
     *
     * 协议 4 技已拿到、但引擎当前面仍是图鉴/带入面 ⇒ 军师此刻按「没带的技」算（实机 #53：
     * 水灵协议 4 技 vs 引擎 7 图鉴技，best=羽翼庇护——水灵根本没带）。true 期间停发军师，
     * 面落地后自愈；置位/清位由 [com.loyshowdown.app.MainActivity.applyProtocolSkillPools]
     * 在「闸后确定态」调用（闸前早退不动，避免误伤可信旧面）。
     */
    private val _skillFaceStale = MutableStateFlow(false)
    val skillFaceStale: StateFlow<Boolean> = _skillFaceStale.asStateFlow()

    /** 技能面落地态迁移（幂等；只记迁移，不逐拍刷屏）。 */
    fun setSkillFaceStale(stale: Boolean) {
        if (_skillFaceStale.value == stale) return
        _skillFaceStale.value = stale
        Log.i(
            TAG,
            if (stale) {
                "技能面未落地 ⇒ 军师停发（引擎面仍是图鉴/带入面）"
            } else {
                "技能面已落地 ⇒ 军师恢复"
            },
        )
        // 停发即清两路建议，防面板残留「按图鉴面算出的」过期结论（L1-019 不静默误导）。
        if (stale) clearAdvice()
    }

    /**
     * 军师算力档位（M2 2-4 · ADR-044 D5 配置化）：默认 "Standard"（原 const 硬编码
     * J-4 已移除），经 [setAdvisorGrade] 运行时可调；持久化在 MainActivity 侧
     * SharedPreferences（键 `floating_advisor_grade`，启动时回读写入）。
     * UI 设置入口已落地（ADR-103 批 A3 · 2026-10-12）：悬浮球长按菜单「助手设置」→
     * 设置卡写 prefs 后经 FloatingBallService.onAdvisorGradeChanged 即时回推本方法。
     */
    var advisorGrade: String = "Standard"
        private set

    /** 切换军师算力档位（非法值忽略并告警，L1-018：预算语义由引擎 grade_config 派生）。 */
    fun setAdvisorGrade(grade: String) {
        if (grade == advisorGrade) return
        if (grade !in VALID_ADVISOR_GRADES) {
            Log.w(TAG, "非法军师档位：$grade（合法域 $VALID_ADVISOR_GRADES），忽略")
            return
        }
        advisorGrade = grade
        Log.i(TAG, "军师档位切换：$grade")
    }

    // ── 军师异步化（实时性方案 v3，2026-09-02：会话态搜索）────────
    // 背景：v1 fetchAiRecommendation 把引擎会话 state JSON 直接传 searchBestAction，
    // Rust 侧按 SnapBattle（必须含 my/enemy）反序列化必失败 → 推荐链路静默空转；
    // v2 改「开局 SnapBattle 底稿 + 每回合合并运行时字段」重播种（refreshAdvisorSnapshot），
    // 但 r4 引擎侧初始化后 SnapBattle 不接收 energy/energy_cap，重播种只能回到特性
    // 初始能量（P1-15）；v3 直接改走会话态搜索 searchBestActionOnSession——
    // Rust 在当前进行中会话状态上做 MCTS（保留运行时能量/HP/状态全量，零 JSON 重建）。

    /** 军师后台作用域（SupervisorJob：单次搜索失败不外溢）。 */
    private val advisorScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** 当前军师搜索任务（新回合即重启：启动新搜索前取消上一个）。 */
    private var advisorJob: Job? = null

    /** 军师世代号：每次启动搜索自增；结果发布时世代过期即丢弃（最新者胜）。 */
    private val advisorEpoch = AtomicInteger(0)

    /** AI 推荐数据类。 */
    data class AiRecommendation(
        val actionType: String,       // "use_skill" / "switch_pet"
        val skillIndex: Int = 0,
        val skillName: String = "",
        val petIndex: Int = 0,
        val petName: String = "",
        val reason: String = "",
        /** 推荐所属引擎回合（世代号语义：UI 据此丢弃过期建议）。 */
        val turn: Int = 0,
    )

    // ── 引擎生命周期 ──────────────────────────────────────────

    /**
     * 启动战斗引擎会话。
     *
     * @param myPets 我方 6 槽识别结果（name + formId + skills）
     * @param enemyPets 敌方识别到的精灵（可能不满 6）
     * @param myStarterIndex 我方首发索引
     * @param enemyStarterIndex 敌方首发索引
     * @param homeSideIdx 主控方（0=我方，1=敌方；悬浮助手场景固定 0）
     * @param enemyConfigs 敌方数据匹配结果（索引 → 配置；空 = 回退现状种族值直传；
     *        G4 2026-09-04：大师以下调用方传空表 = 不预设敌方配置）
     * @param tier 段位（master_above / master_below / unknown，G4 分流日志/记录用，
     *        仅做状态记录，引擎运算由 enemyConfigs 决定）
     * @return 初始状态快照的 OverlayState，失败返回 null
     */
    suspend fun startEngine(
        myPets: List<RecognizedPet>,
        enemyPets: List<RecognizedPet>,
        myStarterIndex: Int,
        enemyStarterIndex: Int,
        homeSideIdx: Int = 0,
        enemyConfigs: Map<Int, EnemyPetConfig> = emptyMap(),
        /** 我方槽位配置注入（2026-08-27）：已保存出战队伍的真实个体值/性格/血脉/技能，
         *  与 enemyConfigs 共用 [EnemyPetConfig] 结构经同一补全通道生效；
         *  空表 = 回退识别产物默认行为（种族值直传 + 技能池前 4）。 */
        myConfigs: Map<Int, EnemyPetConfig> = emptyMap(),
        myWentFirst: Boolean? = null,
        tier: String = "unknown",
        /**
         * 我方携带的共鸣魔法名（`愿力强化` / `进化之力` / `光合治愈`；null = 未代入）。
         *
         * 2026-11-04 实机（用户）：携带愿力强化但合法动作里从没有「愿力冲击」。
         * 根因 = 两端**从未把共鸣魔法传进引擎**（本参数此前不存在）：引擎
         * `has_resonance_magic()` 恒 false ⇒ `can_use_resonance` 恒 false ⇒ 不生成
         * 共鸣动作与愿力冲击（引擎侧能力早在 `resonance_phase_resolver` 就有）。
         */
        myResonanceMagic: String? = null,
    ): OverlayState? {
        if (isActive) {
            Log.w(TAG, "引擎已有活跃会话，先结束")
            endEngine()
        }
        // 新开局：清空上一局残存的实测伤害百分比缓存（值①，见 [displayedDamagePercents]）
        displayedDamagePercents.clear()
        mySlotConfigs = myConfigs
        enemySlotConfigs = enemyConfigs
        return try {
            // 1. 补全双方精灵数据（PetRepository 反查六维/技能/特性/血脉）
            //    槽位配置命中时按 calculatePetStats 计算最终六维：
            //    我方 = 已保存出战队伍；敌方 = 阵容广场匹配（EnemyConfigMatcher 产物）
            //    首发契约（2026-09-03）：pets 保持槽序，首发经 side.current_idx 指定，不再置顶重排。
            val mySidePets = completeSidePets(myPets, myConfigs)
            val enemySidePets = completeSidePets(enemyPets, enemyConfigs)

            // 空队伍防御（2026-09-04 真机定位；2026-09-10 占位保位后改按「有效精灵数」判定；
            // 2026-09-11 r8.8 大师以下敌方豁免）：
            // formId 空白槽现以占位（is_placeholder）保位、不参战。拦截口径：
            // - 我方：有效精灵为 0 = 识别/纠正整侧失败（我方阵容必然可知）→ 拦截；
            // - 敌方：master_below（大师以下）敌方阵容本就不可见，面板下发 6 个随机占位槽，
            //   开局必然 enemyRealCount=0（属预期而非失败），待对局中识别到敌方精灵后经
            //   FFI `battle_upsert_side_pet` 增量原位补槽（见 [upsertSidePet]）→ 放行；
            //   其余段位（master_above/unknown）敌方有效为 0 仍视为识别失败 → 拦截。
            val myRealCount = mySidePets.count { !it.isPlaceholder }
            val enemyRealCount = enemySidePets.count { !it.isPlaceholder }
            val enemyAllPlaceholderAllowed = tier == "master_below"
            if (myRealCount == 0 || (enemyRealCount == 0 && !enemyAllPlaceholderAllowed)) {
                fun sideDiag(label: String, raw: List<RecognizedPet>, ok: Int) {
                    Log.e(
                        TAG,
                        "空队伍防御：$label 有效 ${ok}/${raw.size} 只 —— 入参 formId 分布=" +
                            raw.map { "${it.name}@${it.formId}" } +
                            "（formId 空白或 PetRepository 反查失败会以占位保位；" +
                            "若全为空白多为识别头像未命中/随机精灵，属识别侧问题）",
                    )
                }
                sideDiag("我方", myPets, myRealCount)
                sideDiag("敌方", enemyPets, enemyRealCount)
                // 开局失败诊断（2026-09-08）：有效精灵不足 = 识别/纠正后无可用精灵——写可读原因，
                // MainActivity 在失败点读取并引导「识别不足 → 回首发界面纠正/补全」。
                lastStartError =
                    "引擎开局失败：精灵识别不足（我方有效 $myRealCount/${myPets.size}、" +
                        "敌方有效 $enemyRealCount/${enemyPets.size}）——多为头像未命中或" +
                        "随机精灵致 formId 空白。请结束本局重开，在首发界面确认/纠正精灵后再开始。"
                return null
            }

            // 2. 构建 SnapBattle JSON（含谁先手标记）
            val snapJson = buildSnapshotJson(
                mySidePets, enemySidePets, homeSideIdx, myWentFirst,
                myCurrentIdx = myStarterIndex,
                enemyCurrentIdx = enemyStarterIndex,
                myResonanceMagic = myResonanceMagic,
            )
            Log.d(TAG, "SnapBattle JSON: $snapJson")

            // 3. 调用 Rust 引擎开局
            val initJson = withContext(Dispatchers.IO) {
                // ADR-176：AI 对手价值网（每进程首次拷资产+挂载；失败回退纯 rollout，不阻塞开局）。
                com.loyshowdown.core.data.engine.OpponentValueNet.ensureLoaded(appContext)
                battleStart(snapJson, "Free")
            } ?: throw IllegalStateException("Rust battleStart 返回 null")

            Log.d(TAG, "引擎初始化成功，turn=${JSONObject(initJson).optInt("turn")}")
            // 记录快照 formId（2026-09-08）：此后所有引擎状态回读按槽位回填 OverlayPet.formId。
            // 占位槽无 formId → 空串（与引擎侧 is_placeholder 槽一一对应，槽序保持）。
            engineSideFormIds = listOf(
                mySidePets.map { it.pet?.id ?: "" },
                enemySidePets.map { it.pet?.id ?: "" },
            )

            // 3.5 敌方配置变体注入（已移除，2026-09-10 · 浮窗伤害范围 D7 方案 a）：
            //     伤害范围改由 Rust `preview_skill_damages_v2` 内部全枚举（依据快照
            //     base_stats 重算 IV×性格 3750 组合）产生，Android 不再构造/注入变体。

            // 4. 解析初始状态为 OverlayState（含谁先手标记）+ 注入我方预计伤害预览（A1 全链路）。
        //    preview_skill_damages 读 Rust 会话，用 damage-core 真实公式结算我方当前出战精灵
        //    每技能打敌方当前场上精灵的伤害，与后续实际回合结算同源（用户要求「真正计算完整伤害」）。
            val state = withPreviews(
                parseEngineState(initJson, "starter_select").copy(myWentFirst = myWentFirst),
            )
            currentStateJson = initJson
            this.myResonanceMagic = myResonanceMagic
            isActive = true
            // G4（2026-09-04）：记录本局段位（大师分流配置策略来源），供对局中
            // 增量匹配等决策读取；仅在启动成功时更新（失败保持上次值无意义）。
            this.tier = tier
            Log.i(
                TAG,
                "引擎开局成功: tier=$tier 敌方槽=${enemySidePets.size} " +
                    "enemyConfigs=${enemyConfigs.size}（L1 预设/空表=大师以下不预设）",
            )
            lastStartError = null  // 开局成功：清上次失败诊断
            _overlayState.value = state

            // 5. 异步获取 AI 推荐（v3 会话态搜索：不阻塞 startEngine 返回）
            launchAdvisor(initJson)

            state
        } catch (e: Exception) {
            Log.e(TAG, "引擎启动失败: $e", e)
            isActive = false
            engineSideFormIds = emptyList()
            // 开局失败诊断（2026-09-08）：异常路径同样写入可读原因供上层提示
            lastStartError = "引擎开局异常：${e.message}"
            null
        }
    }

    /**
     * 执行玩家动作并推进一回合。
     *
     * @param actionJson 动作 JSON（如 {"type":"use_skill","skill_index":0}）
     * @return 新状态的 OverlayState，失败返回 null
     */
    suspend fun executeAction(actionJson: String): OverlayState? {
        if (!isActive) return null
        return try {
            val newJson = withContext(Dispatchers.IO) {
                battleStep(actionJson)
            } ?: throw IllegalStateException("Rust battleStep 返回 null")

            val isFinished = JSONObject(newJson).optBoolean("finished", false)
            val scene = if (isFinished) "battle_result" else "battle_4skills"
            // 每回合后刷新我方当前出战精灵的预计伤害预览（A1 全链路：换人/属性变化即时生效）
            val state = withPreviews(parseEngineState(newJson, scene))
            currentStateJson = newJson
            _overlayState.value = state

            if (isFinished) {
                Log.i(TAG, "对局结束，winner=${JSONObject(newJson).opt("winner")}")
                // 不立即 endEngine，让 MainActivity 处理结算逻辑
            } else {
                // ADR-297：动作已提交 → 先收口本决策点快照，**再**刷新建议。
                // 顺序不能反：launchAdvisor 会用新回合的上下文覆盖 pendingDecision。
                takeDecisionSnapshotJson(actionJson)?.let { decisionSink?.invoke(it) }
                launchAdvisor(newJson)
            }

            state
        } catch (e: Exception) {
            Log.e(TAG, "执行动作失败: $e", e)
            null
        }
    }

    /**
     * 自动驱动双方真实动作同步（D1，2026-08-28）：识别到对局中「双方真实横幅动作」后，
     * 调用 Rust `battle_step_both`（side0=我方 / side1=敌方）推进引擎——不再由 MCTS
     * 替敌方编造动作，而是用实况动作回放，使引擎模拟态与真实对局趋同。
     *
     * Rust 暂停-恢复协议：双方保持暂停（不自动解决），我方暂停需 `complete_switch`
     * 等恢复指令，敌方同理。正常回合则两侧各需一个 `Turn` 动作（use_skill/switch_pet）。
     *
     * 与 [executeAction]（单方 `battleStep`）互补：保持手动模式路径不变，自动路径
     * 走本方法。成功后同步刷新当前出战精灵预计伤害预览（A1 全链路）；军师推荐异步
     * 重启（实时性 v2：不再阻塞本方法返回，状态上屏与 recordTurn 先行，最新者胜）。
     *
     * @param myActionJson 我方动作 JSON（正常回合 use_skill/switch_pet；我方强换暂停时 complete_switch）
     * @param enemyActionJson 敌方动作 JSON（同结构）。暂停-恢复分支容忍空串（忽略该侧）；
     *        正常回合分支要求两侧均为有效 Turn 动作，任一侧为空引擎返回 Err——调用方应保证
     *        正常回合两侧动作齐全（就绪判定见 MainActivity.resolveAutoActions）。
     * @return 新状态的 OverlayState；引擎未活跃或**同步失败时返回 null**
     *         （2026-09-03 语义修正：失败不再静默退回旧状态——旧语义让调用方无法区分
     *         成败，且去重键已提前写入导致该回合永久丢失；现返回 null 交由调用方
     *         决定重试/放弃本回合）。
     */
    suspend fun syncBattleFromAuto(
        myActionJson: String,
        enemyActionJson: String,
    ): OverlayState? {
        if (!isActive) return null
        return try {
            val newJson = withContext(Dispatchers.IO) {
                battleStepBoth(myActionJson, enemyActionJson)
            } ?: throw IllegalStateException("Rust battleStepBoth 返回 null")

            val isFinished = JSONObject(newJson).optBoolean("finished", false)
            val scene = if (isFinished) "battle_result" else "battle_4skills"
            val state = withPreviews(parseEngineState(newJson, scene))
            currentStateJson = newJson
            _overlayState.value = state

            if (isFinished) {
                Log.i(TAG, "自动驱动：对局结束，winner=${JSONObject(newJson).opt("winner")}")
            } else {
                // ADR-297：先收口本决策点快照，再刷新建议（顺序见 executeAction 同处注释）。
                takeDecisionSnapshotJson(myActionJson)?.let { decisionSink?.invoke(it) }
                launchAdvisor(newJson)
            }
            state
        } catch (e: Exception) {
            // 引擎解析失败/Go 分支返回 Err（如正常回合某侧传入空串）：返回 null，
            // 由调用方清空回合缓冲并计数（连续失败上限见 MainActivity，F9 防自旋）。
            Log.e(TAG, "同步双方动作失败（返回 null，本回合交由调用方处理）: $e", e)
            null
        }
    }

    /** 结束引擎会话，释放 Rust 侧 BattleState。 */
    fun endEngine() {
        if (!isActive) {
            // 引擎未活跃也可能残留军师任务（如开局失败路径），统一清理
            cancelAdvisor()
            _aiAdvice.value = null
            engineSideFormIds = emptyList()
            lastStartError = null
            displayedDamagePercents.clear()
            return
        }
        try {
            battleEnd()
        } catch (e: Exception) {
            Log.w(TAG, "battleEnd 异常: $e")
        }
        isActive = false
        currentStateJson = null
        engineSideFormIds = emptyList()
        lastStartError = null
        tier = "unknown"
        // 我方共鸣随会话销毁清空（ADR-313：否则下一局未带入队伍时会沿用上一局的名字）
        myResonanceMagic = null
        myActiveBloodElement = null
        // 值①缓存随会话销毁清空（新开局重新由屏显伤害写入，见 [displayedDamagePercents]）
        displayedDamagePercents.clear()
        cancelAdvisor()
        _aiRecommendation.value = null
        _aiAdvice.value = null
        Log.d(TAG, "引擎会话已结束")
    }

    /** 停止军师搜索（endEngine / 会话重建时调用）。 */
    private fun cancelAdvisor() {
        advisorEpoch.incrementAndGet() // 使在途结果全部过期
        advisorJob?.cancel()
        advisorJob = null
    }

    // ── AI 推荐（v3：会话态搜索 + 世代号最新者胜，2026-09-02）──────

    /**
     * 异步启动军师（P1-15 · 会话态搜索；M2 2-1 起双路：单动作主卡 + 五区块分析）。
     *
     * - **单动作主卡**：在当前进行中的引擎会话上跑 MCTS（`searchBestActionOnSession`），
     *   保留运行时能量/HP/增益减益/状态全量（v2 的快照刷新/旋转合并逻辑已删除）；
     * - **五区块分析**：消费既有 FFI `sessionAdvice()`（与 AI 对战页同一入口），经
     *   顶层 `parseAdvice` 解析（与 BattleViewModel 同一解析器）写 [aiAdvice]；
     * - ✅ E-11 已收敛（ADR-122 P3-2，2026-10-15）：单动作主卡（searchBestActionOnSession）
     *   与五区块（sessionAdvice）同为**纯估值搜索**——主卡侧前置启发式（击杀优先/
     *   紧急换人）已关（without_frontier_heuristics），旧「三规则止损短路固定胜率」
     *   亦已废除；两入口建议同源同义，胜率/差异可比。
     * - 新回合即重启：取消上一个任务、世代号自增；FFI 调用本身不可中断，
     *   在途结果由世代号校验丢弃（CPU 浪费有界 = 单次预算）；
     * - 完成后写两路 StateFlow（带引擎回合号），不阻塞任何调用方；
     * - 引擎已分胜负或暂停等待玩家输入（阵亡换人/进化方向等）时单动作返回 null
     *   （五区块仅受「已分胜负」约束，暂停态仍可给出分析）。
     */
    private fun launchAdvisor(stateJson: String) {
        val state = runCatching { JSONObject(stateJson) }.getOrNull() ?: return
        if (state.optBoolean("finished", false)) return
        // ADR-253：技能面未落地 ⇒ 停发（此刻算的是图鉴/带入面，会推荐根本没带的技）。
        // 与 finished 同一早退位置：停发即清两路，避免面板残留上一次的过期结论。
        if (_skillFaceStale.value) {
            Log.i(TAG, "技能面未落地 ⇒ 本回合军师停发（skill_sync，面落地后自愈）")
            clearAdvice()
            return
        }
        advisorJob?.cancel()
        val epoch = advisorEpoch.incrementAndGet()
        val turn = state.optInt("turn", 0)
        advisorJob = advisorScope.launch {
            try {
                // 单动作主卡：MCTS 会话态搜索（暂停等待输入时 Rust 返回 null → 主卡保持）
                val result = runCatching { searchBestActionOnSession(0u, advisorGrade) }.getOrNull()
                // 五区块分析：battle_advisor（M2 2-1 · 同一 sessionAdvice 入口）
                // ADR-253：胜率诚实降级——本函数已在 finished 时提前返回，故饱和闸
                //（未终局却 ≈100%/0%）在此可直接判定；平局产物同样降级为「—」。
                // ADR-297：原文另存一份供决策快照使用（契约评估行由 Rust 单点 join）。
                val rawAdvice = runCatching { sessionAdvice() }.getOrNull()
                val blocks = runCatching {
                    rawAdvice?.let { parseAdvice(it)?.honestWinRate() }
                }.getOrNull()
                // 最新者胜：仅当期间无新回合（世代未变）才发布
                if (advisorEpoch.get() != epoch) {
                    Log.d(TAG, "军师结果过期丢弃（epoch=$epoch current=${advisorEpoch.get()}）")
                    return@launch
                }
                if (result == null) {
                    Log.w(TAG, "军师搜索无结果（epoch=$epoch turn=$turn）")
                } else {
                    _aiRecommendation.value = buildRecommendation(result, stateJson, turn)
                }
                _aiAdvice.value = blocks
                // ADR-048 F-5：建议送达即埋点（核心动作 C，北极星口径）。
                // 落在此处而非浮窗 Compose 渲染回调：**渲染会随重组重复触发**，
                // 而这里是「一轮建议真正产出且通过世代校验」的单点，与业务语义一一对应。
                // `blocks` 为 null（引擎已分胜负/解析失败）时不记——那不是一次价值交付。
                if (blocks != null) {
                    eventTrackRepository.trackEvent(
                        TrackEvents.ASSISTANT_ADVICE_SHOWN,
                        JsonObject().apply { addProperty("grade", advisorGrade) },
                    )
                }
                // ADR-297：缓存本决策点的上下文（合法动作 + 建议行 + 窗口），
                // 待回合推进时用实际动作补 chosen 再收口——建议产出时还不知道玩家选什么，
                // 此时直接落库只会得到全 unrated 的废数据。
                cacheDecisionContext(turn, rawAdvice)
            } catch (e: Exception) {
                Log.w(TAG, "AI 推荐获取失败: $e")
            }
        }
    }

    /**
     * 清空两路建议并停掉在途搜索（M2 2-3 · ADR-044 D3：降级停发诚实呈现）。
     *
     * MainActivity.degradeBattle 调用：降级期间 launchAdvisor 不再被触发
     * （tryAdvanceTurn 前置拦截 + ensureAdvisorFresh 门禁），旧建议**不残留**
     * ——降级态下面板显式「本局数据降级」，不得继续显示降级前的过期建议。
     */
    fun clearAdvice() {
        cancelAdvisor()
        _aiRecommendation.value = null
        _aiAdvice.value = null
    }

    // ── ADR-297：决策快照采集（两段式） ──────────────────────────────────────

    /**
     * 一个决策点的上下文：**建议产出时缓存**，**动作提交时收口**。
     *
     * 为什么必须两段：建议产出时玩家还没出手，此时落库的 `chosen` 只能为空 ⇒ 对拍全
     * `unrated`（废数据）。故先缓存上下文，等实际动作到达再补 `chosen` 并入队。
     */
    private data class PendingDecisionContext(
        /** 建议面向的**协议**回合号（取自推进前的 overlay 状态；未知 = null ⇒ 不记录）。 */
        val protocolTurn: Int?,
        val window: String,
        /** 合法动作信封 JSON（契约 v2：`{turn, state_fingerprint, actions}`）。 */
        val legalActionsJson: String,
        val adviceRowsJson: String?,
        val skillFaceSource: String,
        /** ADR-298 D4-1：建议行不可用时的原因（null = 可用）。禁止静默空缺。 */
        val adviceUnavailableReason: String? = null,
    )

    @Volatile
    private var pendingDecision: PendingDecisionContext? = null

    /** 本局会话 id（app 层在对局开始时设置；空 ⇒ 不记录）。 */
    @Volatile
    var decisionSessionId: String? = null

    /** 快照出口（app 层接 `session.recordDecisionSnapshot`；null ⇒ 不记录）。 */
    @Volatile
    var decisionSink: ((String) -> Unit)? = null

    /** app 版本（`BuildConfig.VERSION_NAME`；app 层设置；空 ⇒ 不记录）。 */
    @Volatile
    var decisionAppVersion: String = ""

    /** 数据包版本（`PetRepository.getDataVersionInfo()` 首项；空 ⇒ 未知 ⇒ 不记录）。 */
    @Volatile
    var decisionDataVersion: String = ""

    /**
     * 缓存本决策点上下文。
     *
     * 只在引擎侧窗口非 `none` 时缓存（结算/暂停不是决策点）。`protocolTurn` 取**推进前**
     * 的 overlay 状态——建议是为那一回合做的；`protocolRoundKnown=false` 时留 null，
     * 收口阶段据此拒绝记录（宁可少一条，也不给快照标错回合）。
     * `skill_face_source` 只读引擎自己的 `skill_face_calibrated`，不在此处另做判断。
     */
    private fun cacheDecisionContext(engineTurn: Int, rawAdvice: String?) {
        val window = runCatching {
            JSONObject(battleLegalActionWindowJson()).optString("window", "none")
        }.getOrDefault("none")
        if (window == "none") {
            pendingDecision = null
            return
        }
        val legalJson = runCatching { battleLegalActionsJson(0u.toUByte()) }.getOrNull()
            ?: """{"turn":null,"state_fingerprint":null,"actions":[]}"""
        // ADR-298 D4-1：建议与合法集必须来自**同一决策点**。
        // 两侧 turn/state_fingerprint 任一不一致 ⇒ 丢弃建议行并记原因
        //（协议已推进/引擎态已变），禁止拿旧快照冒充当前建议（L1-019）。
        val legalPoint = parseLegalActionsDecisionPoint(legalJson)
        val adviceJson = rawAdvice?.let { runCatching { JSONObject(it) }.getOrNull() }
        val rec = adviceJson?.optJSONObject("my_recommendation")
        val adviceTurn = rec?.let { if (it.isNull("turn")) null else it.optInt("turn") }
        val adviceFp = rec?.optString("state_fingerprint")?.takeIf { s -> s.isNotBlank() }
        val sameDecisionPoint = adviceTurn != null &&
            adviceFp != null &&
            adviceTurn == legalPoint.turn &&
            adviceFp == legalPoint.stateFingerprint
        val rowsJson = if (sameDecisionPoint) {
            rawAdvice?.let { advice ->
                runCatching { battleDecisionAdviceRowsJson(advice) }.getOrNull()
            }
        } else {
            null
        }
        val unavailableReason = when {
            rawAdvice == null -> "advice_missing"
            rec == null -> "advice_shape_invalid"
            adviceTurn == null || adviceFp == null -> "advice_decision_point_missing"
            !sameDecisionPoint -> "decision_point_mismatch"
            rowsJson == null -> "advice_rows_unavailable"
            else -> null
        }
        val faceCalibrated = runCatching {
            JSONObject(legalJson).optJSONArray("actions")?.let { rows ->
                rows.length() > 0 && rows.getJSONObject(0).optBoolean("skill_face_calibrated", false)
            } ?: false
        }.getOrDefault(false)
        val overlay = _overlayState.value
        pendingDecision = PendingDecisionContext(
            protocolTurn = if (overlay.protocolRoundKnown) overlay.protocolTurn else null,
            window = window,
            legalActionsJson = legalJson,
            adviceRowsJson = rowsJson,
            skillFaceSource = if (faceCalibrated) "carried" else "none",
            adviceUnavailableReason = unavailableReason,
        )
        val legalCount = runCatching {
            JSONObject(legalJson).optJSONArray("actions")?.length() ?: 0
        }.getOrDefault(0)
        Log.d(
            TAG,
            "决策上下文已缓存: window=$window turn=${overlay.protocolTurn} 合法=$legalCount " +
                "决策点一致=$sameDecisionPoint" + (unavailableReason?.let { " 建议停发=$it" } ?: ""),
        )
    }

    /**
     * 收口：用实际动作补 `chosen`，组 envelope，过 Rust 校验，返回可入库的 JSON。
     *
     * **取用即清**（一个决策点只收口一次）。返回 null 的任一情形都**不记录**：
     * 无缓存 / 协议回合未知 / 会话或版本戳缺失 / 校验有阻断项。禁止用占位值补齐（L1-019）。
     *
     * `chosen.source` 一律 `unknown`：悬浮助手的动作来自 OCR 横幅镜像，不是协议真值，
     * 也不代表玩家本人点击（**不得标 `human`**）。
     */
    fun takeDecisionSnapshotJson(myActionJson: String?): String? {
        val ctx = pendingDecision ?: return null
        pendingDecision = null

        // 占位推进（识别缺失时缺失侧填 resonance_only 强推一回合）不是玩家决策：
        // 照常收口会把「没识别到」记成「玩家用了共鸣」。宁可少一条（真实共鸣换行动
        // 极少见，损失可接受），也不污染数据集——这也是 ADR-297 §10 记的陷阱之二。
        if (myActionJson?.contains("\"resonance_only\"") == true) {
            Log.d(TAG, "决策快照丢弃：占位推进（resonance_only），非玩家决策")
            return null
        }

        val turn = ctx.protocolTurn ?: run {
            Log.d(TAG, "决策快照丢弃：协议回合未知（不标错回合）")
            return null
        }
        val sessionId = decisionSessionId?.takeIf { it.isNotBlank() } ?: run {
            Log.d(TAG, "决策快照丢弃：会话 id 未设置")
            return null
        }
        if (decisionAppVersion.isBlank() || decisionDataVersion.isBlank()) {
            Log.d(TAG, "决策快照丢弃：版本戳不完整（app=${decisionAppVersion} data=${decisionDataVersion}）")
            return null
        }

        val stamp = runCatching { JSONObject(battleDecisionStampJson()) }.getOrNull() ?: return null
        // 契约 v2（ADR-298 D4-1）：合法动作是信封对象，`actions` 才是行数组。
        val legal = runCatching {
            JSONObject(ctx.legalActionsJson).optJSONArray("actions")
        }.getOrNull() ?: JSONArray()
        val rows = ctx.adviceRowsJson
            ?.let { runCatching { JSONObject(it) }.getOrNull() }
            ?.takeIf { it.optBoolean("ok", false) }
        val chosenActionId = resolveChosenActionId(myActionJson)

        val advice = JSONObject().apply {
            // 没有可用建议行 ⇒ 显式停发 + 原因（空数组不得冒充「没有建议」，G3）
            put("issued", rows != null)
            if (rows == null) {
                put("reason", ctx.adviceUnavailableReason ?: "advice_rows_unavailable")
            }
            rows?.let {
                it.optString("best_action_id", "").takeIf { v -> v.isNotBlank() }
                    ?.let { v -> put("best_action_id", v) }
                if (!it.isNull("baseline_win_rate")) put("baseline_win_rate", it.optDouble("baseline_win_rate"))
                put("action_win_rates", it.optJSONArray("rows") ?: JSONArray())
            }
            put("ai_grade", advisorGrade)
        }

        val snapshot = JSONObject().apply {
            put("schema", "decision_snapshot/v1")
            put("battle", JSONObject().apply {
                put("ledger_id", sessionId)
                put("source", "capture")
            })
            put("turn", turn)
            put("round_seq", 0)
            put("window", ctx.window)
            put("ts_usec", System.currentTimeMillis() * 1000)
            put("fact", JSONObject().apply {
                put("active", JSONObject())
                put("skill_face_source", ctx.skillFaceSource)
            })
            put("legal_actions", legal)
            put("legal_action_total", legal.length())
            put("advice", advice)
            put("chosen", JSONObject().apply {
                chosenActionId?.let { id -> put("action_id", id) }
                put("source", "unknown")
            })
            put("stamp", JSONObject().apply {
                stamp.optString("engine_rev", "").takeIf { it.isNotBlank() }?.let { put("engine_rev", it) }
                put("data_version", decisionDataVersion)
                put("parser_rev", stamp.optString("parser_rev", ""))
                put("app_version", decisionAppVersion)
            })
        }

        val check = runCatching {
            JSONObject(battleDecisionSnapshotCheckJson(snapshot.toString()))
        }.getOrNull() ?: return null
        if (!check.optBoolean("ok", false)) {
            Log.w(TAG, "决策快照校验未通过，丢弃: ${check.optString("error", "")} 阻断=${check.optInt("blocking")}")
            return null
        }
        Log.i(TAG, "决策快照入库: turn=$turn 合法=${legal.length()} 可评价=${check.optJSONObject("shadow")?.optString("state")}")
        return snapshot.toString()
    }

    /**
     * 实际动作 JSON → `action_id`（经 Rust 单点编码，客户端不拼字符串，G1）。
     *
     * 只认可确定的两种形态；`resonance_only` / 占位动作等一律返回 null（记 `unrated`）。
     */
    private fun resolveChosenActionId(actionJson: String?): String? {
        if (actionJson.isNullOrBlank()) return null
        return runCatching {
            val obj = JSONObject(actionJson)
            when (obj.optString("type")) {
                "use_skill" -> {
                    val index = obj.optInt("skill_index", -1)
                    if (index < 0) null else {
                        JSONObject(battleActionIdForSkillSlot(index.toUInt())).optString("action_id").takeIf { it.isNotBlank() }
                    }
                }
                "switch_pet" -> {
                    val slot = obj.optInt("pet_index", -1)
                    if (slot < 0 || slot > 255) null else {
                        JSONObject(battleActionIdForSwitch(slot.toUByte())).optString("action_id").takeIf { it.isNotBlank() }
                    }
                }
                else -> null
            }
        }.getOrNull()
    }

    /**
     * 解析 MCTS 结果为 [AiRecommendation]（补齐名称与槽位索引）。
     *
     * Rust 返回的动作 JSON 不含名称（仅索引）；技能名取引擎会话当前出战精灵技能槽，
     * switch_pet 的 pet_index 以**引擎队伍原顺序**（stateJson sides[0].pets 下标）为索引，
     * 直接使用（v3 会话态搜索不做「当前出战居首」旋转，无需还原映射）。
     */
    private fun buildRecommendation(actionJson: String, stateJson: String, turn: Int): AiRecommendation? {
        val obj = runCatching { JSONObject(actionJson) }.getOrNull() ?: return null
        val mySide = runCatching { JSONObject(stateJson) }
            .getOrNull()?.optJSONArray("sides")?.optJSONObject(0)
        val myPets = mySide?.optJSONArray("pets")
        return when (obj.optString("type")) {
            "use_skill" -> {
                val skillIdx = obj.optInt("skill_index", 0)
                val cur = myPets?.optJSONObject(mySide.optInt("current_idx", 0))
                val skillName = cur?.optJSONArray("skills")?.optJSONObject(skillIdx)
                    ?.optString("name")?.takeIf { it.isNotEmpty() } ?: "技能$skillIdx"
                AiRecommendation(
                    actionType = "use_skill",
                    skillIndex = skillIdx,
                    skillName = skillName,
                    turn = turn,
                )
            }
            "switch_pet" -> {
                val petIdx = obj.optInt("pet_index", 0)
                val petName = myPets?.optJSONObject(petIdx)?.optString("name")
                    ?.takeIf { it.isNotEmpty() } ?: "精灵$petIdx"
                AiRecommendation(
                    actionType = "switch_pet",
                    petIndex = petIdx,
                    petName = petName,
                    turn = turn,
                )
            }
            else -> null
        }
    }

    // ── 数据补全 ──────────────────────────────────────────────

    /**
     * 从识别结果补全精灵完整数据（对齐 DebugBattleViewModel.buildSidePets）。
     *
     * 识别结果只有 name + formId + skillNames → 通过 PetRepository 反查：
     * - PetForm（六维属性、trait_name、types）
     * - Skill 列表（power, type, category, priority, cost）
     *
     * 槽位配置（2026-08-27 语义泛化，[EnemyPetConfig] 双侧复用）：
     * - 我方：已保存出战队伍 / 面板选中队伍的真实个体值/性格/血脉/技能（MainActivity 按槽合并产物）；
     * - 敌方（2026-08-26 · 阵容广场数据匹配）：EnemyConfigMatcher 产物。
     *
     * **占位保位（2026-09-10 对局补槽）**：**保长保位**——输出列表长度与入参一致、
     * 下标 = 面板槽位序号（不再压缩跳过空槽），formId 空白/反查失败的槽以
     * [CompleteSidePet.isPlaceholder] 占位下发（引擎侧 `is_placeholder` 不参战），
     * 使 [slotConfigs]（面板槽序号）与引擎数组下标严格对齐。
     */
    private suspend fun completeSidePets(
        pets: List<RecognizedPet>,
        slotConfigs: Map<Int, EnemyPetConfig> = emptyMap(),
    ): List<CompleteSidePet> = pets.mapIndexed { index, pet ->
        completeSidePet(pet, slotConfigs[index])
    }

    /**
     * 单槽精灵补全（[completeSidePets] 与对局补槽 [upsertSidePet] 共用，L2-011 单一真相源）：
     * 命中 [config] 时用 calculatePetStats（种族值 + 个体值 + 性格修正）算最终六维，
     * 技能优先匹配配置 skillNames；血脉注入 bloodline_type/element。
     *
     * 占位槽：formId 空白（面板随机/空槽）或 PetForm 反查失败 → 返回
     * `pet = null, isPlaceholder = true`，保留下标、不参战；对局中识别到真实精灵后
     * 经 [upsertSidePet]（FFI `battle_upsert_side_pet`）原位替换即恢复正常参战。
     */
    private suspend fun completeSidePet(
        pet: RecognizedPet,
        config: EnemyPetConfig? = null,
    ): CompleteSidePet {
        val formId = pet.formId.takeIf { it.isNotBlank() }
        val form = formId?.let { petRepository.getPetById(it) }
        if (formId == null || form == null) {
            if (formId != null) Log.w(TAG, "未找到 PetForm: formId=$formId name=${pet.name}")
            return CompleteSidePet(pet = null, skills = emptyList(), isPlaceholder = true)
        }
        // 技能补全：优先匹配到的配置技能名，其次识别技能名，最后技能池前 4
        val allSkills = petRepository.skillsForForm(formId)
        val preferredSkillNames = config?.skillNames?.takeIf { it.isNotEmpty() }
            ?: pet.skills
        // ADR-263：技能面来源标记——只有「识别/配置给出的技能名」才算真值面；
        // 回落到图鉴池前 4（`allSkills.take(4)`）是**推测面**，必须声明 assumed，
        // 否则引擎军师会按图鉴池推荐本局没带的技（与桌面 2026-11-03 同源缺陷）。
        var faceAssumed = false
        val matchedSkills = if (preferredSkillNames.isNotEmpty()) {
            preferredSkillNames.mapNotNull { skillName ->
                allSkills.find { it.name == skillName }
            }.ifEmpty {
                faceAssumed = true
                allSkills.take(4)
            }
        } else {
            faceAssumed = true
            allSkills.take(4)
        }
        // 命中配置：calculatePetStats（种族值 + 个体值 + 性格修正）算最终六维
        val finalStats = config?.let { cfg ->
            withContext(Dispatchers.IO) {
                calculatePetStats(
                    FfiPetBaseStats(
                        form.hp, form.attack, form.magicAttack,
                        form.defense, form.magicDefense, form.speed,
                    ),
                    FfiIndividualValues(
                        cfg.ivs[0], cfg.ivs[1], cfg.ivs[2],
                        cfg.ivs[3], cfg.ivs[4], cfg.ivs[5],
                    ),
                    cfg.natureName.ifEmpty { null },
                )
            }
        }
        // 配置不确定性两极变体（已移除，2026-09-10 · D7 方案 a）：范围枚举改由
        // Rust 内部依据快照 base_stats 全枚举（IV×性格 3750 组合），Android 侧
        // 不再构造变体、也不再调用 battleSetEnemyVariants。
        // 首发契约（2026-09-03）：pets 保持传入槽序，不再置顶重排——首发由
        // buildSnapshotJson 的 side.current_idx 指定（对齐参考端「顺序恒定」语义）。
        return CompleteSidePet(
            pet = form,
            skills = matchedSkills,
            hpPercent = pet.hpPercent,
            finalStats = finalStats,
            bloodlineType = config?.bloodlineType,
            bloodlineElement = config?.bloodlineElement,
            skillFaceAssumed = faceAssumed,
        )
    }

    /** 补全后的精灵数据（含 PetForm + Skill 列表 + 槽位配置）。 */
    data class CompleteSidePet(
        /** 精灵形态（占位槽为 null：无确定精灵，仅保位不参战）。 */
        val pet: PetForm?,
        val skills: List<Skill>,
        val hpPercent: Double? = null,
        /** 匹配配置计算出的最终六维（非空时覆盖 PetForm 种族值）。 */
        val finalStats: FfiPetStats? = null,
        val bloodlineType: String? = null,
        val bloodlineElement: String? = null,
        /** 占位槽（面板随机/空槽）：仅保留槽位下标，引擎侧不参与任何战斗计算。 */
        val isPlaceholder: Boolean = false,
        /**
         * ADR-263：技能面是**推测面**（图鉴池前 4 兜底），不是真携带面。
         * 下发 `skill_face_source="assumed"` ⇒ 引擎军师硬闸停发（不推荐未携带技能）；
         * 协议/带入面整面写入（`battleSetCarriedSkills`）后自动升级为真值面。
         */
        val skillFaceAssumed: Boolean = false,
    )

    // ── SnapBattle JSON 构建 ──────────────────────────────────

    /**
     * 构建 SnapBattle JSON（对齐 DebugBattleViewModel.buildSnapshotJson 格式）。
     *
     * 结构：{ my: { pets: [...] }, enemy: { pets: [...] }, home_side_idx: N }
     * 每只精灵：name/types/trait_name/hp/energy/energy_cap/六维/skills/bloodline
     */
    private fun buildSnapshotJson(
        myPets: List<CompleteSidePet>,
        enemyPets: List<CompleteSidePet>,
        homeSideIdx: Int,
        myWentFirst: Boolean? = null,
        myCurrentIdx: Int = 0,
        enemyCurrentIdx: Int = 0,
        myResonanceMagic: String? = null,
    ): String {
        val my = JSONObject().put("pets", buildPetsJson(myPets)).put("current_idx", myCurrentIdx)
        // P0（2026-11-04）：共鸣魔法随快照下发（侧级字段，见 boundary-common snapshot 契约）。
        // 空/未知 = 不下发（引擎按「未携带」处理，不猜）。
        myResonanceMagic?.takeIf { it.isNotBlank() }?.let { my.put("resonance_magic", it) }
        val enemy = JSONObject().put("pets", buildPetsJson(enemyPets)).put("current_idx", enemyCurrentIdx)
        val snap = JSONObject()
            .put("my", my)
            .put("enemy", enemy)
            .put("home_side_idx", homeSideIdx)
        // 谁先手标记：供引擎/调试使用；当前引擎回合顺序由 speed 比较决定，
        // myWentFirst 作为元数据附带，后续引擎扩展 first_turn_priority 时可消费。
        if (myWentFirst != null) {
            snap.put("my_went_first", myWentFirst)
        }
        return snap.toString()
    }

    private fun buildPetsJson(pets: List<CompleteSidePet>): JSONArray {
        val arr = JSONArray()
        for (sp in pets) {
            arr.put(buildPetJson(sp))
        }
        return arr
    }

    /**
     * 单只精灵 → SnapPet 契约 JSON（[buildPetsJson] 与对局补槽 [upsertSidePet] 共用，
     * L2-011 单一真相源；两条路径字段完全一致，避免补槽入参与开局入参分叉）。
     */
    private fun buildPetJson(sp: CompleteSidePet): JSONObject {
        val pet = sp.pet
        // 占位槽（面板随机/空槽）：无确定精灵，仅下发占位标记保位——`SnapPet.name` 必填，
        // 以占位名（「随机」）满足契约，其余字段由 Rust `#[serde(default)]` 兜底；
        // 引擎侧 `is_placeholder=true` 仅保槽序、不参战。对局中识别到真实精灵后经
        // [upsertSidePet]（FFI battle_upsert_side_pet）原位替换即恢复正常参战。
        if (pet == null) {
            return JSONObject()
                .put("name", PLACEHOLDER_PET_NAME)
                .put("is_placeholder", true)
        }
        // 敌方命中配置时用 calculatePetStats 算出的最终六维，否则 PetForm 种族值
        val hp = sp.finalStats?.hp ?: pet.hp
        val attack = sp.finalStats?.attack ?: pet.attack
        val magicAttack = sp.finalStats?.magicAttack ?: pet.magicAttack
        val defense = sp.finalStats?.defense ?: pet.defense
        val magicDefense = sp.finalStats?.magicDefense ?: pet.magicDefense
        val speed = sp.finalStats?.speed ?: pet.speed
        val obj = JSONObject()
            .put("name", pet.petName)
            .put("types", JSONArray(listOfNotNull(pet.primaryType, pet.secondaryType)))
            .put("trait_name", pet.traitName ?: JSONObject.NULL)
            .put("hp", hp)
            .put("attack", attack)
            .put("magic_attack", magicAttack)
            .put("defense", defense)
            .put("magic_defense", magicDefense)
            .put("speed", speed)
            .put("skills", buildSkillsJson(sp.skills))
        // ADR-263：技能面可信度（缺省 = carried；图鉴池兜底必须显式 assumed）。
        if (sp.skillFaceAssumed) {
            obj.put("skill_face_source", "assumed")
        }
        // 六项种族值注入（2026-09-10 · 浮窗伤害范围 D7 方案 a）：PetForm 的六维即
        // 种族值（未乘个体值/性格）。Rust `preview_skill_damages_v2` 在受击方=敌方
        // （side_idx=0）时据此重算 IV×性格 3750 组合，产出伤害范围 min/max；未注入
        // （字段缺失）则引擎回退单值。我方侧即使注入也不参与枚举（非受击方）。
        obj.put(
            "base_stats",
            JSONObject()
                .put("hp", pet.hp)
                .put("attack", pet.attack)
                .put("magic_attack", pet.magicAttack)
                .put("defense", pet.defense)
                .put("magic_defense", pet.magicDefense)
                .put("speed", pet.speed),
        )
        // 血脉注入（敌方匹配配置；2026-08-26 补缺口，引擎血脉技能门控依赖）
        if (sp.bloodlineType != null) {
            obj.put("bloodline_type", sp.bloodlineType)
        }
        if (sp.bloodlineElement != null) {
            obj.put("bloodline_element", sp.bloodlineElement)
        }
        return obj
    }

    /**
     * 技能 → 引擎快照 JSON（与 DebugBattleViewModel.buildSkillsJson 同名同义，L1-012）。
     *
     * 技能判定字段（2026-09-21 补齐）：引擎机制（蓄力 / 连击 / 打断 / 迸发 / 应对）
     * 由这组字段驱动。此前仅上报 6 个基础字段，Rust `SnapSkill` 取默认值（全 false）
     * → 悬浮助手对局中蓄力技能被当普通技能当回合直接释放。字段名与 FFI/wasm
     * 快照契约（`core/boundary-common/src/snapshot.rs`）一致。
     */
    private fun buildSkillsJson(skills: List<Skill>): JSONArray {
        val arr = JSONArray()
        for (s in skills) {
            val obj = JSONObject()
                .put("name", s.name)
                .put("power", s.power)
                .put("type", s.type)
                .put("category", s.category)
                .put("priority", s.priority)
                // 能耗真值透传（2026-10-31）：**0 能耗技能保留 0**，且状态/防御技也有真实
                // 能耗（旧 `if (power>0) 1 else 0` 把状态技一律当免费，且 0 能耗攻击技抬成 1
                // ⇒ 「贮藏 = +50% + 每携带 1 个 0 能耗技能 +50%」双端少算/多算）。
                .put("energy_cost", s.cost.coerceAtLeast(0))
                .put("has_additional_effects", s.hasAdditionalEffects)
                .put("transmission", s.transmission)
                .put("has_burst", s.hasBurst)
                .put("counter_type", s.counterType)
                .put("is_combo", s.isCombo)
                .put("is_interrupt", s.isInterrupt)
                .put("is_charge_skill", s.isChargeSkill)
                .put("is_swift", s.isSwift)
                .put("is_common", false)
            s.maxHits?.let { obj.put("max_hits", it) }
            // 巧变范围（JSON 字符串 → 对象；空串/非法 JSON 跳过，引擎视为非巧变技能）
            SkillMechanicJson.parseQiaoBianScope(s.qiaoBianScope)?.let { obj.put("qiao_bian_scope", it) }
            // 技能自带冷却（面板回合数；0 = 无。2026-09-25 新增，现状仅「入梦」）
            obj.put("self_cooldown", s.selfCooldown)
            arr.put(obj)
        }
        return arr
    }

    // ── 预计伤害预览（A1 全链路 + v2 双侧视角/范围，2026-09-03）────

    /**
     * 获取指定视角方当前出战精灵的预计伤害预览（v2）。
     *
     * 调用 Rust `preview_skill_damages_v2(sideIdx)`（复用真实战斗引擎公式；
     * `side_idx=0` 由 Rust 依据快照 `base_stats` 内部全枚举敌方 IV×性格 3750 组合）
     * 返回 JSON 数组：
     * `[{ "index", "name", "power", "type", "category", "damage", "hp_percent",
     *    "hp_percent_min", "hp_percent_max", "is_choice_skill" }, ...]`；
     * `sideIdx=0` 我方技能打敌方（我方技能区，含范围 min/max），`1` 敌方技能打我方
     * （敌方技能区，受击方=我方真值已知，仅单值 min==max）。
     * 无活动会话返回 `[]`。在 IO 线程执行（L1-013：FFI 调用不阻塞主线程）。
     */
    private suspend fun fetchSkillDamagePreview(sideIdx: Int): String = withContext(Dispatchers.IO) {
        runCatching { previewSkillDamagesV2(sideIdx.toUByte()) }
            .onFailure { Log.w(TAG, "预计伤害预览获取失败: $it") }
            .getOrDefault("[]")
    }

    /**
     * 屏显伤害 → 最可能实际伤害百分比（值①，2026-09-10 · D7/§4.1）。
     *
     * Rust `resolve_displayed_damage(side_idx, skill_index, displayed_single)`：
     * 屏显为**单次**伤害（D8）→ 引擎派生该技能连击数 `hit_count` → 总伤害
     * = 屏显 × 连击数 → ÷ 受击方当前精灵 `max_hp` → 百分比（一位小数）。
     * L1-018：换算落 Rust，Kotlin 侧禁止自行乘算。
     *
     * @param sideIdx 0=我方 1=敌方（浮窗本批只消费我方 = 0）
     * @param skillIndex 该侧当前出战精灵的技能槽索引（引擎侧顺序）
     * @param displayedSingle 屏幕显示的单次伤害数值
     * @return 实际伤害百分比；无活动会话 / 越界 / 状态或防御类技能 → null
     *         （调用方按「无实测值」展示 `—`，不报错）。
     * 在 IO 线程执行（L1-013：FFI 调用不阻塞主线程）。
     */
    suspend fun resolveDisplayedDamage(
        sideIdx: Int,
        skillIndex: Int,
        displayedSingle: Int,
    ): Double? = withContext(Dispatchers.IO) {
        runCatching {
            val json = ffiResolveDisplayedDamage(
                sideIdx.toUByte(), skillIndex.toUInt(), displayedSingle,
            )
            JSONObject(json).optDouble("hp_percent", -1.0).takeIf { it >= 0 }
        }.onFailure { Log.w(TAG, "屏显伤害换算失败: $it") }.getOrNull()
    }

    /**
     * 将预计伤害预览注入 OverlayState 指定侧（v2：双侧 + 范围）。
     *
     * 预览 JSON 每项含 `index`（技能槽）/`damage`/`hp_percent`/`hp_percent_min`/
     * `hp_percent_max`/`is_choice_skill`，依据 `index` 注入该侧当前出战精灵的
     * 对应技能（我方 sideIdx=0 / 敌方 sideIdx=1）。防御/状态类技能 damage=0
     * 也会透传（hp_percent 为 null）；预览项与当前技能槽不匹配时跳过该槽。
     *
     * 2026-09-10（D7 方案 a）：`side_idx=0` 的范围由 Rust 内部全枚举产生，Android
     * 侧只做「解析 + 写入」，不再注入变体。当前出战精灵技能为空时不再静默跳过
     * （记诊断日志，供定位技能缺口；面板另行显示未就绪态）。
     */
    private fun applyDamagePreview(
        state: OverlayState,
        sideIdx: Int,
        damagePreviewJson: String,
    ): OverlayState {
        if (damagePreviewJson.isBlank()) return state
        val previewArr = runCatching { JSONArray(damagePreviewJson) }.getOrNull() ?: return state
        val isMy = sideIdx == 0
        val pets = if (isMy) state.my else state.enemy
        val currentIdx = if (isMy) state.myCurrentIdx else state.enemyCurrentIdx
        val current = pets.getOrNull(currentIdx) ?: return state
        if (current.skills.isEmpty()) {
            // §5.2（2026-09-11）：不再因技能为空整侧早退——继续走下方映射逻辑（空技能列表
            // 自然产出空映射，不会误写），仅保留诊断日志用于定位技能缺口。
            Log.w(
                TAG,
                "伤害预览：side=$sideIdx 当前出战精灵技能为空 " +
                    "（idx=$currentIdx name=${current.label}），预览项=${previewArr.length()} 条无槽位可落",
            )
        }

        // 技能槽索引 → 预览项 映射
        val previewMap = (0 until previewArr.length()).mapNotNull { i ->
            val item = previewArr.optJSONObject(i) ?: return@mapNotNull null
            item.optInt("index", -1).takeIf { it >= 0 }?.let { it to item }
        }.toMap()

        val newSkills = current.skills.mapIndexed { idx, skill ->
            val item = previewMap[idx] ?: return@mapIndexed skill
            skill.copy(
                damage = item.optInt("damage", 0),
                // D3（2026-09-10）：引擎 `hp_percent`（最可能单值）不再呈现在浮窗第一行——
                // 第一行「实测 xx%」的唯一来源是值①（屏显×连击÷max_hp，见 [resolveDisplayedDamage]
                // + [applyDisplayedDamage]）；此处只落范围 min/max（值②）。
                hpPercentMin = item.optDouble("hp_percent_min", -1.0).takeIf { it >= 0 },
                hpPercentMax = item.optDouble("hp_percent_max", -1.0).takeIf { it >= 0 },
                isChoiceSkill = item.optBoolean("is_choice_skill", skill.isChoiceSkill),
            )
        }

        // 愿力冲击（ADR-313 D1）：**按 index 对齐**同一预览数组（与他人共用 `runtime_skills_for_side`
        // 索引空间；禁止按技能名匹配——协议展示名带「（X系）」后缀且会被改名通道影响）。
        // 与普通技能不同：它没有屏显值①，故这里直接落引擎 `hp_percent` 作为「未应对」伤害，
        // 并另落 `counter_hp_percent` 作为「应对成功」伤害（+150% 威力，引擎单源算好，Kotlin 不乘算）。
        val newWish = current.wishStrike?.let { wish ->
            if (wish.index < 0) return@let wish
            val item = previewMap[wish.index] ?: return@let wish
            wish.copy(
                name = item.optString("name", wish.name),
                power = item.optInt("power", wish.power),
                type = item.optString("type", wish.type),
                category = item.optString("category", wish.category),
                hpPercent = item.optDouble("hp_percent", -1.0).takeIf { it >= 0 },
                hpPercentMin = item.optDouble("hp_percent_min", -1.0).takeIf { it >= 0 },
                hpPercentMax = item.optDouble("hp_percent_max", -1.0).takeIf { it >= 0 },
                counterHpPercent = item.optDouble("counter_hp_percent", -1.0).takeIf { it >= 0 },
                counterHpPercentMin = item.optDouble("counter_hp_percent_min", -1.0).takeIf { it >= 0 },
                counterHpPercentMax = item.optDouble("counter_hp_percent_max", -1.0).takeIf { it >= 0 },
            )
        }

        val newPets = pets.toMutableList().apply {
            this[currentIdx] = current.copy(skills = newSkills, wishStrike = newWish)
        }
        return if (isMy) state.copy(my = newPets) else state.copy(enemy = newPets)
    }

    /**
     * 状态重建统一入口：解析 → 双侧伤害预览 → 值①回灌 → 愿力冲击视图（ADR-313 D7 单点）。
     *
     * 四个重建点（开局 / 执行动作 / 自动同步 / 技能回写）必须走同一入口，否则会出现
     * 「某条刷新路径上愿力行消失/不更新」的时有时无。
     */
    private suspend fun withPreviews(state: OverlayState): OverlayState {
        val enemyPreviewJson = fetchSkillDamagePreview(1)
        val previewed = applyDisplayedDamage(
            applyDamagePreview(
                applyDamagePreview(state, 0, fetchSkillDamagePreview(0)),
                1, enemyPreviewJson,
            ),
        )
        // 受击威胁表（2026-11-08 A 面板对齐）：数据来自**引擎敌方技能预览 + 我方当前 HP**，
        // 换算（百分比 → 绝对值、KO 回合、排序、截断前 4）全部在 Rust 单点完成，
        // Kotlin 只解析（L1-016 / L1-018）。
        return applyWishStrikeViews(previewed).copy(
            threatRows = buildThreatRows(previewed, enemyPreviewJson),
        )
    }

    /** 调 Rust 威胁表并把结果解析成 UI 行；任何异常/空数据 ⇒ 空表（不显示假数据）。 */
    private suspend fun buildThreatRows(
        state: OverlayState,
        enemyPreviewJson: String,
    ): List<ThreatRowUi> = withContext(Dispatchers.IO) {
        runCatching {
            val arr = JSONArray(enemyPreviewJson)
            if (arr.length() == 0) return@runCatching emptyList<ThreatRowUi>()
            val items = JSONArray()
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                items.put(
                    JSONObject().apply {
                        put("name", o.optString("name", ""))
                        put("damage", o.optInt("damage", 0))
                        put("hpPercentMin", o.optDouble("hp_percent_min", 0.0))
                        put("hpPercentMax", o.optDouble("hp_percent_max", 0.0))
                    },
                )
            }
            val myHp = state.my.getOrNull(state.myCurrentIdx)?.hp?.takeIf { it > 0 }
            val out = JSONArray(threatKoRowsJson(items.toString(), myHp))
            (0 until out.length()).mapNotNull { i ->
                val o = out.optJSONObject(i) ?: return@mapNotNull null
                ThreatRowUi(
                    name = o.optString("name", ""),
                    damage = o.optInt("damage", 0),
                    min = o.optInt("min", 0),
                    max = o.optInt("max", 0),
                    hpPctMin = o.optDouble("hpPctMin", 0.0),
                    hpPctMax = o.optDouble("hpPctMax", 0.0),
                    koTurns = if (o.isNull("koTurns")) null else o.optInt("koTurns", 0),
                )
            }.filter { it.name.isNotBlank() }
        }.onFailure { Log.w(TAG, "威胁表获取失败: $it") }.getOrDefault(emptyList())
    }

    /** 敌方排除原因里**值得上屏**的两条（D4）；其余（无会话/无血脉/共鸣未知）不渲染。 */
    private val enemyWishExclusions = setOf(
        "resonance_is_evolution_power",
        "resonance_is_photosynthesis_heal",
    )

    /**
     * 愿力冲击视图注入（ADR-313 D1/D2/D4）。
     *
     * 实际实现效果：
     * - 我方（confirmed=true）：引擎/协议确证「愿力强化 + 系别血脉」时出第 5 行，
     *   伤害与可用态由 Rust 单点算（引擎 `team_spec` 血脉 + 共鸣次数/冷却）；
     * - 敌方（confirmed=false）：出「威胁投影」行（系别 = 打我当前场上伤害最高者，
     *   并列按 `tieSeed` 稳定随机），**不读敌方血脉**（D5 红线）；
     * - 视图层**不写回引擎**（不改变 AI 搜索/军师建议的能力边界）。
     *
     * 失败语义：视图获取失败/无会话 ⇒ 保留 P0 已解析的引擎侧行（不静默清空）。
     */
    private suspend fun applyWishStrikeViews(state: OverlayState): OverlayState {
        val turn = state.turn
        fun payload(side: Int): String = JSONObject().apply {
            if (side == 0) {
                myResonanceMagic?.takeIf { it.isNotBlank() }?.let { put("resonance", it) }
                myActiveBloodElement?.takeIf { it.isNotBlank() }?.let { put("bloodElement", it) }
            } else {
                // 同一决策点内稳定（不随每次重算抖动）；换回合/换受击方自然重算。
                put("tieSeed", turn.toLong() * 2L + 1L)
            }
        }.toString()

        val views = withContext(Dispatchers.IO) {
            (0..1).map { side ->
                runCatching { wishStrikeViewJson(side.toUByte(), side == 0, payload(side)) }
                    .onFailure { Log.w(TAG, "愿力冲击视图失败 side=$side: $it") }
                    .getOrNull()
            }
        }

        fun parse(side: Int, json: String?): OverlayWishStrike? {
            if (json.isNullOrBlank()) return null
            val o = runCatching { JSONObject(json) }.getOrNull() ?: return null
            val available = o.optBoolean("available", false)
            val reason = o.optString("excluded_reason", "").takeIf { it.isNotBlank() }
            if (!available) {
                // 只有「敌方被证据排除」值得上屏（灰显 + 原因）；其余视为无该行。
                return if (side == 1 && reason != null && reason in enemyWishExclusions) {
                    OverlayWishStrike(
                        available = false,
                        excludedReason = reason,
                        carried = o.optString("carried", "excluded"),
                        elementSource = o.optString("element_source", "none"),
                        index = o.optInt("index", -1),
                    )
                } else {
                    null
                }
            }
            return OverlayWishStrike(
                index = o.optInt("index", -1),
                name = o.optString("name", "愿力冲击"),
                power = o.optInt("power", 0),
                type = o.optString("type", ""),
                category = o.optString("category", ""),
                energyCost = o.optInt("energy_cost", 0),
                available = true,
                carried = o.optString("carried", ""),
                usable = if (o.isNull("usable")) null else o.optBoolean("usable", false),
                elementSource = o.optString("element_source", ""),
                hpPercent = o.optDouble("hp_percent", -1.0).takeIf { it >= 0 },
                hpPercentMin = o.optDouble("hp_percent_min", -1.0).takeIf { it >= 0 },
                hpPercentMax = o.optDouble("hp_percent_max", -1.0).takeIf { it >= 0 },
                counterHpPercent = o.optDouble("counter_hp_percent", -1.0).takeIf { it >= 0 },
                counterHpPercentMin = o.optDouble("counter_hp_percent_min", -1.0).takeIf { it >= 0 },
                counterHpPercentMax = o.optDouble("counter_hp_percent_max", -1.0).takeIf { it >= 0 },
            )
        }

        fun applySide(pets: List<OverlayPet>, currentIdx: Int, wish: OverlayWishStrike?): List<OverlayPet> {
            if (pets.isEmpty()) return pets
            val idx = currentIdx.coerceIn(0, pets.size - 1)
            return pets.toMutableList().apply { this[idx] = this[idx].copy(wishStrike = wish) }
        }

        val myWish = parse(0, views.getOrNull(0))
        val enemyWish = parse(1, views.getOrNull(1))
        return state.copy(
            my = if (myWish != null) applySide(state.my, state.myCurrentIdx, myWish) else state.my,
            enemy = if (enemyWish != null) applySide(state.enemy, state.enemyCurrentIdx, enemyWish) else state.enemy,
        )
    }

    /**
     * 把值①实测百分比缓存回灌到两侧技能槽的 [OverlaySkill.hpPercent]。
     *
     * 在每次引擎状态重建（[executeAction] / [syncBattleFromAuto] / [refreshStateFromJson]）
     * 后调用，保证 MainActivity 写入的实测值不因 JSON 重建而丢失（缓存见 [displayedDamagePercents]）。
     */
    private fun applyDisplayedDamage(state: OverlayState): OverlayState {
        if (displayedDamagePercents.isEmpty()) return state

        fun mapSide(pets: List<OverlayPet>, sideIdx: Int): List<OverlayPet> = pets.mapIndexed { petIdx, pet ->
            val skills = pet.skills.mapIndexed { slotIdx, skill ->
                displayedDamagePercents["$sideIdx:$petIdx:$slotIdx"]
                    ?.let { skill.copy(hpPercent = it) } ?: skill
            }
            pet.copy(skills = skills)
        }

        return state.copy(my = mapSide(state.my, 0), enemy = mapSide(state.enemy, 1))
    }

    /**
     * 写入技能槽「实测伤害百分比」（值①）并立即回灌当前浮窗状态。
     *
     * 实际实现效果：值① = 屏显单次伤害 × 引擎连击数 ÷ 受击方 max_hp（换算在 Rust，
     * 见 [resolveDisplayedDamage]）；本方法只做「缓存 + 回灌」，Kotlin 侧不参与乘算（L1-018）。
     * 缓存使实测值在后续每次引擎状态刷新后仍然生效（否则被 JSON 重建清空）。
     *
     * @param sideIdx 0=我方 / 1=敌方
     * @param petIdx 该侧队伍槽索引（引擎侧顺序，非面板槽位）
     * @param slotIdx 该精灵技能槽索引（引擎侧顺序）
     * @param percent 实测伤害百分比（[resolveDisplayedDamage] 结果）
     */
    fun setDisplayedDamagePercent(sideIdx: Int, petIdx: Int, slotIdx: Int, percent: Double) {
        displayedDamagePercents["$sideIdx:$petIdx:$slotIdx"] = percent
        _overlayState.value = applyDisplayedDamage(_overlayState.value)
    }

    /**
     * 技能槽回写（2026-09-03 连锁修复）：把横幅/技能面板 OCR 确认的真实技能替换进
     * 引擎技能槽（spec.skills 与 carried_skills_override 双写，展示/演算同源）。
     *
     * 实际实现效果：成功后用 Rust 返回的最新状态 JSON 刷新浮窗状态（含双侧伤害
     * 预览），后续横幅动作即可按槽位索引推进——根治「敌方技能槽为猜测种子导致
     * 横幅动作匹配失败 → 引擎永不推进」。失败返回 false（越界/引擎未活跃）。
     *
     * @param sideIdx 0=我方 1=敌方；petIdx/slotIdx 为引擎侧队伍/技能槽索引
     */
    suspend fun replaceRuntimeSkill(sideIdx: Int, petIdx: Int, slotIdx: Int, skill: Skill): Boolean {
        if (!isActive) return false
        return try {
            val skillJson = snapSkillJson(skill).toString()
            val newJson = withContext(Dispatchers.IO) {
                battleReplaceRuntimeSkill(
                    sideIdx.toUByte(), petIdx.toUInt(), slotIdx.toUInt(), skillJson,
                )
            } ?: return false
            refreshStateFromJson(newJson)
            Log.i(TAG, "技能槽回写成功: side=$sideIdx pet=$petIdx slot=$slotIdx skill=${skill.name}")
            true
        } catch (e: Exception) {
            Log.w(TAG, "技能槽回写失败: $e")
            false
        }
    }

    /**
     * **整面**写入携带技能面（ADR-253 附录 A · 2026-11-02；桌面 2026-11-01 `setCarriedSkills` 同源）。
     *
     * 与 [replaceRuntimeSkill] 的差异 = **面级重建**：覆盖槽 0..n 并截断多余槽，不再残留
     * 引擎原有的图鉴学习面 / 进化追加尾巴——逐槽写清不掉尾巴（`CORR-BATTLE-038` 遗留②），
     * 军师会把没带的技当合法动作推荐。
     *
     * 实际实现效果：成功用 Rust 返回的最新状态 JSON 刷新浮窗；失败（引擎未活跃 / 空数组 /
     * 超 7 条 / 越界 / 会话缺失）返回 false，调用方回退逐槽写（降级不中断）。
     */
    suspend fun setCarriedSkills(sideIdx: Int, petIdx: Int, skills: List<Skill>): Boolean {
        if (!isActive || skills.isEmpty() || skills.size > 7) return false
        return try {
            val arr = JSONArray()
            skills.forEach { arr.put(snapSkillJson(it)) }
            val newJson = withContext(Dispatchers.IO) {
                battleSetCarriedSkills(sideIdx.toUByte(), petIdx.toUInt(), arr.toString())
            } ?: return false
            refreshStateFromJson(newJson)
            Log.i(TAG, "技能面整面写入成功: side=$sideIdx pet=$petIdx ${skills.size} 技（多余槽已截断）")
            true
        } catch (e: Exception) {
            Log.w(TAG, "技能面整面写入失败: $e")
            false
        }
    }

    /** `Skill` → `SnapSkill` 契约 JSON（逐槽写与整面写**共用**一份，L1-016 禁复制）。 */
    private fun snapSkillJson(skill: Skill): JSONObject = JSONObject()
        .put("name", skill.name)
        .put("power", skill.power)
        .put("type", skill.type)
        .put("category", skill.category)
        .put("priority", skill.priority)
        // 能耗真值透传（2026-10-31）：0 能耗保留 0；状态技同样按真实能耗（见 buildSkillsJson）。
        .put("energy_cost", skill.cost.coerceAtLeast(0))
        // 技能自带冷却（面板回合数；0 = 无。2026-09-25 新增，现状仅「入梦」）
        .put("self_cooldown", skill.selfCooldown)

    /**
     * 对局补槽（2026-09-10）：把它方识别/修正出的真实精灵原位写回引擎槽（占位保位协议）。
     *
     * 实际实现效果：面板开局按 6 槽下发、未定槽以占位（`is_placeholder`）保位（见
     * [buildPetJson]）；对局中识别到随机/空槽的真实精灵（或修正错槽）时，本方法先经
     * [completeSidePet] 补全（PetRepository 反查六维/技能 + [config] 个体值/性格/血脉），
     * 再经 [upsertSidePetSlot] 构造 SnapPet 契约 JSON → FFI `battle_upsert_side_pet`
     * **原位替换**（不追加、不改数组长度、沿用槽位 instance_id），成功后刷新浮窗状态——
     * 该槽自此恢复正常参战（纳入换人候选与 AI 决策）。失败返回 false（formId 空白/反查失败
     * / 引擎未活跃 / 下标越界），不改变引擎状态。
     *
     * @param sideIdx 0=我方 1=敌方
     * @param petIdx 该侧面板槽位序号（占位保位后与引擎数组下标严格对应）
     * @param pet 识别结果（含 formId / 技能名 / hpPercent）
     * @param config 该槽配装（个体值/性格/血脉/技能名；null = 无配置，按识别值兜底）
     */
    suspend fun upsertSidePet(
        sideIdx: Int,
        petIdx: Int,
        pet: RecognizedPet,
        config: EnemyPetConfig? = null,
    ): Boolean {
        val completed = completeSidePet(pet, config)
        if (completed.isPlaceholder) {
            Log.w(
                TAG,
                "对局补槽跳过：formId 空白或 PetForm 反查失败（name=${pet.name} formId=${pet.formId}）",
            )
            return false
        }
        return upsertSidePetSlot(sideIdx, petIdx, completed)
    }

    /**
     * 对局补槽（契约 JSON 写入核心）：[buildPetJson] → FFI `battle_upsert_side_pet`
     * → 刷新浮窗状态。占位保位后 [petIdx] 与引擎数组下标严格对应，越界由 FFI 返回 null。
     */
    private suspend fun upsertSidePetSlot(
        sideIdx: Int,
        petIdx: Int,
        pet: CompleteSidePet,
    ): Boolean {
        if (!isActive) return false
        return try {
            val petJson = buildPetJson(pet).toString()
            val newJson = withContext(Dispatchers.IO) {
                battleUpsertSidePet(sideIdx.toUByte(), petIdx.toUInt(), petJson)
            } ?: return false
            // formId 回填源同步（引擎 state 不带 form_uid）：补槽后该槽 formId 随真实精灵更新，
            // 供 reconcileSkillSlot 技能库反查消费（见 [engineSideFormIds]）。
            engineSideFormIds = engineSideFormIds.mapIndexed { sIdx, ids ->
                if (sIdx != sideIdx) ids
                else ids.mapIndexed { pIdx, id ->
                    if (pIdx != petIdx) id else pet.pet?.id ?: ""
                }
            }
            refreshStateFromJson(newJson)
            Log.i(
                TAG,
                "对局补槽成功: side=$sideIdx pet=$petIdx name=${pet.pet?.petName ?: "占位"}",
            )
            true
        } catch (e: Exception) {
            Log.w(TAG, "对局补槽失败: side=$sideIdx pet=$petIdx $e")
            false
        }
    }

    /**
     * 用引擎返回的完整状态 JSON 刷新浮窗状态（技能回写后调用）。
     *
     * 解析 + 双侧伤害预览重注入 + 更新 [_overlayState]；场景沿用当前值
     * （回写发生在战斗中，场景语义不变）。
     */
    private suspend fun refreshStateFromJson(json: String) {
        // ADR-423 D1：先刷新伤害查找表（parseSidePets 构建 OverlaySkill 时要用）。
        withContext(Dispatchers.IO) {
            refreshObservedDamage()
            refreshCapability()
        }
        val state = withPreviews(parseEngineState(json, _overlayState.value.scene))
        currentStateJson = json
        _overlayState.value = state
    }

    /**
     * 协议真值合成后的状态刷新（ADR-429 批 1）。
     *
     * 实际实现效果：从 Rust 读当前会话完整状态 JSON（`battle_state_json` 只读导出，
     * 与 battleStart/battleStepBoth 返回同构），重建浮窗状态（含双侧伤害预览重注入），
     * 并按回合新鲜度重启军师——替代旧的「step 回放返回值」刷新通道。
     * 引擎未活跃 / 无会话 ⇒ 静默返回（truth collector 每拍先查 isActive）。
     *
     * 调用时机：回合收束点（协议 `roundNo` 前进）之后，由
     * `BattleSessionState.protocolTruthCollector` 触发；HP 拍间抖动不触发（防逐拍重解析）。
     */
    suspend fun refreshFromProtocolTruth() {
        if (!isActive) return
        val json = withContext(Dispatchers.IO) {
            runCatching { battleStateJson() }.getOrNull()
        } ?: return
        refreshStateFromJson(json)
        // 军师新鲜度：turn 前进后旧推荐过期（ensureAdvisorFresh 内部判
        // `_aiRecommendation.turn >= st.turn`），此处顺带补触发。
        ensureAdvisorFresh()
    }

    /**
     * 军师补触发（2026-09-03 连锁修复）：技能面板帧调用——推荐为空或落后于当前
     * 引擎回合时重启搜索，保证「技能识别阶段」军师 tab 始终有本回合建议
     * （此前军师只在引擎推进成功后重启，推进卡住 → 军师永无新版）。
     *
     * 实际实现效果：同回合已有在途搜索或已有最新推荐时不重复启动（防逐帧重启
     * 打爆 CPU，F10 单一职责的轻量守卫）。
     */
    fun ensureAdvisorFresh() {
        if (!isActive) return
        val st = _overlayState.value
        if (st.finished) return
        if (advisorJob?.isActive == true) return
        val current = _aiRecommendation.value
        if (current != null && current.turn >= st.turn) return
        currentStateJson?.let { launchAdvisor(it) }
    }

    // ── 引擎状态解析 → OverlayState ──────────────────────────

    /**
     * 解析引擎返回的 JSON 快照为扩展版 OverlayState。
     *
     * 从 sides[0]（我方）和 sides[1]（敌方）逐精灵解析，
     * 填充 OverlayPet 的扩展字段（HP 绝对值、能量、技能、状态效果等）。
     */
    private fun parseEngineState(json: String, scene: String): OverlayState {
        val obj = JSONObject(json)
        val sides = obj.optJSONArray("sides") ?: return _overlayState.value
        val weather = obj.optString("weather", "")
        val weatherTurns = obj.optInt("weather_turns", 0)
        val turn = obj.optInt("turn", 0)
        val finished = obj.optBoolean("finished", false)
        val winner = obj.opt("winner")?.toString()?.toIntOrNull()
        val log = obj.optJSONArray("log")?.let { arr ->
            (0 until arr.length()).map { arr.getString(it) }
        } ?: emptyList()

        val mySide = sides.optJSONObject(0)
        val enemySide = sides.optJSONObject(1)

        return OverlayState(
            scene = scene,
            phase = if (finished) "RESULT" else "BATTLE",
            tier = "",
            confidence = 1.0,
            myPlayerName = _overlayState.value.myPlayerName,
            enemyPlayerName = _overlayState.value.enemyPlayerName,
            my = parseSidePets(mySide, 0),
            enemy = parseSidePets(enemySide, 1),
            events = log.takeLast(8),
            // ── 引擎扩展字段 ──
            turn = turn,
            finished = finished,
            winner = winner,
            weather = weather,
            weatherTurns = weatherTurns,
            myLives = mySide?.optInt("lives", 6) ?: 6,
            enemyLives = enemySide?.optInt("lives", 6) ?: 6,
            myCurrentIdx = mySide?.optInt("current_idx", 0) ?: 0,
            enemyCurrentIdx = enemySide?.optInt("current_idx", 0) ?: 0,
            pendingSwitch = parsePendingSwitch(obj, 0),
        )
    }

    private fun parseSidePets(sideObj: JSONObject?, sideIdx: Int): List<OverlayPet> {
        if (sideObj == null) return emptyList()
        val petsArr = sideObj.optJSONArray("pets") ?: return emptyList()
        return (0 until petsArr.length()).map { i ->
            val p = petsArr.getJSONObject(i)
            val hp = p.optInt("hp", 0)
            val maxHp = p.optInt("max_hp", 1)
            val skillsArr = p.optJSONArray("skills")
            val skills = if (skillsArr != null) {
                (0 until skillsArr.length()).map { j ->
                    val s = skillsArr.getJSONObject(j)
                    OverlaySkill(
                        name = s.optString("name", ""),
                        power = s.optInt("power", 0),
                        type = s.optString("type", ""),
                        category = s.optString("category", ""),
                        energyCost = s.optInt("energy_cost", 0),
                        // 明暗分支选择技能（对齐 Rust 引擎技能效果注册表，供 UI 特殊标注）
                        isChoiceSkill = s.optBoolean("is_choice_skill", false),
                        // 通用技能（聚能）标记：愿力冲击行插在它之前（ADR-313 D1）
                        isCommon = s.optBoolean("is_common", false),
                        // ★ ADR-423 D1：协议实际伤害（伤害账按技能名查最新一行）
                        observedDamage = observedDamageLookup[s.optString("name", "")],
                    )
                }
            } else emptyList()

            val statusArr = p.optJSONArray("status_effects")
            val statusEffects = if (statusArr != null) {
                (0 until statusArr.length()).map { j ->
                    val s = statusArr.getJSONObject(j)
                    OverlayStatusEffect(
                        type = s.optString("status_type", ""),
                        stacks = s.optInt("stacks", 1),
                    )
                }
            } else emptyList()

            OverlayPet(
                name = p.optString("name", ""),
                displayName = null,
                // 引擎 state 不携带 form_uid：按开局快照记录的槽位序回填（空串=随机/未知形态），
                // 供 reconcileSkillSlot 技能库反查消费（2026-09-08 打通 D1 死路径）
                formId = engineSideFormIds.getOrNull(sideIdx)?.getOrNull(i) ?: "",
                hpPercent = if (maxHp > 0) hp.toDouble() / maxHp * 100 else null,
                hp = hp,
                maxHp = maxHp,
                // 能量/上限 0 哨兵：引擎 state 未给出时不为未知值造假（引擎按特性初始化并随快照输出）
                energy = p.optInt("energy", 0),
                energyCap = p.optInt("energy_cap", 0),
                fainted = p.optBoolean("fainted", false),
                // 等级（速度线/对局信息；0 = 未识别）。
                // ADR-340 D3：优先**战斗内当前等级**（协议 f91 / 引擎三通道，Rust `battleLevel`），
                // 旧 wasm/ffi 产物无该键 ⇒ 回退静态 `level`（配置等级）。降级精灵（冥古龙）
                // 显示当前等级，用户即可理解伤害变化，无需额外解释。
                level = p.optInt("battleLevel", p.optInt("level", 0)),
                // 速度（六维·速；供双方 12 只精灵速度线对比，Rust stats.speed）
                speed = p.optJSONObject("stats")?.optInt("speed", 0) ?: 0,
                types = p.optJSONArray("types")?.let { arr ->
                    (0 until arr.length()).map { arr.getString(it) }
                } ?: emptyList(),
                traitName = p.optString("trait_name", ""),
                // 性格（ADR-206 B4）：引擎 nature_name 直达；空串 = 未带入/未知。
                natureName = p.optString("nature_name", ""),
                skills = skills,
                statusEffects = statusEffects,
                statBuffs = p.optJSONArray("stat_buffs")?.let { arr ->
                    (0 until arr.length()).map { j ->
                        val b = arr.getJSONObject(j)
                        OverlayStatBuff(
                            label = b.optString("label", ""),
                            stacks = b.optInt("stacks", 0),
                        )
                    }
                } ?: emptyList(),
                // 占位槽标记（首发面板随机/空槽）：UI 据此显示「随机」而非占位名，
                // 并在对局中识别到真实精灵经 FFI 原位补槽后自动置 false。
                isPlaceholder = p.optBoolean("is_placeholder", false),
                // 愿力冲击（ADR-313）：引擎决策期授予面可选键；null = 本回合无（不渲染）。
                // 伤害不在此处解析——由 [applyDamagePreview] 按 `index` 从预览数组对齐。
                wishStrike = p.optJSONObject("wish_strike")?.let { w ->
                    OverlayWishStrike(
                        index = w.optInt("index", -1),
                        name = w.optString("name", "愿力冲击"),
                        power = w.optInt("power", 0),
                        type = w.optString("type", ""),
                        category = w.optString("category", ""),
                        energyCost = w.optInt("energy_cost", 0),
                        usable = w.optBoolean("usable", false),
                        // P0：我方 = 血脉确证（协议 f47 或配置）；敌方 P2 接投影后为 projection
                        elementSource = "config_blood",
                    )
                },
            )
        }
    }

    private fun parsePendingSwitch(json: JSONObject, sideIdx: Int): PendingSwitchInfo? {
        val pending = json.optJSONObject("pending_switch") ?: return null
        if (pending.optInt("side_idx", -1) != sideIdx) return null
        val aliveArr = pending.optJSONArray("alive_indices") ?: return null
        val alive = (0 until aliveArr.length()).map { aliveArr.getInt(it) }
        // 2026-11-10（报错 61）：空候选 = 引擎「阵容未揭示」挂起（source=lineup_unrevealed），
        // 语义不是「请你选替补」。返回 null 让面板退回协议阵亡单一来源，不要弹空候选面板。
        if (alive.isEmpty()) return null
        return PendingSwitchInfo(
            aliveIndices = alive,
            isFaint = pending.optBoolean("is_faint", false),
        )
    }

    // ── 引擎暂停信息（D1 自动驱动判断是否需要恢复指令）────────────────

    /** 引擎暂停信息：双方强制换人（阵亡待恢复）时给出可选替补索引。 */
    data class PendingInfo(
        /** 我方强制换人可选索引集合（null = 我方无强制换人暂停）。 */
        val mySwitchAlive: List<Int>? = null,
        /** 敌方强制换人可选索引集合（null = 敌方无强制换人暂停）。 */
        val enemySwitchAlive: List<Int>? = null,
    ) {
        /** 任一侧处于强制换人暂停。 */
        val hasPendingSwitch: Boolean
            get() = mySwitchAlive != null || enemySwitchAlive != null
    }

    /**
     * 当前引擎暂停信息（供自动驱动判断是否处于「阵亡换人暂停」阶段）。
     *
     * 读取 currentStateJson 的 pending_switch.side_idx + alive_indices 区分两侧；
     * 无活动会话 / 无暂停 / 解析失败时返回默认 PendingInfo()。
     * 注：进化方向 / 夺目技能重选等稀有暂停语义暂不在自动驱动中自动恢复（[TODO-评估]）。
     */
    val pendingInfo: PendingInfo
        get() {
            val json = currentStateJson ?: return PendingInfo()
            return try {
                val obj = JSONObject(json)
                val ps = obj.optJSONObject("pending_switch")
                fun aliveFor(sideIdx: Int): List<Int>? {
                    val side = ps?.takeIf { it.optInt("side_idx", -1) == sideIdx } ?: return null
                    val arr = side.optJSONArray("alive_indices") ?: return null
                    val list = (0 until arr.length()).map { arr.getInt(it) }
                    // 2026-11-10（报错 61）：空候选 + source=lineup_unrevealed = 引擎
                    // 「对手阵容未揭示」挂起，**不是换人请求**。旧实现会把它当成暂停，
                    // 自动驱动拿空候选去 inferRecoveryAction；这里返回 null 让驱动不做
                    // 换人恢复，引擎在协议揭示新精灵后自行续推（不判负、不结束对局）。
                    if (list.isEmpty()) {
                        if (side.optString("source", "") == "lineup_unrevealed"
                            && lastUnrevealedLineupSide != sideIdx
                        ) {
                            lastUnrevealedLineupSide = sideIdx
                            Log.i(TAG, "引擎暂停推演：${if (sideIdx == 0) "我方" else "敌方"}阵容未揭示（占位槽待协议揭示）")
                        }
                        return null
                    }
                    return list
                }
                PendingInfo(
                    mySwitchAlive = aliveFor(0),
                    enemySwitchAlive = aliveFor(1),
                )
            } catch (e: Exception) {
                Log.w(TAG, "解析引擎暂停信息失败: $e")
                PendingInfo()
            }
        }
    // ── 推断页（ADR-206 D2 · B3）：页模型装配 + 三场景查询 ──────────────────

    /**
     * 刷新敌方技能携带率（ADR-206 D7 第一级；失败/未达闸静默）。
     *
     * 只缓存**达样本闸**的结果：`sample_sufficient=false` 时缓存空表（防每回合重试打请求），
     * 装配层据此回落 BWIKI/学习面顺序（阈值以下不展示百分比，L1-019）。
     */
    private suspend fun refreshSkillUsageIfNeeded(petName: String) {
        if (petName.isBlank() || skillUsageCache.containsKey(petName) || skillUsageInflight) return
        skillUsageInflight = true
        try {
            val json = analyticsRepository.getPetSkillUsage(petName)
            // 仓库返回 Gson JsonObject（与 Retrofit 契约一致），这里按 Gson 读。
            val sufficient = runCatching { json.get("sample_sufficient")?.asBoolean ?: false }
                .getOrDefault(false)
            val rows = if (sufficient) {
                val arr = json.getAsJsonArray("entries")
                (arr ?: emptyList<com.google.gson.JsonElement>()).mapNotNull { el ->
                    val o = el.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
                    val name = runCatching { o.get("skill_name")?.asString }.getOrNull().orEmpty()
                    if (name.isBlank()) return@mapNotNull null
                    name to runCatching { o.get("share")?.asDouble ?: 0.0 }.getOrDefault(0.0)
                }.sortedByDescending { it.second }
            } else {
                emptyList()
            }
            skillUsageCache[petName] = rows
            Log.i(TAG, "技能携带率 ${if (sufficient) "已取" else "未达样本闸"}：$petName rows=${rows.size}")
        } catch (e: Exception) {
            Log.w(TAG, "技能携带率获取失败（回落学习面）：$petName ${e.message}")
        } finally {
            skillUsageInflight = false
        }
    }

    /**
     * 装配推断页模型（ADR-206 D7：字段名与桌面 `pageModel.ts` 逐字一致）。
     *
     * 数据来源全部是**已注入引擎的真值**：双方精灵 [OverlayState]、槽位配置
     * （[mySlotConfigs]/[enemySlotConfigs]）、技能目录（skills.json 种子库）、
     * 引擎威胁排序（E2 FFI）。UI 只渲染，不做任何推断计算（L1-003 / L1-018）。
     *
     * @param observedSkillNames 本局横幅/协议已观测的敌方技能名（置顶 + ✓）
     */
    suspend fun buildInferenceModel(
        state: OverlayState,
        observedSkillNames: Set<String> = emptySet(),
    ): InferencePageModel = withContext(Dispatchers.IO) {
        // 携带率按敌方当前出战精灵取（stale-while-refresh：本帧无数据就按学习面排，
        // 下一次签名变化（换人/回合推进）自然带上）。
        state.enemy.getOrNull(state.enemyCurrentIdx)?.name?.let { refreshSkillUsageIfNeeded(it) }
        val mySkills = buildMySkillCells(state)
        val enemySkills = buildEnemySkillCells(state, observedSkillNames)
        val weather = weatherKeyOf(state.weather)
        // 协议模式判据（与本函数内 buildSidePets 同源）：仅协议模式强制「只认协议出场」。
        val protocolMode = state.protocolMyLineup.isNotBlank() ||
            state.protocolEnemyLineup.isNotBlank()
        // ADR-383：双方名单只构建一次（替补预估也要按同一份 slot 索引取）。
        val myPets = buildSidePets(state, 0)
        val enemyPets = buildSidePets(state, 1)
        InferencePageModel(
            turn = if (state.protocolRoundKnown) state.protocolTurn else state.turn,
            weather = weather,
            firstMoveRule = if (weather == WeatherKey.DREAMLAND) {
                FirstMoveRule.REVERSED
            } else {
                FirstMoveRule.NORMAL
            },
            mySide = InferencePageModel.Side(myPets),
            enemySide = InferencePageModel.Side(enemyPets),
            // ADR-258 / P2.3c：**协议模式下**出场判定只认协议快照（null = 未判定），
            // 不拿 currentIdx 顶替；视觉链路（无协议名单）保持既有行为，避免误伤。
            myActiveUnconfirmed = protocolMode && state.protocolActiveMy == null,
            enemyActiveUnconfirmed = protocolMode && state.protocolActiveEnemy == null,
            mySkills = mySkills,
            enemySkills = enemySkills,
            randomInfo = InferencePageModel.RandomInfo(
                observed = enemySkills.any { it.marker == SkillMarker.RANDOM },
                // E6 未落地前不给属性闭集（空 = 纯随机不限属性，禁止编造 morph 表）。
                scopeTypes = emptyList(),
            ),
            // 受击威胁条（ADR-316 D3）：数据已在 OverlayState 由 Rust `threat_ko_rows`
            // 单点算好（换算/KO 回合/排序/截断全在 Rust），这里只做 DTO 映射。
            // 2026-11-14：旧实现契约已声明 threatRows 却从不填充 ⇒ Android B 页威胁条恒空
            // （相对 A 面板的功能回退，翻默认形态前必须补上）。
            threatRows = state.threatRows.map { row ->
                ThreatKoRow(
                    name = row.name,
                    damage = row.damage,
                    min = row.min,
                    max = row.max,
                    hpPctMin = row.hpPctMin,
                    hpPctMax = row.hpPctMax,
                    koTurns = row.koTurns,
                )
            },
            // ADR-383：替补入场预估（只算场下；`changed` 由引擎判定，UI 不猜）。
            benchEntryPreviews = BenchEntryPreviews(
                my = buildBenchEntryPreviews(myPets, side = 0),
                enemy = buildBenchEntryPreviews(enemyPets, side = 1),
            ),
        )
    }

    /**
     * ADR-383：替补入场预估（逐场下槽位调用 FFI，引擎内部克隆状态演算）。
     *
     * 与 Web `benchEntryPreviewsForBoards` 同口径：**只算场下**（上场宠走当前伤害），
     * `supported=false`（阵亡/占位/目标未知）直接跳过；`changed=false` 也保留在 DTO 里，
     * 由渲染层决定是否画卡（这里不替引擎判「有没有变化」）。
     */
    private fun buildBenchEntryPreviews(
        pets: List<InferencePet>,
        side: Int,
    ): Map<String, BenchEntryPreviewView> {
        val out = LinkedHashMap<String, BenchEntryPreviewView>()
        pets.forEach { pet ->
            if (pet.onField) return@forEach
            val raw = runCatching {
                benchEntryPreview(side.toUInt(), pet.slot.toUInt(), true)
            }.getOrNull() ?: return@forEach
            val view = runCatching { parseBenchEntryPreview(raw) }.getOrNull() ?: return@forEach
            if (view.supported) out[pet.slot.toString()] = view
        }
        return out
    }

    /** ADR-383：解析 `bench_entry_preview` JSON（字段 snake_case 与 Rust 契约一致）。 */
    private fun parseBenchEntryPreview(raw: String): BenchEntryPreviewView {
        val obj = JSONObject(raw)
        val rowsArr = obj.optJSONArray("rows")
        val rows = buildList {
            if (rowsArr != null) {
                for (i in 0 until rowsArr.length()) {
                    val r = rowsArr.optJSONObject(i) ?: continue
                    add(
                        BenchEntrySkillView(
                            index = r.optInt("index"),
                            name = r.optString("name"),
                            power = r.optInt("power"),
                            type = r.optString("type"),
                            category = r.optString("category"),
                            energyCost = r.optInt("energy_cost"),
                            damage = r.optInt("damage"),
                            hpPercent = r.optDouble("hp_percent", 0.0),
                            hitCount = r.optInt("hit_count"),
                        ),
                    )
                }
            }
        }
        return BenchEntryPreviewView(
            supported = obj.optBoolean("supported", false),
            reason = obj.optString("reason").takeIf { it.isNotBlank() && it != "null" },
            projectedLevel = obj.optInt("projected_level"),
            baseLevel = obj.optInt("base_level"),
            traitName = obj.optString("trait_name").takeIf { it.isNotBlank() && it != "null" },
            originalTraitName = obj.optString("original_trait_name")
                .takeIf { it.isNotBlank() && it != "null" },
            changed = obj.optBoolean("changed", false),
            assumedEvolution = obj.optBoolean("assumed_evolution", false),
            branchPending = obj.optBoolean("branch_pending", false),
            incomingMultiplier = obj.optDouble("incoming_multiplier", 1.0),
            rows = rows,
        )
    }

    /**
     * E1 三场景查询（直接命中 / 被候选防御技挡下 / 应对成功）。
     *
     * 技能数值取技能目录（与引擎同一种子库）；三场景演算与区间/减伤全部在 Rust
     * `boundary_common::preview`（禁止 Kotlin 侧乘算，L1-018 / L1-019）。
     *
     * @param attackerSide 0=我方技能打敌方 / 1=敌方技能打我方
     * @param state 当前快照（用于解析对侧候选防御技）
     */
    suspend fun previewSkillVariants(
        attackerSide: Int,
        skillName: String,
        state: OverlayState,
    ): SkillVariantsUi = withContext(Dispatchers.IO) {
        val skill = petRepository.findSkillByName(skillName)
        val power = skill?.power ?: 0
        val type = skill?.type ?: "normal"
        val category = skill?.category ?: "physical"
        val cost = skill?.cost ?: 0
        val defense = defenseCandidates(attackerSide, state)
        val defenseJson = JSONArray().apply {
            defense.forEach { (name, reduction) ->
                put(JSONObject().put("name", name).put("reduction", reduction))
            }
        }.toString()
        val raw = runCatching {
            ffiPreviewSkillVariants(
                attackerSide.coerceIn(0, 1).toUByte(),
                snapSkillJson(skillName, power, type, category, cost),
                defenseJson,
            )
        }.onFailure { Log.w(TAG, "三场景预览失败: $it") }.getOrNull()
        if (raw == null) {
            SkillVariantsUi(ok = false, reason = "ffi_failed")
        } else {
            SkillVariantsUi.parse(raw)
        }
    }

    /** 对侧「可能用于防御」的技能（已观测/已注入优先，最多 3 条；减伤取自技能目录）。 */
    private suspend fun defenseCandidates(
        attackerSide: Int,
        state: OverlayState,
    ): List<Pair<String, Double>> {
        val defenderPets = if (attackerSide == 0) state.enemy else state.my
        val defenderIdx = if (attackerSide == 0) state.enemyCurrentIdx else state.myCurrentIdx
        val pet = defenderPets.getOrNull(defenderIdx) ?: return emptyList()
        val names = LinkedHashSet<String>()
        names += pet.protocolSkills
        names += pet.skills.map { it.name }
        if (names.isEmpty() && pet.formId.isNotBlank()) {
            names += petRepository.skillsForForm(pet.formId).map { it.name }
        }
        val out = mutableListOf<Pair<String, Double>>()
        for (name in names) {
            val s = petRepository.findSkillByName(name) ?: continue
            if (s.category != "defense") continue
            out += name to s.defenseDamageReduction.coerceIn(0.0, 1.0)
            if (out.size >= 3) break
        }
        return out
    }

    private suspend fun buildSidePets(state: OverlayState, side: Int): List<InferencePet> {
        val pets = if (side == 0) state.my else state.enemy
        val currentIdx = if (side == 0) state.myCurrentIdx else state.enemyCurrentIdx
        // 协议确证出场槽（1-based）；null = 未判定 ⇒ 整侧 onField 一律 false（不猜）。
        val protocolActive = (if (side == 0) state.protocolActiveMy else state.protocolActiveEnemy)
            ?.minus(1)
        // 协议模式判据：名单已到（0x3bc/0x1316/0x132c 任一）。仅此模式强制「只认协议」。
        val protocolMode = state.protocolMyLineup.isNotBlank() ||
            state.protocolEnemyLineup.isNotBlank()
        val configs = if (side == 0) mySlotConfigs else enemySlotConfigs
        return pets.take(6).mapIndexed { idx, pet ->
            val cfg = configs[idx]
            val possible = if (side == 1) {
                state.enemyPossibleConfigs.firstOrNull { it.petIndex == idx }
            } else {
                null
            }
            // 2026-11-14：敌方配置优先用**本帧** `enemyPossibleConfigs`（由 latestEnemyConfigs
            // 每拍重建），开局 `enemySlotConfigs` 只作兜底。旧顺序反了 ⇒ B 页可能整局显示
            // 开局旧配置，而 A/C 已按最新增量匹配更新（同一局两档看到不同配置）。
            val natureText = when {
                possible != null && possible.natureName.isNotBlank() ->
                    "未知（可能 ${possible.natureName}）"

                cfg != null && cfg.natureName.isNotBlank() ->
                    if (side == 0) cfg.natureName else "${cfg.natureName}（推断）"

                else -> null
            }
            val ivText = when {
                possible != null && possible.ivBoostedStats.isNotEmpty() ->
                    "偏向 ${possible.ivBoostedStats.joinToString("/")}"

                cfg != null -> ivSummary(cfg.ivs)

                else -> null
            }
            InferencePet(
                slot = idx,
                name = pet.displayLabel,
                formUid = pet.formId.takeIf { it.isNotBlank() },
                types = pet.types,
                // 2026-11-04 P2.3c：优先协议确证；未判定时不再回落到 currentIdx（ADR-258）。
                onField = (protocolActive?.let { idx == it } ?: false) && !pet.fainted,
                fainted = pet.fainted,
                traitName = pet.traitName.takeIf { it.isNotBlank() },
                natureKnown = natureText != null && !natureText.startsWith("未知"),
                natureText = natureText,
                ivText = ivText,
                speedKnown = side == 0 && cfg != null,
                speed = pet.speed.takeIf { it > 0 },
                traitNameByForm = pet.traitName.takeIf { it.isNotBlank() },
                // 头像三维查表入参（2026-11-03）：形态名/形态类型缺省即回退 default 形态，
                // 再不济退立绘、最后灰爪——绝不因缺形态而不画头像。
                formName = pet.displayName?.takeIf { it.isNotBlank() },
                formType = pet.types.firstOrNull(),
                skillsKind = (if (side == 0) state.mySkillsKind else state.enemySkillsKind)[idx + 1],
            )
        }
    }

    /** 我方 7 格：4 携带（✓ 已确认）+ 3 额外（协议 7 技闭集，缺失回退学习面）。 */
    private suspend fun buildMySkillCells(state: OverlayState): List<SkillCell> {
        val pet = state.my.getOrNull(state.myCurrentIdx) ?: return emptyList()
        val carried = pet.skills
        // 诊断留痕（2026-11-03 实机「技能区不跟随场上精灵」：显示别家宠技能面 + 数字名）：
        // 每次装配打一行「出战宠 vs 引擎技能面 vs 协议池」，定位污染源（引擎面/协议池/学习面）。
        Log.i(
            TAG,
            "技能面装配[我方]: 出战=${pet.displayLabel} idx=${state.myCurrentIdx} " +
                "引擎面=${carried.map { it.name }} 协议池=${pet.protocolSkills}",
        )
        val cells = mutableListOf<SkillCell>()
        carried.forEach { s ->
            cells += skillCellOf(
                key = "my:${s.name}",
                name = s.name,
                power = s.power,
                type = s.type,
                category = s.category,
                energyCost = s.energyCost,
                marker = SkillMarker.CONFIRMED,
                evidence = SkillEvidence.OBSERVED,
                damage = damageOf(s),
                defense = defenseOf(s.name, s.category),
            )
        }
        val extraNames = LinkedHashSet<String>()
        extraNames += pet.protocolSkills.filter { name -> carried.none { it.name == name } }
        if (extraNames.size < 3 && pet.formId.isNotBlank()) {
            petRepository.skillsForForm(pet.formId)
                .map { it.name }
                .filter { name -> carried.none { it.name == name } }
                .forEach { extraNames += it }
        }
        extraNames.take(3).forEach { name ->
            val s = petRepository.findSkillByName(name)
            cells += skillCellOf(
                key = "my:$name",
                name = name,
                power = s?.power ?: 0,
                type = s?.type ?: "normal",
                category = s?.category ?: "physical",
                energyCost = s?.cost ?: 0,
                marker = SkillMarker.EXTRA,
                evidence = SkillEvidence.LEARNSET,
                damage = null,
                defense = s?.let { defenseOf(it.name, it.category) },
            )
        }
        return cells.take(7)
    }

    /**
     * 敌方 7 格：已观测（✓）+ 引擎威胁排序（!，最多 3）+ 常见回填（?）。
     *
     * 候选池 = 协议 7 技闭集 ∪ 引擎注入面 ∪ 学习面；威胁排序走 E2 FFI
     * （`rank_enemy_skill_candidates`），不在此处自行算分。
     */
    private suspend fun buildEnemySkillCells(
        state: OverlayState,
        observedNames: Set<String>,
    ): List<SkillCell> {
        val pet = state.enemy.getOrNull(state.enemyCurrentIdx) ?: return emptyList()
        val injected = pet.skills.associateBy { it.name }
        val observed = LinkedHashSet<String>()
        observed += state.enemyObservedSkills
        observed += observedNames
        observed += pet.protocolSkills
        observed += pet.skills.filter { it.isObserved }.map { it.name }

        val pool = LinkedHashSet<String>()
        observed.forEach { pool += it }
        pet.protocolSkills.forEach { pool += it }
        injected.keys.forEach { pool += it }
        if (pet.formId.isNotBlank()) {
            petRepository.skillsForForm(pet.formId).map { it.name }.forEach { pool += it }
        }

        // 威胁排序（E2）：只对未观测候选、按名称查目录拼 SnapSkill。
        val unobserved = pool.filter { it !in observed }
        val threatOrder = rankThreatNames(unobserved)

        // ADR-206 D7：① 本服真实携带率（达样本闸才有）→ ② BWIKI PVP 携带计数 → ③ 学习面。
        val usage = skillUsageCache[pet.name].orEmpty()
        // ② BWIKI：TrainingReferenceIndex 以 **game_skill_id** 为键（= skills.id），
        // 候选中转是名字 ⇒ 经技能目录反查 id 建 name→count。
        val wikiCounts: Map<String, Int> = if (usage.isEmpty() && pet.formId.isNotBlank()) {
            val byGid = runCatching {
                com.loyshowdown.core.data.service.TrainingReferenceIndex
                    .skillUsage(appContext, pet.formId, pet.name)
            }.getOrNull().orEmpty()
            if (byGid.isEmpty()) {
                emptyMap()
            } else {
                buildMap {
                    byGid.forEach { (gid, count) ->
                        // getSkillByGameId 是 suspend（FFI 查询）；此处已在 IO 上下文。
                        val sk = runCatching { petRepository.getSkillByGameId(gid) }.getOrNull()
                        if (sk != null && count > 0) put(sk.name, count)
                    }
                }
            }
        } else {
            emptyMap()
        }
        val usageRank: Map<String, Int> = when {
            usage.isNotEmpty() -> usage.mapIndexed { i, (n, _) -> n to i }.toMap()
            wikiCounts.isNotEmpty() -> wikiCounts.entries
                .sortedByDescending { it.value }
                .mapIndexed { i, e -> e.key to i }
                .toMap()
            else -> emptyMap()
        }
        val usageShare = usage.toMap()
        val ordered = mutableListOf<Pair<String, SkillMarker>>()
        observed.forEach { ordered += it to SkillMarker.CONFIRMED }
        threatOrder.take(3).forEach { ordered += it to SkillMarker.THREAT }
        pool.filter { name -> ordered.none { it.first == name } }
            // 有本服数据时按携带率升序排（高携带率高置信），无数据保持池序（学习面）。
            .sortedWith(compareBy { usageRank[it] ?: Int.MAX_VALUE })
            .forEach { ordered += it to SkillMarker.UNKNOWN }

        return ordered.take(7).map { (name, marker) ->
            val injectedSkill = injected[name]
            val catalog = petRepository.findSkillByName(name)
            val category = injectedSkill?.category ?: catalog?.category ?: "physical"
            val type = injectedSkill?.type ?: catalog?.type ?: "normal"
            val power = injectedSkill?.power ?: catalog?.power ?: 0
            val cost = injectedSkill?.energyCost ?: catalog?.cost ?: 0
            val isRandom = injectedSkill?.isChoiceSkill == true || name.contains("巧变")
            skillCellOf(
                key = "en:$name",
                name = name,
                power = power,
                type = type,
                category = category,
                energyCost = cost,
                marker = if (isRandom) SkillMarker.RANDOM else marker,
                evidence = when {
                    marker == SkillMarker.CONFIRMED -> SkillEvidence.OBSERVED
                    // 本服真实携带率 ⇒ server；威胁候选为引擎排序 ⇒ server；其余学习面。
                    usageShare.containsKey(name) -> SkillEvidence.SERVER
                    marker == SkillMarker.THREAT -> SkillEvidence.SERVER
                    else -> SkillEvidence.LEARNSET
                },
                damage = injectedSkill?.let { damageOf(it) },
                defense = defenseOf(name, category),
                shareText = usageShare[name]?.let { "本服 ${((it * 100).roundToInt())}%" }
                    ?: wikiCounts[name]?.let { "参考 $it" },
            )
        }
    }

    /** E2 威胁排序（FFI）；失败回退入参顺序（不静默编造分数）。 */
    private fun rankThreatNames(names: List<String>): List<String> {
        if (names.isEmpty()) return emptyList()
        val catalog = petRepository.allSkillsSnapshot().associateBy { it.name }
        val arr = JSONArray()
        names.forEach { name ->
            val s = catalog[name]
            arr.put(
                JSONObject()
                    .put("name", name)
                    .put("power", s?.power ?: 0)
                    .put("type", s?.type ?: "normal")
                    .put("category", s?.category ?: "physical")
                    .put("energy_cost", s?.cost ?: 0),
            )
        }
        val raw = runCatching { rankEnemySkillCandidates(1.toUByte(), arr.toString()) }
            .onFailure { Log.w(TAG, "威胁排序失败: $it") }
            .getOrNull()
        if (raw.isNullOrBlank()) return names
        val rows = runCatching { JSONArray(raw) }.getOrNull() ?: return names
        val ranked = mutableListOf<String>()
        for (i in 0 until rows.length()) {
            val o = rows.optJSONObject(i) ?: continue
            o.optString("name").takeIf { it.isNotBlank() }?.let { ranked += it }
        }
        // 引擎未覆盖的名称按原顺序补齐（枚举/目录缺失时仍可点选）。
        names.filter { it !in ranked }.forEach { ranked += it }
        return ranked
    }

    private fun skillCellOf(
        key: String,
        name: String,
        power: Int,
        type: String,
        category: String,
        energyCost: Int,
        marker: SkillMarker,
        evidence: SkillEvidence,
        damage: SkillCellDamage?,
        defense: SkillCellDefense?,
        observedDamage: SkillCellObservedDamage? = null,
        shareText: String? = null,
    ): SkillCell = SkillCell(
        key = key,
        name = name,
        iconKey = name,
        type = type,
        power = power,
        category = category,
        energyCost = energyCost,
        marker = marker,
        evidence = evidence,
        damage = damage,
        defense = defense,
        observedDamage = observedDamage,
        statusEffectText = if (category == "status") "变化" else null,
        shareText = shareText,
    )

    private fun damageOf(skill: OverlaySkill): SkillCellDamage? {
        if (skill.damage <= 0) return null
        val pct = skill.hpPercent?.roundToInt()
            ?: skill.hpPercentMin?.roundToInt()
            ?: 0
        return SkillCellDamage(
            typical = skill.damage,
            pct = pct,
            min = skill.hpPercentMin?.roundToInt() ?: pct,
            max = skill.hpPercentMax?.roundToInt() ?: pct,
        )
    }

    private suspend fun defenseOf(name: String, category: String): SkillCellDefense? {
        if (category != "defense") return null
        val s = petRepository.findSkillByName(name) ?: return null
        return SkillCellDefense(reduction = s.defenseDamageReduction.coerceIn(0.0, 1.0))
    }

    private fun ivSummary(ivs: IntArray): String {
        val labels = listOf("生命", "物攻", "魔攻", "物防", "魔防", "速度")
        val parts = ivs.take(6).mapIndexedNotNull { i, v ->
            if (v <= 0) null else "${labels.getOrElse(i) { "?" }}$v"
        }
        return parts.joinToString(" ")
    }

    private fun weatherKeyOf(weather: String): WeatherKey = when (weather.lowercase()) {
        "snow" -> WeatherKey.SNOW
        "sandstorm" -> WeatherKey.SANDSTORM
        "rain", "rainy" -> WeatherKey.RAIN
        "thunder" -> WeatherKey.THUNDER
        "dreamland" -> WeatherKey.DREAMLAND
        else -> WeatherKey.NONE
    }

    // ── 速度线页（ADR-206 D3 · B4）：E8 引擎区间 + 槽序配对 ─────────────────

    /**
     * 装配速度线页模型（`SpeedPageModel`）。
     *
     * 区间**全部来自引擎**（E8 `speed_line`：已知侧精确值 / 未知侧理论枚举 + 信念收窄）——
     * Kotlin 侧不再重算 `1.1×base + iv×0.55` 那套公式（旧 `SpeedLineAnalyzer` 的复制
     * 已由本函数取代，L1-018）。这里只做槽序配对、「先手不确定」判定与依据文案。
     */
    suspend fun buildSpeedPageModel(state: OverlayState): SpeedPageModel = withContext(Dispatchers.IO) {
        val mine = runCatching { speedLineJson(0.toUByte()) }.getOrNull()
        val theirs = runCatching { speedLineJson(1.toUByte()) }.getOrNull()
        val myRows = parseSpeedLine(mine)
        val enRows = parseSpeedLine(theirs)
        val count = maxOf(myRows.size, enRows.size)
        val rows = (0 until count).map { i ->
            val m = myRows.getOrNull(i)
            val e = enRows.getOrNull(i)
            val mySpeed = m?.speed
            val tMin = e?.theoryMin ?: 0
            val tMax = e?.theoryMax ?: 0
            val effMin = e?.beliefMin ?: tMin
            val effMax = e?.beliefMax ?: tMax
            val uncertain = mySpeed != null && tMax > 0 && mySpeed >= effMin && mySpeed <= effMax
            SpeedRow(
                myIdx = i,
                enemyIdx = i,
                myName = m?.name ?: state.my.getOrNull(i)?.displayLabel.orEmpty(),
                enemyName = e?.name ?: state.enemy.getOrNull(i)?.displayLabel.orEmpty(),
                uncertain = uncertain,
                mySpeed = mySpeed,
                enemyTheoryMin = tMin,
                enemyTheoryMax = tMax,
                enemyObsMin = e?.beliefMin,
                enemyObsMax = e?.beliefMax,
                obsBasis = when {
                    e?.beliefMin != null && e.beliefMax != null -> "已收窄 ${e.beliefMin}~${e.beliefMax}"
                    tMax > 0 -> "理论 $tMin~$tMax"
                    else -> null
                },
                // 2026-12-23 速度线小修批：槽级阵亡标记（引擎 fainted；与 Windows 同口径）。
                myFainted = state.my.getOrNull(i)?.fainted == true,
                enemyFainted = state.enemy.getOrNull(i)?.fainted == true,
            )
        }
        SpeedPageModel(
            rows = rows,
            dreamland = weatherKeyOf(state.weather) == WeatherKey.DREAMLAND,
            sortMode = "uncertain",
        )
    }

    /** 解析 `speed_line` JSON（引擎契约；字段缺失 = 该槽无数据）。 */
    private fun parseSpeedLine(json: String?): List<SpeedLinePoint> {
        if (json.isNullOrBlank()) return emptyList()
        val arr = runCatching { JSONArray(json) }.getOrNull() ?: return emptyList()
        val out = mutableListOf<SpeedLinePoint>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out += SpeedLinePoint(
                slot = o.optInt("slot", i),
                name = o.optString("name"),
                speed = o.optInt("speed", -1).takeIf { it > 0 },
                theoryMin = o.optInt("theory_min", -1).takeIf { it > 0 },
                theoryMax = o.optInt("theory_max", -1).takeIf { it > 0 },
                beliefMin = o.optInt("belief_min", -1).takeIf { it > 0 },
                beliefMax = o.optInt("belief_max", -1).takeIf { it > 0 },
            )
        }
        return out
    }

    /** 引擎速度线单槽（内部 DTO）。 */
    private data class SpeedLinePoint(
        val slot: Int,
        val name: String,
        val speed: Int?,
        val theoryMin: Int?,
        val theoryMax: Int?,
        val beliefMin: Int?,
        val beliefMax: Int?,
    )

    // ── 军师敌方列（E4 · ADR-206 D4）────────────────────────────────────

    /**
     * 敌方动作价值表（双列同视角：都是我方胜率）。
     *
     * 引擎侧用支付矩阵派生（`BattleAdvisor::analyze_enemy_actions`），建矩阵要跑
     * rollout ⇒ 必须在 IO 线程**且不持会话锁**（与 `advice` 同序，Rust 侧已保证）。
     * 返回 null = 无会话/已分胜负/矩阵不可构建 → UI 标「暂无价值估算」。
     *
     * 调用频率：每回合一次（随军师建议刷新），不做逐帧轮询——单次约百毫秒级。
     */
    suspend fun fetchEnemyActionValues(): EnemyActionValuesUi? = withContext(Dispatchers.IO) {
        runCatching { enemyActionValuesJson() }
            .onFailure { Log.w(TAG, "敌方动作价值获取失败: $it") }
            .getOrNull()
            ?.let { EnemyActionValuesUi.parse(it) }
    }

    /**
     * ADR-244 D2（B26）：**阵亡补位候选**（「换谁上」）。
     *
     * 与 wasm `switch_options` 同一实现（Rust 侧单源，L1-016）：候选 = 引擎
     * `pending_switch.alive_indices`，估值 = 价值网对「补位后局面」的 evaluate_state，
     * **不跑 MCTS**（规划层是 P1）。返回 null = 引擎侧无补位窗口（无会话 / 已分胜负 /
     * 无待决策），由宿主与协议阵亡做双源裁定。
     *
     * 调用时机：仅在检测到补位窗口时拉取（逐帧轮询会白跑价值网）。
     */
    suspend fun fetchSwitchOptions(): ForcedSwitchUi? = withContext(Dispatchers.IO) {
        runCatching { battleSwitchOptionsJson() }
            .onFailure { Log.w(TAG, "补位候选获取失败: $it") }
            .getOrNull()
            ?.let { raw ->
                runCatching {
                    val o = JSONObject(raw)
                    if (!o.optBoolean("available", false)) return@runCatching null
                    val rows = o.optJSONArray("candidates") ?: org.json.JSONArray()
                    val candidates = (0 until rows.length()).mapNotNull { i ->
                        val r = rows.optJSONObject(i) ?: return@mapNotNull null
                        SwitchCandidateUi(
                            pet = r.optString("pet", ""),
                            petIndex = r.optInt("petIndex", 0),
                            hpPct = r.optDouble("hpPct", 0.0),
                            speed = r.optInt("speed", 0),
                            // 缺键/JSON null ⇒ 保持 null（不排名，禁回落成 0.0 冒充 0%）。
                            winRate = if (r.isNull("winRate")) null else r.optDouble("winRate"),
                        )
                    }
                    ForcedSwitchUi(
                        active = true,
                        deadPet = o.optString("deadPet", ""),
                        source = "engine",
                        rankSource = o.optString("source", "unranked"),
                        note = o.optString("note", ""),
                        candidates = candidates,
                    )
                }.getOrNull()
            }
    }

    /**
     * 装配 AI 军师页模型（ADR-206 D4 · B5）。
     *
     * 三块输入：引擎五区块（[AdviceUi]）、E4 敌方价值表（本函数内联拉取，失败即 null
     * ⇒ 页右列标「暂无价值估算」）、协议账本（最近收束回合的敌方动作，拼证据锚点）。
     * 纯装配逻辑在 [AdvisorModelBuilder]（可 JVM 单测），本函数只做取数与降级。
     */
    suspend fun buildAdvisorPageModel(
        advice: com.loyshowdown.feature.battleui.AdviceUi,
        state: OverlayState,
    ): AdvisorPageModel = withContext(Dispatchers.IO) {
        // ★ ADR-423 D2：能力矩阵降级——`advisor_allowed == false` 时停发胜率/建议，
        // 只回结论句（判定单源在 Rust `capability::evaluate`，此处只消费）。
        if (!capabilityAdvisorAllowed) {
            val conclusion = capabilityConclusion
                ?: "当前模式不支持军师建议（协议回合流未到达）"
            return@withContext AdvisorPageModel(
                myActions = emptyList(),
                enemyActions = emptyList(),
                enemyEstimated = true,
                briefing = AdvisorPageModel.Briefing(conclusion = conclusion),
                mode = "command",
                conclusion = conclusion,
            )
        }
        // ADR-459 D5：引擎停发 ⇒ 不跑 E4（省算力且避免旧值时列残留）。
        val enemy = if (advice.unavailableReason.isNullOrBlank()) fetchEnemyActionValues() else null
        // 账本证据：只取**已收束**回合（current=false），每回合取第一条敌方动作行。
        val evidence = state.protocolRounds
            .filter { !it.current }
            .map { round ->
                val enemyRow = round.rows.firstOrNull {
                    it.text.startsWith("敌方") && it.kind in setOf("cast", "switch", "magic")
                }
                AdvisorModelBuilder.ProtocolRoundEvidence(
                    round = round.round,
                    enemyAction = enemyRow?.text?.removePrefix("敌方")?.trim().orEmpty(),
                )
            }
        // advice 非空 ⇒ build 必非空；用空模型兜底取代 `!!`（异常路径也不崩浮窗）。
        AdvisorModelBuilder.build(advice, enemy, "command", evidence)
            ?: AdvisorPageModel(
                myActions = emptyList(),
                enemyActions = emptyList(),
                enemyEstimated = true,
                briefing = AdvisorPageModel.Briefing(conclusion = "暂无建议"),
                mode = "command",
            )
    }

}
