package com.loyshowdown.app.service

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.util.Log
import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import com.loyshowdown.core.data.service.OcrServiceContract
import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract
import java.io.File
import java.nio.ByteBuffer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.initTemplates
import uniffi.loy_showdown_ffi.initMaskedTemplates
import uniffi.loy_showdown_ffi.initExtraMaskedTemplates
import uniffi.loy_showdown_ffi.recognizeLineup
import uniffi.loy_showdown_ffi.recognizeScene
import uniffi.loy_showdown_ffi.recognizeSceneWithRegions

/**
 * 设备端离线对局分析器（录制样本 → 结构化时间线，2026-08-29）。
 *
 * 背景：实时场景识别（整帧 OCR + 投票 + NCC）在横幅窗口（<1s）内跑不完，导致横幅漏拍。
 * 本分析器解除实时约束：解码录制的 MP4，逐帧喂给**既有识别链路**
 * （ML Kit OCR + Rust [recognizeScene] + [RegionConfigLoader] 区域几何关联 + [BattleBannerParser]），
 * 慢速批处理产出真实节奏数据（sceneTransitions / bannerSequence）与完整动作序列真值，
 * 供离线校准精度、测量游戏操作节奏，并沉淀真实样本集。
 *
 * ADR-031 Phase 3 重构：
 * - 横幅解析逻辑抽取到 [BannerTimelineBuilder]
 * - 解耦采样：场景检测 1s/次，横幅采样 200ms/次
 *
 * ✅ 符合 L1-003/L1-013（业务识别下沉 Rust Core、Android 仅消费 FFI）、
 *    L2-004（纯数据生产可脱离 UI）、L2-008（单组件 ≤200 行）
 */
class OfflineAnalyzer(
    private val context: Context,
) {
    private val ocrService: OcrServiceContract = OcrService()
    private val regionLoader: RegionConfigLoaderContract = RegionConfigLoader(context)
    private val bannerParser: BattleBannerParserContract = BattleBannerParser()

    /**
     * 离线横幅技能闭集（ADR-099 闭集对齐 · Android 同构 ADR-103 A1）：阵容识别
     * （[analyzeLineup]，fullLineup=true 时）产出的双方实际携带技能累积池；每次
     * [analyze] 前随其余去重态复位。与在线链路
     * `LineupRecognitionViewModel.accumulateBannerSkillPool` 同语义（实际携带技，非图鉴全学习面）。
     */
    private val bannerSkillPool = linkedSetOf<String>()

    /** ADR-031 Phase 3：横幅时间线构建器（从本类抽取的横幅解析逻辑）。 */
    private val bannerBuilder = BannerTimelineBuilder(
        ocrService, regionLoader, bannerParser, BannerBlankGate(),
        skillCandidatesProvider = { bannerSkillPool.toList() },
    )

    /** 场景投票器（滑动窗口多数投票，window=5/threshold=3，抑制单帧抖动）。 */
    private val sceneVoter = SceneVoter<String>()

    /** 模板懒加载（OnceLock 语义）：首次 fullLineup 前加载一次即可。 */
    private val templatesMutex = Mutex()
    private var templatesLoaded = false

    /** 横幅去重状态（相邻窗口，见 [appendBannerDedup]）；每次 [analyze] 前复位。 */
    private var lastBannerSig: String? = null
    private var lastBannerTMs: Long = Long.MIN_VALUE

    /**
     * 离线自维护局内态（2026-09-18）：结算判定的唯一判据是感叹号图标（`battle_result_aux_1_icon`
     * 颜色匹配），可能被暖色动画误触发，故仅在对局上下文内采信。离线回放没有会话态可问，
     * 按序累积自维护：出现 `starter_select` / `battle_*` 即置 true，稳定判定 `battle_result` 后置 false。
     * 口径与在线链路 `battleSession.inBattle` 一致；每次 [analyze] 前复位。
     */
    private var offlineInBattle = false

    /** 进度回调（analyzed/total；total 指总帧数，为 0 时表示时长未知）。 */
    var onProgress: ((analyzed: Int, total: Int) -> Unit)? = null

    companion object {
        private const val TAG = "LoyOfflineAnalyzer"
        private const val INDEX_ASSET = "data/head_template_index.json"
        private const val BIN_ASSET = "data/head_templates.bin"

        /** 掩码模板（ADR-033 Phase 2）：灰度 + 掩码双通道，索引含 colorFingerprint 定位字段。 */
        private const val MASKED_INDEX_ASSET = "data/head-templates_template_index.json"
        private const val MASKED_BIN_ASSET = "data/head-templates_templates.bin"

        /** 训练闭环附加索引前缀（M3 产物 `head-templates_template_extra_v<版本>.json|.bin`）。 */
        private const val EXTRA_PREFIX = "head-templates_template_extra_v"

        /** 帧间隔默认 200ms：约 5fps，对比横幅窗口（<1s）足以采样，又不至于过密。 */
        const val DEFAULT_STEP_MS = 200L

        /** 断点续存间隔（帧）。 */
        private const val CHECKPOINT_FRAMES = 100

        /** ADR-031 Phase 3：场景检测间隔（毫秒），解耦采样——场景检测 1s/次，横幅采样 200ms/次。 */
        private const val SCENE_DETECTION_INTERVAL_MS = 1000L

        /**
         * 横幅同一事件去重窗口（毫秒）。同一横幅在连续多帧会被重复采样
         * （ADR-034 真机观测：毒囊×36、聚能×34、特性:刺肤连续 4~5 帧重复）。
         * 窗口取 700ms：可合并「同一横幅持续显示的多帧」；真实技能/换宠施放间隔
         * 通常 ≥1s，不会被误合并。
         */
        private const val BANNER_DEDUP_WINDOW_MS = 700L
    }

    /**
     * 分析一段录制视频，产出时间线 JSON 文件。
     *
     * @param video 已录制的 MP4
     * @param stepMs 抽帧间隔（毫秒）
     * @param fullLineup 为 true 时对**开局首发帧**额外跑 [recognizeLineup] 采真实阵容
     * @return 输出 JSON 文件路径；失败返回 null
     */
    suspend fun analyze(
        video: File,
        stepMs: Long = DEFAULT_STEP_MS,
        fullLineup: Boolean = false,
    ): File? = withContext(Dispatchers.IO) {
        if (!video.exists()) {
            Log.e(TAG, "视频不存在: ${video.absolutePath}")
            return@withContext null
        }
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(video.absolutePath)
            val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            val width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            val height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            val frames = if (durationMs <= 0) 0 else ((durationMs + stepMs - 1) / stepMs).toInt()
            Log.i(TAG, "分析开始 ${video.name} ${width}x${height} durationMs=$durationMs stepMs=$stepMs frames=$frames fullLineup=$fullLineup")

            val transitions = JSONArray()
            val banners = JSONArray()
            val lineups = JSONArray()
            var lineupAssured = false
            sceneVoter.reset()
            lastBannerSig = null
            bannerSkillPool.clear()
            lastBannerTMs = Long.MIN_VALUE
            offlineInBattle = false

            // ADR-031 Phase 2：离线 pet 注入（R2）——阵容识别后缓存 pet 列表
            var cachedMyPets: List<BattleBannerParserContract.PetRef> = emptyList()
            var cachedEnemyPets: List<BattleBannerParserContract.PetRef> = emptyList()

            // 首条场景记录（tMs=0，由投票器首次稳定后补写）
            var firstTransitionWritten = false

            // ADR-031 Phase 3：解耦采样——场景检测与横幅采样使用不同频率
            var lastSceneDetectionMs = -SCENE_DETECTION_INTERVAL_MS

            var tMs = 0L
            var analyzed = 0
            val total = frames
            while (durationMs <= 0 || tMs <= durationMs) {
                val frame = getFrameAt(retriever, tMs, durationMs, stepMs)
                if (frame != null) {
                    // ADR-031 Phase 3：解耦采样——场景检测 1s/次，横幅采样 200ms/次
                    val shouldDetectScene = (tMs - lastSceneDetectionMs) >= SCENE_DETECTION_INTERVAL_MS
                    var currentScene = sceneVoter.currentStable ?: "unknown"

                    if (shouldDetectScene) {
                        lastSceneDetectionMs = tMs
                        // 门禁取「上一帧稳定态」判定的 [offlineInBattle]（鸡生蛋：本帧场景识别结果
                        // 须先有门禁才能判定结算）；识别后再按本帧稳定场景推进门禁状态。
                        val rec = analyzeFrame(frame, tMs, offlineInBattle)
                        val rawScene = rec.optString("scene", "unknown")

                        // 场景投票：滑动窗口多数投票
                        val stableScene = sceneVoter.record(rawScene)
                        currentScene = sceneVoter.currentStable ?: rawScene

                        if (stableScene != null) {
                            if (!firstTransitionWritten) {
                                transitions.put(JSONObject().put("tMs", 0).put("scene", stableScene))
                                firstTransitionWritten = true
                            }
                            transitions.put(JSONObject().put("tMs", tMs).put("scene", stableScene))
                        }

                        // 离线局内态推进：进入对局（首发/对战）即开闸；稳定判定结算后关闸。
                        // 其余（unknown）保持不变——避免对局中抖动误关闸导致结算判据被吞。
                        if (isStartupOrBattleScene(currentScene)) {
                            offlineInBattle = true
                        } else if (currentScene == "battle_result") {
                            offlineInBattle = false
                        }
                    }

                    // 横幅事件：对战场景下用裁剪区域 OCR 解析（去重后落产物）
                    if (isBattleScene(currentScene) && !bannerBuilder.shouldSkipBanner(frame, currentScene, tMs)) {
                        val bArr = bannerBuilder.parseBannersFromRegion(frame, currentScene, tMs, cachedMyPets, cachedEnemyPets)
                        for (i in 0 until bArr.length()) {
                            appendBannerDedup(banners, bArr.getJSONObject(i))
                        }
                    }

                    // 完整阵容（可选）：首发界面或首次遇对战帧，识别到整队后停止
                    if (fullLineup && !lineupAssured && isStartupOrBattleScene(currentScene)) {
                        val lineup = analyzeLineup(frame, tMs, offlineInBattle)
                        if (lineup != null) {
                            lineups.put(lineup)
                            accumulateLineupSkills(lineup)
                            val myCount = lineup.optJSONArray("my_team")?.length() ?: 0
                            val enemyCount = lineup.optJSONArray("enemy_team")?.length() ?: 0
                            if (myCount + enemyCount >= 4) {
                                lineupAssured = true
                                cachedMyPets = bannerBuilder.extractPetRefs(lineup, "my_team")
                                cachedEnemyPets = bannerBuilder.extractPetRefs(lineup, "enemy_team")
                                Log.i(TAG, "阵容识别完成 my=${cachedMyPets.size} enemy=${cachedEnemyPets.size} 技能闭集=${bannerSkillPool.size}")
                            }
                        }
                    }

                    frame.recycle()
                }

                analyzed++
                onProgress?.invoke(analyzed, total)

                // 断点续存
                if (analyzed % CHECKPOINT_FRAMES == 0) {
                    val partial = outputFile(video, partial = true)
                    if (partial != null) {
                        runCatching {
                            partial.writeText(
                                buildResult(video, width, height, durationMs, stepMs, analyzed,
                                    transitions, banners, lineups).toString(2)
                            )
                        }.onFailure { Log.w(TAG, "断点写入失败: ${it.message}") }
                    }
                }

                if (durationMs <= 0 && analyzed > 6000) break
                tMs += stepMs
                if (durationMs > 0 && tMs > durationMs) break
            }

            val out = outputFile(video) ?: return@withContext null
            val root = buildResult(video, width, height, durationMs, stepMs, analyzed,
                transitions, banners, lineups)
            out.writeText(root.toString(2))
            runCatching { outputFile(video, partial = true)?.delete() }
            Log.i(TAG, "分析完成 输出=${out.absolutePath} 场景切换=${transitions.length()} 横幅=${banners.length()} 阵容=${lineups.length()}")
            out
        } catch (e: Exception) {
            Log.e(TAG, "分析异常: ${e.javaClass.simpleName}: ${e.message}（已完成帧的结果见 .partial.json）", e)
            null
        } finally {
            runCatching { retriever.release() }
        }
    }

    /** 组装产物 JSON。 */
    private fun buildResult(
        video: File, width: Int, height: Int, durationMs: Long, stepMs: Long, analyzed: Int,
        transitions: JSONArray, banners: JSONArray, lineups: JSONArray,
    ): JSONObject = JSONObject()
        .put("video", video.name)
        .put("width", width)
        .put("height", height)
        .put("durationMs", durationMs)
        .put("stepMs", stepMs)
        .put("frames", analyzed)
        .put("partial", analyzed < ((durationMs + stepMs - 1) / stepMs).toInt())
        .put("sceneTransitions", transitions)
        .put("bannerSequence", banners)
        .put("lineups", lineups)

    /** 按步长抽帧。 */
    private fun getFrameAt(retriever: MediaMetadataRetriever, tMs: Long, durationMs: Long, stepMs: Long): Bitmap? {
        val clamped = tMs.coerceIn(0L, durationMs)
        return runCatching {
            retriever.getFrameAtTime(clamped * 1000, MediaMetadataRetriever.OPTION_CLOSEST)
        }.getOrElse { e ->
            Log.w(TAG, "抽帧失败 tMs=$tMs: ${e.message}")
            null
        }
    }

    /**
     * 单帧场景检测：全帧 OCR → Rust recognizeScene，再补区域 OCR 二次判定。
     *
     * 实际实现效果（2026-08-30 修复）：单参 [recognizeScene] 内部 region_texts 恒空，
     * 无法区分 4/7 技能、也无法判定结算界面（battle_result 依赖区域文本），
     * 导致离线分析场景「卡在 battle_4skills」、结算帧永远 unknown。此处复用
     * [RegionConfigLoader.regionTextsFor]（场景为 unknown 时会自动合并 battle_result
     * 候选白名单，打破「场景→区域」鸡生蛋），再把区域文本传给带区域的场景判定。
     *
     * @param inBattle 对局上下文门禁（[offlineInBattle]）：结算唯一判据为 aux_1 感叹号图标
     *                 颜色匹配，须在对局上下文内采信（2026-09-18，口径同在线链路）。
     */
    private suspend fun analyzeFrame(bitmap: Bitmap, tMs: Long, inBattle: Boolean): JSONObject {
        val ocr = runCatching { ocrService.recognize(bitmap) }.getOrElse {
            Log.w(TAG, "OCR 失败 tMs=$tMs: ${it.message}")
            return JSONObject().put("tMs", tMs).put("scene", "ocr_error").put("textPreview", "")
        }
        // 第一遍：仅全局文本，快速得到初步场景（首发/对战/unknown）
        val prelimScene = runCatching { recognizeScene(ocr.text, inBattle) }.getOrDefault("unknown")
        // 第二遍：区域 OCR 二次判定（4/7 技能、结算界面）。无文本框或失败时回退初步场景。
        var scene = prelimScene
        if (ocr.textBoxes.isNotEmpty()) {
            scene = runCatching {
                val regionTextsJson = regionLoader.regionTextsFor(
                    prelimScene, bitmap.width, bitmap.height, ocr.textBoxes, bitmap,
                )
                recognizeSceneWithRegions(ocr.text, regionTextsJson, inBattle)
            }.getOrElse { e ->
                Log.w(TAG, "region OCR 场景判定失败 tMs=$tMs: ${e.message}")
                prelimScene
            }
        }
        return JSONObject().put("tMs", tMs).put("scene", scene).put("textPreview", ocr.text.take(120))
    }

    /** 完整阵容识别。 */
    private suspend fun analyzeLineup(bitmap: Bitmap, tMs: Long, inBattle: Boolean): JSONObject? {
        ensureTemplatesLoaded()
        val ocr = runCatching { ocrService.recognize(bitmap) }.getOrElse {
            Log.w(TAG, "fullLineup OCR 失败 tMs=$tMs: ${it.message}")
            return null
        }
        return runCatching {
            val rgb = bitmapToRgba(bitmap)
            val scene = recognizeScene(ocr.text, inBattle)
            val regionsJson = regionLoader.regionsJsonFor(scene, bitmap.width, bitmap.height)
            val regionTextsJson = regionLoader.regionTextsFor(scene, bitmap.width, bitmap.height, ocr.textBoxes, bitmap)
            val json = recognizeLineup(rgb, bitmap.width.toUInt(), bitmap.height.toUInt(), ocr.text, regionsJson, regionTextsJson, inBattle)
            JSONObject(json).put("tMs", tMs)
        }.getOrElse { e ->
            Log.w(TAG, "fullLineup 识别失败 tMs=$tMs: ${e.message}")
            null
        }
    }

    /** 模板懒加载。 */
    private suspend fun ensureTemplatesLoaded() = templatesMutex.withLock {
        if (templatesLoaded) return@withLock
        runCatching {
            val indexJson = context.assets.open(INDEX_ASSET).use { it.bufferedReader().readText() }
            val binData = context.assets.open(BIN_ASSET).use { it.readBytes() }
            val count = initTemplates(indexJson, binData).toInt()
            Log.i(TAG, "头像模板加载完成: count=$count")
        }.onFailure { Log.w(TAG, "头像模板加载失败: ${it.message}") }
        // 掩码模板（ADR-033 Phase 2）：同源模板之后增量加载；成功则 Rust 侧 use_masked=true
        // 走掩码 NCC 路径，失败（B10）自动回退同源路径，仅 log、不崩溃。
        runCatching {
            val maskedIndexJson = context.assets.open(MASKED_INDEX_ASSET).use { it.bufferedReader().readText() }
            val maskedBinData = context.assets.open(MASKED_BIN_ASSET).use { it.readBytes() }
            val maskedCount = initMaskedTemplates(maskedIndexJson, maskedBinData).toInt()
            Log.i(TAG, "掩码模板加载完成: count=$maskedCount (use_masked=${maskedCount > 0})")
        }.onFailure { Log.w(TAG, "掩码模板加载失败（回退同源路径,B10）: ${it.message}") }
        // 训练闭环附加索引（M3 产物，2026-09-23）：合并语义追加到掩码池；产物缺失 = 正常态。
        runCatching {
            val names = context.assets.list("data")?.toList().orEmpty()
            val version = names
                .filter { it.startsWith(EXTRA_PREFIX) && it.endsWith(".json") }
                .map { it.removePrefix(EXTRA_PREFIX).removeSuffix(".json") }
                .maxOrNull()
            if (version == null) {
                Log.i(TAG, "无附加样本索引产物（训练闭环未产出，正常跳过）")
            } else if (!names.contains("$EXTRA_PREFIX$version.bin")) {
                Log.w(TAG, "附加样本索引缺 bin 配对（半套忽略，不半加载）: version=$version")
            } else {
                val extraIndexJson = context.assets.open("data/$EXTRA_PREFIX$version.json")
                    .use { it.bufferedReader().readText() }
                val extraBinData = context.assets.open("data/$EXTRA_PREFIX$version.bin").use { it.readBytes() }
                val merged = initExtraMaskedTemplates(extraIndexJson, extraBinData).toInt()
                Log.i(TAG, "附加样本索引合并: version=$version 合入=$merged（基础索引不变）")
            }
        }.onFailure { Log.w(TAG, "附加索引加载失败（保持基础索引不变）: ${it.message}") }
        templatesLoaded = true
    }

    private fun isBattleScene(scene: String): Boolean = scene == "battle_4skills" || scene == "battle_7skills"

    /**
     * 阵容 JSON 技能并入横幅闭集（ADR-103 A1）：双方 `*_team` 各槽 `skills`
     * （Rust `lineup_result_to_json` 输出，**字符串数组**）trim 去重入池，
     * 空串与「未收录」回落名不入（非真实候选）。[analyzeLineup] 可能在
     * lineupAssured 前多次产出（部分阵容帧），幂等累积覆盖。
     */
    private fun accumulateLineupSkills(lineup: JSONObject) {
        for (teamKey in arrayOf("my_team", "enemy_team")) {
            val team = lineup.optJSONArray(teamKey) ?: continue
            for (i in 0 until team.length()) {
                val skills = team.optJSONObject(i)?.optJSONArray("skills") ?: continue
                for (k in 0 until skills.length()) {
                    val name = skills.optString(k).trim()
                    if (name.isNotEmpty() && !name.contains("未收录")) bannerSkillPool.add(name)
                }
            }
        }
    }
    private fun isStartupOrBattleScene(scene: String): Boolean = scene == "starter_select" || isBattleScene(scene)
    private fun bitmapToRgba(bitmap: Bitmap): ByteArray = ByteBuffer.allocate(bitmap.byteCount).apply { bitmap.copyPixelsToBuffer(this) }.array()
    private fun outputFile(video: File, partial: Boolean = false): File? {
        val dir = video.parentFile ?: return null
        val base = "analysis_${video.name.substringBeforeLast('.')}"
        return File(dir, if (partial) "$base.partial.json" else "$base.json")
    }

    /**
     * 横幅事件 append（带相邻窗口去重）。
     *
     * 同一横幅在连续多帧会被重复采样（ADR-034 真机观测：毒囊×36、聚能×34、
     * 特性:刺肤连续 4~5 帧重复），若逐帧累加 [banners] 会得到大量同义重复事件，
     * 干扰动作序列与回合推进分析。判据：事件签名（event + side + 关键 detail 字段）
     * 与「上一已接受事件」相同，且时间落在 [BANNER_DEDUP_WINDOW_MS] 窗口内 →
     * 视为同一横幅的持续显示，丢弃该候选。
     *
     * @param banners 结果数组
     * @param candidate 候选事件（含 tMs）
     */
    private fun appendBannerDedup(banners: JSONArray, candidate: JSONObject) {
        val tMs = candidate.optLong("tMs", 0L)
        val sig = bannerSignature(candidate)
        val sameWindow = sig == lastBannerSig && (tMs - lastBannerTMs) in 0..BANNER_DEDUP_WINDOW_MS
        lastBannerSig = sig
        lastBannerTMs = tMs
        if (sameWindow) return
        banners.put(candidate)
    }

    /** 横幅事件语义签名：用于相邻窗口去重，不同事件类型取各自的关键 detail 字段。 */
    private fun bannerSignature(o: JSONObject): String {
        val event = o.optString("event")
        val side = o.optString("side")
        val detail = o.optJSONObject("detail")
        val primary = when (event) {
            "UseSkill" -> detail?.optString("skillName", "") ?: ""
            "Switch" -> detail?.optString("pet", "") ?: ""
            "TraitEffect" -> detail?.optString("traitName", "") ?: ""
            else -> o.optString("raw", "")
        }
        return "$event|$side|$primary"
    }

    fun close() { ocrService.close() }
}
