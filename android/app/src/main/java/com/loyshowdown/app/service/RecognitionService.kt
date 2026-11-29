package com.loyshowdown.app.service

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.util.Log
import java.io.File
import java.nio.ByteBuffer
import uniffi.loy_showdown_ffi.recognizeLineup
import uniffi.loy_showdown_ffi.recognizeScene
import uniffi.loy_showdown_ffi.computeColorFingerprint
import uniffi.loy_showdown_ffi.computePhash
import uniffi.loy_showdown_ffi.initTemplates
import uniffi.loy_showdown_ffi.initMaskedTemplates
import uniffi.loy_showdown_ffi.initExtraMaskedTemplates
import uniffi.loy_showdown_ffi.FfiRoiRegionInput
import uniffi.loy_showdown_ffi.preprocessRoi
import uniffi.loy_showdown_ffi.recognizeSceneV2
import uniffi.loy_showdown_ffi.recognizeLineupV2
// 与本类同名成员方法冲突 → 用别名导入 FFI 顶层函数（悬浮助手 §5.3 白名单下传）。
import uniffi.loy_showdown_ffi.setRecognitionWhitelist as ffiSetRecognitionWhitelist
import org.json.JSONArray
import org.json.JSONObject
import com.loyshowdown.app.BuildConfig
import com.loyshowdown.feature.battleui.contract.RecognitionServiceContract.RecognizedPet
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.service.OcrServiceContract
import com.loyshowdown.feature.battleui.contract.RecognitionServiceContract
import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract
import com.loyshowdown.feature.battleui.contract.SampleContributorContract
import com.loyshowdown.feature.battleui.contract.ScreenshotServiceContract
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 阵容识别服务 - 编排截图 → OCR → Rust Core 识别管线的完整流程。
 *
 * 调用流程：
 * 1. [ScreenshotService.captureScreenshot] → Bitmap
 * 2. [OcrService.recognize] → 识别文字（技能名、精灵名）
 * 3. Rust Core.recognizeScene() → 场景检测
 * 4. Rust Core.recognizeLineup() → 综合识别（场景 + 颜色指纹 + pHash + NCC）
 *
 * 模板加载：
 * - [initTemplates] 从 assets/data/ 读取 head_template_index.json + head_templates.bin
 *   并通过 FFI 传入 Rust Core 的全局识别管线。
 * - 应在首次识别前调用一次（通常在 ViewModel 初始化时）。
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：非阻塞、管线编排）
 */
class RecognitionService @Inject constructor(
    @ApplicationContext private val appContext: Context,
    private val screenshotService: ScreenshotServiceContract,
    private val ocrService: OcrServiceContract,
    /** 区域配置加载器（内置标定资产消费；null 时退化为仅场景检测，2026-08-22）。 */
    private val regionLoader: RegionConfigLoaderContract? = null,
    /** 样本贡献器（ADR-028；null = 未启用，跳过采集钩子）。 */
    private val sampleContributor: SampleContributorContract? = null,
    /** 精灵种子库（form 级识别 2026-08-27：形态名 → formId 反查的唯一真相源）。 */
    private val petRepository: PetRepository? = null,
    /** model_meta.json OCR flags 读取器（ADR-034 阶段一：roi_enabled 两遍 ROI 开关，仅 Android 消费）。 */
    private val metaFlagsReader: ModelMetaFlagsReader? = null,
) : RecognitionServiceContract {
    companion object {
        private const val TAG = "RecognitionService"
        private const val INDEX_ASSET = "data/head_template_index.json"
        private const val BIN_ASSET = "data/head_templates.bin"

        // 掩码模板（ADR-033 Phase 2）：灰度 + 掩码双通道，索引含 colorFingerprint 两级定位字段。
        private const val MASKED_INDEX_ASSET = "data/head-templates_template_index.json"
        private const val MASKED_BIN_ASSET = "data/head-templates_templates.bin"

        /**
         * 训练闭环附加索引前缀（识别域小头像训练闭环 M3 产物，2026-09-23）。
         * 文件形态 `data/head-templates_template_extra_v<版本>.json|.bin`，取版本号最大者。
         */
        private const val EXTRA_PREFIX = "head-templates_template_extra_v"

        /** 首发头像区域 id（left_pet_N_avatar / right_pet_N_avatar；ADR-188 P0 真值采集）。 */
        private val AVATAR_REGION_ID = Regex("^(left|right)_pet_([1-6])_avatar$")

        /**
         * assets_override 热更候选目录（实施规范 v1 §4.3-4）：
         * 外部 `/sdcard/Android/data/{pkg}/files/assets_override` 优先（开发机 adb 直推可达），
         * 内部 `filesDir/assets_override` 兜底（run-as 推送场景）。
         */
        private fun overrideBases(context: Context): List<File> = listOfNotNull(
            context.getExternalFilesDir(null)?.let { File(it, "assets_override") },
            File(context.filesDir, "assets_override"),
        )
    }

    /**
     * 从 assets 加载头像模板数据并通过 FFI 传入 Rust Core。
     *
     * 读取 assets/data/ 下的 head_template_index.json（索引）和
     * head_templates.bin（48×48 灰度数据连续存储），调用
     * [initTemplates] 将数据传入 Rust Core 全局识别管线。
     *
     * 仅在首次调用时生效（OnceLock 语义），后续调用静默忽略。
     * 应在首次调用 [recognizeLineup] 之前调用。
     *
     * @param context Android Context（用于访问 assets）。
     * @return 成功加载的模板数量，失败返回 0。
     */
    override fun initDatabase(context: Context): Int {
        return try {
            // 模板热更（实施规范 v1 §4.3-4，2026-08-27）：override 目录优先于内置 assets，
            // 开发机 adb push 即生效（免重装 APK）；两文件齐全才用 override，否则回退内置（双保险）。
            // 注意模板进程内 OnceLock 语义：push 后需重启 App 进程才重新加载（regions 热更则无需重启）。
            val overrideBase = overrideBases(context).firstOrNull { dir ->
                File(dir, "head_template_index.json").exists() && File(dir, "head_templates.bin").exists()
            }
            if (overrideBase != null) {
                Log.i(TAG, "头像模板使用 assets_override 热更: ${overrideBase.absolutePath}")
            }
            val indexJson = if (overrideBase != null) {
                File(overrideBase, "head_template_index.json").readText()
            } else {
                context.assets.open(INDEX_ASSET).use { input -> input.bufferedReader().readText() }
            }
            val binData = if (overrideBase != null) {
                File(overrideBase, "head_templates.bin").readBytes()
            } else {
                context.assets.open(BIN_ASSET).use { input -> input.readBytes() }
            }
            val count = initTemplates(indexJson, binData).toInt()
            Log.i(TAG, "头像模板加载完成: count=$count")
            // ADR-033 Phase 2：同源模板之后增量加载掩码模板（成功则 Rust 侧 use_masked=true
            // 走掩码 NCC 路径；失败 B10 自动回退同源路径，本方法内部已兜底，不崩溃）。
            loadMaskedTemplates(context)
            count
        } catch (e: Exception) {
            Log.w(TAG, "头像模板加载失败（不影响识别，仅无头像匹配）: ${e.message}")
            0
        }
    }

    /**
     * 设置本局识别候选白名单（悬浮助手 §5.3）—— 直通 FFI `set_recognition_whitelist`。
     *
     * 本局真值（我方/敌方 `(pet_name, form_name)` 集合）由 App 壳在开局时下传，Rust 识别链在
     * 候选生成/NCC 计算**之前**按左右分区预筛模板池，避免匹配到本局未上场的精灵（现象③）。
     * 分区隔离：我方只约束 `left_`/`my_` 区域，敌方只约束 `right_`/`enemy_` 区域。
     * 空串 / `[]` = 该分区不设限（回退全量匹配）；[releaseMatchSessionState] 时应以空串清空。
     *
     * 纯内存写入（不 IO），同步调用即可；JSON 非法时 FFI 返回 false 且不写入。
     *
     * ✅ 符合 L1-012（FFI 边界显式隔离）/ L1-018（识别受限集合由 App 真值下传）
     */
    override fun setRecognitionWhitelist(myJson: String, enemyJson: String): Boolean {
        return try {
            val ok = ffiSetRecognitionWhitelist(myJson, enemyJson)
            Log.i(TAG, "候选白名单下传: ok=$ok my=$myJson enemy=$enemyJson")
            ok
        } catch (e: Exception) {
            Log.w(TAG, "候选白名单下传失败（不影响识别，退化为全量匹配）: ${e.message}")
            false
        }
    }

    /**
     * 加载掩码模板（ADR-033 Phase 2）并通过 FFI 传入 Rust Core。
     *
     * 读取 `data/head-templates_template_index.json`（索引，含 colorFingerprint 两级定位字段）
     * 与 `data/head-templates_templates.bin`（每模板 4608 字节 = 2304 灰度 + 2304 掩码连续存储），
     * 调用 [initMaskedTemplates] 将数据传入全局识别管线。加载成功时 Rust 侧自动置
     * `use_masked=true`，使 [recognizeLineup] 走掩码 NCC 匹配路径；失败（B10）保持
     * `use_masked=false`、自动回退同源模板路径，本方法仅 log、不崩溃。
     *
     * 支持 assets_override 热更（与同源模板同通道）：override 目录两文件齐全才优先，
     * 否则回退内置 assets。
     *
     * @param context Android Context（用于访问 assets）。
     * @return 成功加载的掩码模板数量；失败返回 0。
     */
    private fun loadMaskedTemplates(context: Context): Int {
        return try {
            val overrideBase = overrideBases(context).firstOrNull { dir ->
                File(dir, MASKED_INDEX_ASSET).exists() && File(dir, MASKED_BIN_ASSET).exists()
            }
            if (overrideBase != null) {
                Log.i(TAG, "掩码模板使用 assets_override 热更: ${overrideBase.absolutePath}")
            }
            val indexJson = if (overrideBase != null) {
                File(overrideBase, MASKED_INDEX_ASSET).readText()
            } else {
                context.assets.open(MASKED_INDEX_ASSET).use { input -> input.bufferedReader().readText() }
            }
            val binData = if (overrideBase != null) {
                File(overrideBase, MASKED_BIN_ASSET).readBytes()
            } else {
                context.assets.open(MASKED_BIN_ASSET).use { input -> input.readBytes() }
            }
            val count = initMaskedTemplates(indexJson, binData).toInt()
            Log.i(TAG, "掩码模板加载完成: count=$count (use_masked=${count > 0})")
            // 训练闭环附加索引（M3 产物）：在**基础索引之后**合并加载（合并语义不动基础池）。
            // 当前尚无产物 ⇒ 正常返回 0（不报错、不影响基础索引）。
            loadExtraMaskedTemplates(context)
            count
        } catch (e: Exception) {
            // B10：失败不崩溃，Rust 侧自动回退同源模板路径。
            Log.w(TAG, "掩码模板加载失败（自动回退同源模板路径,B10）: ${e.message}")
            0
        }
    }

    /**
     * 加载**训练闭环附加样本索引**（识别域小头像训练闭环 M3 产物，2026-09-23）。
     *
     * 读取 `data/head-templates_template_extra_v<版本>.json|.bin`（取版本号最大者），经 FFI
     * [initExtraMaskedTemplates] 以**合并**语义追加到掩码模板池：基础索引不动，附加条目作为
     * 额外同源模板参与匹配；缺 `colorFingerprint` 的条目由 Rust 侧跳过并计数（L1-019 不污染粗筛）。
     *
     * 产物链：训练流水线 `tools/recognition_train/run_pipeline.py`（未过评估门槛不标可发布）→
     * 服务端 `/phash` 下发 → 本加载点。**产物缺失是正常态**（训练尚未产出时），此处仅返回 0。
     *
     * @return 实际合并条数（0 = 无产物 / 加载失败，基础索引不受影响）
     */
    private fun loadExtraMaskedTemplates(context: Context): Int {
        return try {
            val pair = findLatestExtraIndex(context)
            if (pair == null) {
                Log.i(TAG, "无附加样本索引产物（训练闭环未产出，正常跳过）")
                return 0
            }
            val merged = initExtraMaskedTemplates(pair.indexJson, pair.binData).toInt()
            Log.i(TAG, "附加样本索引合并: version=${pair.version} 合入=$merged（基础索引不变）")
            merged
        } catch (e: Exception) {
            Log.w(TAG, "附加索引加载失败（保持基础索引不变）: ${e.message}")
            0
        }
    }

    /** 附加索引「索引 JSON + 模板 bin」一对（版本号 + 内容）。 */
    private data class ExtraIndexPair(val version: String, val indexJson: String, val binData: ByteArray)

    /**
     * 定位版本号最大的附加索引：override 目录优先（与基础掩码模板同通道），回退内置 assets。
     * 索引 / bin **两者齐全**才返回（半套视为不可用，不静默半加载）。
     */
    private fun findLatestExtraIndex(context: Context): ExtraIndexPair? {
        // 1) assets_override 优先（开发机 adb 直推即生效）
        for (dir in overrideBases(context)) {
            val versions = dir.listFiles()
                ?.map { it.name }
                ?.filter { it.startsWith(EXTRA_PREFIX) && it.endsWith(".json") }
                ?.map { it.removePrefix(EXTRA_PREFIX).removeSuffix(".json") }
                .orEmpty()
            val version = versions.maxOrNull() ?: continue
            val indexFile = File(dir, "$EXTRA_PREFIX$version.json")
            val binFile = File(dir, "$EXTRA_PREFIX$version.bin")
            if (!indexFile.exists() || !binFile.exists()) continue
            return ExtraIndexPair(version, indexFile.readText(), binFile.readBytes())
        }
        // 2) 内置 assets/data/
        val names = context.assets.list("data")?.toList().orEmpty()
        val version = names
            .filter { it.startsWith(EXTRA_PREFIX) && it.endsWith(".json") }
            .map { it.removePrefix(EXTRA_PREFIX).removeSuffix(".json") }
            .maxOrNull() ?: return null
        val indexName = "$EXTRA_PREFIX$version.json"
        val binName = "$EXTRA_PREFIX$version.bin"
        if (!names.contains(binName)) return null
        val indexJson = context.assets.open("data/$indexName").use { it.bufferedReader().readText() }
        val binData = context.assets.open("data/$binName").use { it.readBytes() }
        return ExtraIndexPair(version, indexJson, binData)
    }
    /**
     * 将 Bitmap 转换为 RGBA8888 原始字节数组。
     */
    private fun bitmapToRgba(bitmap: Bitmap): ByteArray {
        val buffer = ByteBuffer.allocate(bitmap.byteCount)
        bitmap.copyPixelsToBuffer(buffer)
        return buffer.array()
    }

    /**
     * 执行完整识别管线。
     *
     * 步骤：
     * 1. 截图 → Bitmap
     * 2. OCR 识别 Bitmap 中的文字
     * 3. Bitmap → RGBA8888 原始字节数组
     * 4. 通过 UniFFI 调用 Rust Core：
     *    - recognizeScene(ocrText) → 场景类型
     *    - recognizeLineup(rgba, w, h, ocrText, regionsJson) → 综合识别
     *
     * 必须在后台线程调用。
     *
     * @return [RecognitionServiceContract.LineupResult] 识别结果
     * @throws IllegalStateException 截图失败时抛出
     */
    override suspend fun resolveFormId(petName: String, formName: String): String {
        // petName 为空则无解；formName 允许为空——部分精灵默认形态 form_name 本身为空（如「锥尾羊」），
        // 且 OCR 头像模板匹配可能不回填 form，需靠 petName 兜底反查。
        if (petName.isBlank()) return ""
        val repo = petRepository
        if (repo == null) {
            Log.i("LoyFloating", "[resolveFormId] petRepository==null petName=$petName formName=$formName")
            return ""
        }
        val id = runCatching { repo.findFormIdByName(petName, formName) }.getOrDefault("")
        Log.i("LoyFloating", "[resolveFormId] petName=$petName formName=$formName -> formId=$id")
        return id
    }

    /**
     * 执行完整识别管线。
     *
     * ADR-034 阶段一（2026-08-30）：根据 model_meta.json 的 `roi_enabled` 开关分派：
     * - `roi_enabled=false` 或无区域加载器 → v1 全屏 OCR 管线（[runV1Pipeline]）。
     * - `roi_enabled=true` → 两遍 ROI 管线（[runRoiPipeline]）：
     *   Pass1 探针集判场景 → Pass2 按场景 ROI → `recognizeLineupV2`。
     *
     * 必须在后台线程调用。
     *
     * @param inBattle 对局上下文门禁（2026-09-18）：结算判定的唯一判据是感叹号图标
     *                 （`battle_result_aux_1_icon`），而图标颜色匹配可能被暖色动画误触发，
     *                 故仅在对局上下文内采信。调用方传会话态 `battleSession.inBattle`。
     * @return [RecognitionServiceContract.LineupResult] 识别结果
     * @throws IllegalStateException 截图失败时抛出
     */
    override suspend fun recognizeLineup(inBattle: Boolean): RecognitionServiceContract.LineupResult {
        // 1. 截图
        val bitmap = screenshotService.captureScreenshot()
            ?: throw IllegalStateException("Screenshot failed")

        // 2. flags 分派：roi_enabled 且具备区域加载器 → 两遍 ROI；否则回退 v1 全屏管线。
        val flags = metaFlagsReader?.flags()
            ?: ModelMetaFlags("mlkit", roiEnabled = false, preprocessProfile = "none")
        val recognizeResult = if (flags.roiEnabled && regionLoader != null) {
            Log.i(TAG, "识别管线: ROI 两遍（roi_enabled=true）")
            runRoiPipeline(bitmap, flags, inBattle = inBattle)
        } else {
            Log.i(TAG, "识别管线: v1 全屏（roi_enabled=${flags.roiEnabled}）")
            runV1Pipeline(bitmap, inBattle)
        }

        // 3. 解析 Rust Core 返回的 JSON 结果（v1/v2 输出结构一致）。
        val result = parseLineupResult(recognizeResult)

        // ── 样本采集钩子（ADR-028：识别成功 → 入队，门禁在 SampleContributor 内） ──
        sampleContributor?.let { contributor ->
            val labels = JSONArray()
            result.myTeam.forEachIndexed { i, p ->
                labels.put(
                    JSONObject()
                        .put("side", "my")
                        .put("slot", i)
                        .put("pet_name", p.petName)
                        .put("form_id", p.formId)
                        .put("confidence", result.confidence),
                )
            }
            result.enemyTeam.forEachIndexed { i, p ->
                labels.put(
                    JSONObject()
                        .put("side", "enemy")
                        .put("slot", i)
                        .put("pet_name", p.petName)
                        .put("form_id", p.formId)
                        .put("confidence", result.confidence),
                )
            }
            val meta = JSONObject()
                .put("client_id_hint", contributor.clientIdHint())
                .put("app_version", BuildConfig.VERSION_NAME)
                .put("captured_at", System.currentTimeMillis())
            // B 批 v1.1：档位 key 与「本次实际生效标定」同源于 RegionConfigLoader
            // （历史 aspectBucket() 比例自算口径淘汰，修三处 key 不一致）。
            contributor.capture(
                screenshotJpeg = bitmapToJpeg(bitmap),
                scene = result.sceneType,
                bucket = regionLoader?.familyId(bitmap.width, bitmap.height).orEmpty(),
                platform = "android",
                labelsJson = labels.toString(),
                regionsUsedJson = regionLoader
                    ?.regionsUsedDetail(result.sceneType, bitmap.width, bitmap.height).orEmpty(),
                platformFamily = regionLoader
                    ?.platformFamily(bitmap.width, bitmap.height).orEmpty(),
            )
        }

        return result
    }

    /**
     * 基于外部截图的识别入口（自动轮询路径，2026-08-31）。
     *
     * 与 [recognizeLineup]（内部截图）不同：直接消费服务层已截取的 [bitmap]，按 `roi_enabled`
     * 分派 v1/v2 管线（逻辑与 [recognizeLineup] 一致，仅省略截图与样本贡献钩子——自动路径的
     * 验证导出/会话日志由 VM 侧负责）。使自动路径的 `roi_enabled` 开关真正生效（ADR-034）。
     *
     * @param bitmap 已截取的对局画面
     * @param inBattle 对局上下文门禁，语义同 [recognizeLineup]。
     * @return 完整识别结果（v1/v2 输出结构一致）
     */
    /**
     * 首发头像真值采集（ADR-188 P0 · 协议模式强制 starter 场景）。
     *
     * 与自动识别共用 [runRoiPipeline]，但 `forceScene=true` 跳过 Pass1 场景采信：
     * 0x3bc 到达时画面可能仍在转场或含「60级」锚点，Pass1 误判 battle 会让 Pass2
     * 取错 ROI、`recordStarterAvatarTruth` 不执行（协议模式整局无 crop 的根因之一）。
     */
    override suspend fun captureStarterTruth(bitmap: Bitmap): RecognitionServiceContract.LineupResult? {
        val flags = metaFlagsReader?.flags()
            ?: ModelMetaFlags("mlkit", roiEnabled = false, preprocessProfile = "none")
        if (!flags.roiEnabled || regionLoader == null) {
            Log.i(TAG, "首发真值采集跳过：roi_enabled=${flags.roiEnabled} loader=${regionLoader != null}")
            return null
        }
        val raw = runRoiPipeline(
            bitmap = bitmap,
            flags = flags,
            sceneOverride = "starter_select",
            inBattle = false,
            forceScene = true,
        )
        return parseLineupResult(raw)
    }

    override suspend fun recognizeLineupFromBitmap(
        bitmap: Bitmap,
        sceneOverride: String?,
        inBattle: Boolean,
    ): RecognitionServiceContract.LineupResult {
        val flags = metaFlagsReader?.flags()
            ?: ModelMetaFlags("mlkit", roiEnabled = false, preprocessProfile = "none")
        val recognizeResult = if (flags.roiEnabled && regionLoader != null) {
            Log.i(TAG, "识别管线(auto): ROI 两遍（roi_enabled=true）")
            runRoiPipeline(bitmap, flags, sceneOverride, inBattle)
        } else {
            Log.i(TAG, "识别管线(auto): v1 全屏（roi_enabled=${flags.roiEnabled}）")
            runV1Pipeline(bitmap, inBattle)
        }
        return parseLineupResult(recognizeResult)
    }

    /**
     * 场景粗判（自动轮询路径，2026-08-31）：复用 [recognizeLineupFromBitmap] 的 Pass1 探针，
     * 不做整屏 OCR。首发页左侧 6 处「60级」曾整屏粗判为 battle（按钮「确认首发」整屏 OCR 缺失时），
     * 现改用校准探针锚点（start_lineup_confirme 高优先级）+ recognizeSceneV2，与精细识别同源自洽。
     * `roi_enabled=false` 时回退 v1 整屏 OCR + recognizeScene（历史行为）。
     */
    override suspend fun recognizeSceneFromBitmap(bitmap: Bitmap, inBattle: Boolean): String {
        val flags = metaFlagsReader?.flags()
            ?: ModelMetaFlags("mlkit", roiEnabled = false, preprocessProfile = "none")
        if (!flags.roiEnabled || regionLoader == null) {
            // v1 回退：整屏 OCR → recognizeScene（与历史粗判一致）。
            val ocrResult = ocrService.recognize(bitmap)
            return recognizeScene(ocrResult.text, inBattle)
        }
        return sceneTypeFromProbe(bitmap, flags, inBattle)
    }

    /**
     * Pass1 探针集场景判定（ADR-034 §3.1，2026-08-31 抽公共：粗判/精细两路复用）。
     *
     * 裁探针集（textOnly 区域）→ 区域 OCR → [recognizeSceneV2]。结算页感叹号图标为图形非文字，
     * 由 [RegionConfigLoaderContract.aux1IconActive] 颜色匹配判定，命中时以 "!" 注入 region key
     *（唯一判据，须在对局上下文内采信）。
     * 探针区域仅产 OCR 文本，不携带子图像素（`carryPixels=false`）。
     *
     * @param inBattle 对局上下文门禁，透传至 [recognizeSceneV2]
     * @return 场景类型字符串（starter_select / battle_4skills / battle_7skills / battle_result / unknown）
     */
    private suspend fun sceneTypeFromProbe(
        bitmap: Bitmap,
        flags: ModelMetaFlags,
        inBattle: Boolean,
    ): String {
        val loader = regionLoader ?: return "unknown"
        val width = bitmap.width
        val height = bitmap.height
        val probeInputs = loader.probeRoiRegions(width, height).mapNotNull { region ->
            regionToFfiInput(bitmap, region, flags, carryPixels = false)
        }.toMutableList()
        // 结算页感叹号图标：非文字，OCR 读不到，颜色匹配后以 "!" 注入，作为 is_result_screen 的唯一判据。
        if (loader.aux1IconActive(width, height, bitmap)) {
            probeInputs += FfiRoiRegionInput(
                id = "battle_result_aux_1_icon",
                rgba = ByteArray(0),
                width = 0u, height = 0u,
                screenX = 0u, screenY = 0u,
                ocrText = "!",
                confidence = 1.0,
            )
        }
        val probeText = probeInputs.mapNotNull { it.ocrText }.joinToString("\n")
        Log.i(TAG, "Pass1 探针区域=${probeInputs.size} 判场景")
        val sceneT0 = System.currentTimeMillis()
        val sceneType = recognizeSceneV2(probeText, probeInputs, inBattle)
        Log.i(TAG, "Pass1 场景判定: $sceneType (rust recognizeSceneV2=${System.currentTimeMillis() - sceneT0}ms)")
        return sceneType
    }

    /**
     * v1 全屏识别管线（ADR-034 阶段一 回退路径）：整屏 OCR → Bitmap→RGBA → recognizeScene + recognizeLineup。
     */
    private suspend fun runV1Pipeline(bitmap: Bitmap, inBattle: Boolean): String {
        // 1. OCR 识别（全屏）
        val ocrResult = ocrService.recognize(bitmap)

        // 2. Bitmap → RGBA8888 原始字节数组
        val rgbaBytes = bitmapToRgba(bitmap)

        // 3. 场景检测 → 按场景供给标定区域（内置标定资产消费，2026-08-22）→ 阵容识别。
        //    区域加载失败/无加载器时 regions_json 为空串，管线退化为仅场景检测（双保险）。
        val sceneType = recognizeScene(ocrResult.text, inBattle)
        val regionsJson = regionLoader?.regionsJsonFor(sceneType, bitmap.width, bitmap.height) ?: ""
        // 名称区域文本几何关联（复用本次全局 OCR 文本框，零额外 OCR 开销），
        // 作为 recognize_lineup 第 6 参数 region_texts_json 供 Rust 补全 display_name。
        val regionTextsJson = regionLoader?.regionTextsFor(sceneType, bitmap.width, bitmap.height, ocrResult.textBoxes) ?: ""
        return recognizeLineup(
            rgbaBytes, bitmap.width.toUInt(), bitmap.height.toUInt(),
            ocrResult.text, regionsJson, regionTextsJson, inBattle
        )
    }

    /**
     * 两遍 ROI 识别管线（ADR-034 D1/D10：Android 早期裁剪，纯 ROI、无整屏 OCR）。
     *
     * Pass1：裁探针集 → 区域 OCR → [recognizeSceneV2] 判场景（探针仅需文本，不携带像素）。
     * Pass2：按场景裁 `roiRegionsFor(sceneType)` → 区域 OCR → [recognizeLineupV2] 综合识别
     *（文本区域仅文本；头像区域携带 RGBA 供 Rust 头像匹配）。
     *
     * 结算判定唯一判据（`battle_result_aux_1_icon`）：感叹号图标为图形非文字，ML Kit 读不到，
     * 由 [RegionConfigLoaderContract.aux1IconActive] 颜色匹配判定，命中时以 `"!"` 注入 region key
     *（须在对局上下文内采信）。
     *
     * @param bitmap 截图原图
     * @param flags model_meta.json flags（`preprocess_profile` 非 none 时经 [preprocessRoi] 增强后再 OCR）
     * @param sceneOverride 调用方已确认的稳定场景（auto 路径投票值）。Pass1 探针因 OCR 抖动返回
     *                      unknown 时，以该场景取 Pass2 ROI（保证横幅区域被采样）并覆盖 scene_type，
     *                      避免空 ROI → unknown → 浮窗闪烁、横幅帧漏检（2026-08-31 真机定位）。
     * @param inBattle 对局上下文门禁，透传至 Pass1 探针与 [recognizeLineupV2]
     * @return Rust `recognize_lineup_v2` 返回的 JSON 字符串
     */
    private suspend fun runRoiPipeline(
        bitmap: Bitmap,
        flags: ModelMetaFlags,
        sceneOverride: String? = null,
        inBattle: Boolean,
        forceScene: Boolean = false,
    ): String {
        val loader = regionLoader ?: throw IllegalStateException("regionLoader null")
        val width = bitmap.width
        val height = bitmap.height

        // ── Pass1：探针集判场景（与粗判 recognizeSceneFromBitmap 复用同一逻辑）──
        val pass1Scene = sceneTypeFromProbe(bitmap, flags, inBattle)
        // Pass1 抖动回退（2026-08-31 真机定位）：Pass1 探针与粗判调用是两次独立 OCR，对同帧常因
        // 微小抖动结果不同——粗判已判定 battle（走 vote 稳定帧）时，Pass1 可能间歇返回 unknown，
        // 若仅以 unknown 取 ROI → 空区域集 → recognizeLineupV2 无区域文本 → scene_type 判为 unknown
        // → 浮窗隐藏（闪烁）且横幅区域未被采样（横幅不隐窗）。此时回退到调用方确认的稳定场景。
        val forced = sceneOverride?.takeIf { it.isNotBlank() && it != "unknown" }
        val effectiveScene = when {
            // 协议真值采集：强制首发 ROI，不采信 Pass1（转场帧「60级」误判 battle 根因）。
            forceScene && forced != null -> {
                Log.i(TAG, "强制场景=$forced（协议首发真值采集，忽略 Pass1=$pass1Scene）")
                forced
            }
            pass1Scene == "unknown" && forced != null -> {
                Log.i(TAG, "Pass1 返回 unknown，回退到调用方场景覆盖=$forced（粗判稳定帧）")
                forced
            }
            else -> pass1Scene
        }

        // ── Pass2：按场景 ROI → 综合识别 ──
        val pass2T0 = System.currentTimeMillis()
        val sceneInputs = loader.roiRegionsFor(effectiveScene, width, height).mapNotNull { region ->
            regionToFfiInput(bitmap, region, flags, carryPixels = !region.textOnly)
        }
        val cropOcrMs = System.currentTimeMillis() - pass2T0
        val sceneText = sceneInputs.mapNotNull { it.ocrText }.joinToString("\n")
        Log.i(TAG, "Pass2 场景=$effectiveScene 区域=${sceneInputs.size} 综合识别（Pass1=$pass1Scene，裁剪+OCR=${cropOcrMs}ms）")
        val rustT0 = System.currentTimeMillis()
        val raw = recognizeLineupV2(sceneText, sceneInputs, inBattle)
        Log.i(TAG, "Pass2 rust recognizeLineupV2=${System.currentTimeMillis() - rustT0}ms 总=${System.currentTimeMillis() - pass2T0}ms")
        // ADR-188 P0：首发 12 头像 crop 落本地真值缓冲（结算时与 0x132c 12 只配对）。
        // 门禁在 recordStarterAvatarTruth 内（sampleContributor == null 时不采）。
        // 大师以下敌方头像区为纯背景（CORR-RECOG-001）⇒ 只采我方，避免把空 crop 当敌方真值。
        if (effectiveScene == "starter_select") {
            val tier = runCatching { JSONObject(raw).optString("tier") }.getOrDefault("")
            recordStarterAvatarTruth(
                inputs = sceneInputs,
                width = width,
                height = height,
                includeEnemy = tier == "master_above",
            )
        }
        // Pass2 场景判定覆盖为 Pass1 结果（2026-08-31 真机定位）：
        // Pass2 区域集（roiRegionsFor(starter_select)）只含头像+名称+玩家名，不含「确认首发」
        // 锚点，Rust recognizeLineupV2 内部 scene 判定缺该锚点会返回 unknown → UI 不弹首发面板。
        // 场景判定职责在 Pass1（探针含 start_lineup_confirme 高优先级锚点），Pass2 只做阵容识别。
        return overrideSceneType(raw, effectiveScene)
    }

    /**
     * 首发 12 头像 crop → 本地真值缓冲（ADR-188 P0）。
     *
     * 只采 `{left|right}_pet_{1..6}_avatar` 且携带 RGBA 的区域；`sampleContributor == null`
     *（采样未装配）时直接跳过，避免在未开启样本贡献的构建里产生本地数据。
     * 写盘在 IO 线程；失败只记日志，不影响识别结果。
     */
    private suspend fun recordStarterAvatarTruth(
        inputs: List<FfiRoiRegionInput>,
        width: Int,
        height: Int,
        includeEnemy: Boolean,
    ) {
        if (sampleContributor?.isAvatarTruthEnabled() != true) return
        val resolution = "${width}x${height}"
        // 自动轮询会反复扫首发页：同分辨率 3s 内只采一次，避免重复编码 12 张 PNG。
        if (AvatarTruthStore.shouldSkipCapture(appContext.filesDir, resolution)) return
        val crops = inputs.mapNotNull { input ->
            val match = AVATAR_REGION_ID.matchEntire(input.id) ?: return@mapNotNull null
            if (input.rgba.isEmpty() || input.width == 0u || input.height == 0u) return@mapNotNull null
            val side = if (match.groupValues[1] == "left") "my" else "enemy"
            if (side == "enemy" && !includeEnemy) return@mapNotNull null
            val slot = match.groupValues[2].toIntOrNull() ?: return@mapNotNull null
            AvatarTruthStore.Crop(
                side = side,
                starterSlot = slot,
                regionId = input.id,
                bitmap = rgbaToBitmap(input.rgba, input.width.toInt(), input.height.toInt()),
            )
        }
        if (crops.isEmpty()) return
        withContext(Dispatchers.IO) {
            runCatching {
                AvatarTruthStore.saveStarterBatch(
                    filesDir = appContext.filesDir,
                    scene = "starter_select",
                    resolution = resolution,
                    crops = crops,
                )
            }.onFailure { Log.w(TAG, "头像真值采集失败（不影响识别）: ${it.message}") }
        }
    }

    /**
     * 覆盖识别结果 JSON 的 scene_type 字段为 Pass1 判定值（[runRoiPipeline] 专用）。
     *
     * 解析失败（异常/非 JSON）时原样返回，不阻断识别（双保险）。
     */
    private fun overrideSceneType(resultJson: String, sceneType: String): String {
        return try {
            JSONObject(resultJson).put("scene_type", sceneType).toString()
        } catch (e: Exception) {
            Log.w(TAG, "Pass2 scene_type 覆盖失败，原样返回: ${e.message}")
            resultJson
        }
    }

    /**
     * 裁剪单个 ROI 子图 → OCR → 组装 [FfiRoiRegionInput]。
     *
     * [carryPixels] 为 true（头像区域）时携带子图 RGBA 供 Rust 头像匹配，否则传空数组
     *（仅文本区域，[recognizeSceneV2] / [recognizeLineupV2] 只用其 ocr_text，见 D11）。
     * [flags.preprocessProfile] 非 `none` 时先经 [preprocessRoi] 增强再 OCR（D2，默认 none 跳过）。
     *
     * @param region 裁剪区域（像素矩形 + textOnly）
     * @return 组装完成的 FFI 输入；裁剪失败（越界/异常）返回 null 跳过
     */
    private suspend fun regionToFfiInput(
        bitmap: Bitmap,
        region: RegionConfigLoaderContract.RoiRegionDef,
        flags: ModelMetaFlags,
        carryPixels: Boolean,
    ): FfiRoiRegionInput? {
        val t0 = System.currentTimeMillis()
        // 首发名字区 OCR 留边（2026-10-25）：紧裁剪会截断描边/顶部文字（实测 4/160 槽漏识别，
        // 上下各扩约 40% 高度全部恢复）。仅作用于 {left|right}_pet_{1..6}_name，头像/技能区不扩。
        val ocrRegion = paddedLineupNameRegion(region)
        val sub = RoiCropper.crop(bitmap, ocrRegion) ?: return null
        val t1 = System.currentTimeMillis()
        // D2 预处理：仅非 none profile 走 Rust preprocessRoi（逐通道 autocontrast + 放大），
        // 增强图回 Android 后再 OCR；默认 none 直接对裁剪子图 OCR。
        val ocrBitmap = if (flags.preprocessProfile != "none") {
            rgbaToBitmap(bitmapToRgba(sub), ocrRegion.w, ocrRegion.h, preprocess = flags.preprocessProfile)
        } else {
            sub
        }
        val ocr = ocrService.recognize(ocrBitmap)
        val t2 = System.currentTimeMillis()
        val rgba = if (carryPixels) bitmapToRgba(sub) else ByteArray(0)
        val t3 = System.currentTimeMillis()
        // ROI 单区域耗时诊断（2026-09-02 定位 49s 瓶颈：逐区域 crop / OCR / rgba 三段时间）。
        // Debug 级避免刷屏，`adb logcat -s RecognitionService:D` 单独过滤。
        Log.d(TAG, "ROI区域[${region.id}] crop=${t1 - t0}ms ocr=${t2 - t1}ms rgba=${t3 - t2}ms (${region.w}x${region.h} carry=$carryPixels)")
        return FfiRoiRegionInput(
            id = region.id,
            rgba = rgba,
            width = region.w.toUInt(),
            height = region.h.toUInt(),
            screenX = region.x.toUInt(),
            screenY = region.y.toUInt(),
            ocrText = ocr.text.ifBlank { null },
            confidence = ocr.confidence.toDouble().takeIf { it > 0f },
        )
    }

    /**
     * ROI 子图 RGBA → 可选 Rust [preprocessRoi] 增强 → 还原 Bitmap 供 OCR。
     */
    private fun rgbaToBitmap(pixels: ByteArray, width: Int, height: Int, preprocess: String = "none"): Bitmap {
        var rgba = pixels
        if (preprocess != "none") {
            val enhanced = preprocessRoi(pixels, width.toUInt(), height.toUInt(), preprocess)
            rgba = enhanced.pixels
        }
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        bmp.copyPixelsFromBuffer(java.nio.ByteBuffer.wrap(rgba))
        return bmp
    }

    /**
     * 解析 Rust Core 返回的 JSON 结果（v1/v2 输出结构一致：my_team / enemy_team / scene_type / tier / confidence）。
     *
     * form 级识别（2026-08-27）：ffi 带出命中模板的 form_name（form_id 恒 0），
     * form_uid 在解析点统一反查补全，下游（引擎补全/敌方匹配/面板展示）拿到的即是 form_uid 字符串 formId。
     */
    private suspend fun parseLineupResult(recognizeResult: String): RecognitionServiceContract.LineupResult {
        val json = JSONObject(recognizeResult)
        val myTeamArr = json.optJSONArray("my_team") ?: JSONArray()
        val enemyTeamArr = json.optJSONArray("enemy_team") ?: JSONArray()

        suspend fun parsePetArray(arr: JSONArray): List<RecognizedPet> =
            (0 until arr.length()).map { i ->
                val pet = arr.getJSONObject(i)
                val skillsArr = pet.optJSONArray("skills") ?: JSONArray()
                val petName = pet.optString("pet_name", "")
                val formName = pet.optString("form_name", "")
                RecognizedPet(
                    // 统一走 resolveFormId：内部对 petName 去空白、formName 允许为空，
                    // 由种子库反查补全 formId（formId 空白表示无法识别，才会被后续补全跳过）。
                    formId = resolveFormId(petName, formName),
                    petName = petName,
                    formName = formName,
                    displayName = if (pet.has("display_name")) pet.optString("display_name") else null,
                    // Rust v2 随机槽信号：true = 该槽命中问号角标（随机精灵占位，2026-09-08）
                    isRandom = pet.optBoolean("random", false),
                    skills = (0 until skillsArr.length()).map { skillsArr.getString(it) },
                    hpPercent = if (pet.has("hp_percent")) pet.optDouble("hp_percent") else null,
                    confidence = pet.optDouble("confidence", 0.0),
                )
            }

        // 全字段对齐（2026-08-31）：解析 Rust 产物新增的任意区域 OCR 文本（键=区域 id，值=文本）。
        val regionTexts = mutableMapOf<String, String>()
        json.optJSONObject("region_texts")?.let { obj ->
            obj.keys().asSequence().forEach { key ->
                regionTexts[key] = obj.optString(key, "")
            }
        }

        return RecognitionServiceContract.LineupResult(
            myTeam = parsePetArray(myTeamArr),
            enemyTeam = parsePetArray(enemyTeamArr),
            sceneType = json.optString("scene_type", "unknown"),
            tier = json.optString("tier", "unknown"),
            confidence = json.optDouble("confidence", 0.0),
            regionTexts = regionTexts,
        )
    }

    /** 识别帧 Bitmap → JPEG（样本贡献截图落盘格式，quality 85 对齐 Dart）。 */
    private fun bitmapToJpeg(bitmap: Bitmap): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out)
        return out.toByteArray()
    }
}