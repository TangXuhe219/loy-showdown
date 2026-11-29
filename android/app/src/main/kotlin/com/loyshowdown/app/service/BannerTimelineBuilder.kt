package com.loyshowdown.app.service

import android.graphics.Bitmap
import android.util.Log
import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import com.loyshowdown.core.data.service.OcrServiceContract
import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract
import org.json.JSONArray
import org.json.JSONObject

/**
 * 横幅时间线构建器（ADR-031 Phase 3 · 从 OfflineAnalyzer 抽取）。
 *
 * 职责：
 * - 横幅区域 OCR 解析（裁剪 + 门控 + 解析）
 * - 场景过滤（结算/入场）
 * - pet 列表注入
 *
 * ✅ 符合 L2-008（单组件 ≤200 行）、L2-004（纯逻辑可单测）
 */
class BannerTimelineBuilder(
    private val ocrService: OcrServiceContract,
    private val regionLoader: RegionConfigLoaderContract,
    private val bannerParser: BattleBannerParserContract,
    private val blankGate: BannerBlankGate,
    /**
     * 当局技能名闭集来源（ADR-099 闭集对齐 · Android 同构 ADR-103 A1）：每次横幅解析
     * 前惰性取值。null = 无闭集（技能段保持 OCR 原文，行为与 ADR-099 前完全一致）。
     */
    private val skillCandidatesProvider: (() -> List<String>)? = null,
) {
    companion object {
        private const val TAG = "BannerTimelineBuilder"

        /** 入场动画阈值（毫秒），前 10 秒内非对战场景的横幅区文本不落产物。 */
        private const val ENTRY_ANIMATION_THRESHOLD_MS = 10_000L
    }

    /**
     * 解析单帧的横幅事件。
     *
     * @param frame 全帧 Bitmap
     * @param scene 当前稳定场景
     * @param tMs 时间戳
     * @param myPets 我方 pet 列表
     * @param enemyPets 敌方 pet 列表
     * @return 横幅事件 JSONArray（已含 tMs）
     */
    suspend fun parseBannersFromRegion(
        frame: Bitmap, scene: String, tMs: Long,
        myPets: List<BattleBannerParserContract.PetRef> = emptyList(),
        enemyPets: List<BattleBannerParserContract.PetRef> = emptyList(),
    ): JSONArray {
        val banners = JSONArray()
        // 根据场景选择横幅区域 ID
        val (myRegionId, enemyRegionId) = when (scene) {
            "battle_7skills" -> "battle7_ally_skill_banner" to "battle7_enemy_skill_banner"
            else -> "ally_skill_banner" to "enemy_skill_banner"
        }
        // 战斗结果横幅区域 ID
        val resultBannerId = when (scene) {
            "battle_7skills" -> "battle7_result_banner"
            else -> "battle4_result_banner"
        }
        // 从标定加载区域比例坐标
        val regions = regionLoader.loadCalibrationRegions(frame.width, frame.height)
        if (regions == null) {
            Log.w(TAG, "标定加载失败，回退全帧几何关联 tMs=$tMs")
            return fallbackBannerParsing(frame, scene, tMs, myPets, enemyPets)
        }
        val myRegion = regions[myRegionId]
        val enemyRegion = regions[enemyRegionId]
        val resultRegion = regions[resultBannerId]
        if (myRegion == null && enemyRegion == null && resultRegion == null) {
            Log.w(TAG, "横幅区域未找到 my=$myRegionId enemy=$enemyRegionId result=$resultBannerId，回退全帧几何关联")
            return fallbackBannerParsing(frame, scene, tMs, myPets, enemyPets)
        }
        // 逐侧裁剪 + OCR + 解析（技能横幅；ADR-103 A5：多行区域产出全部非噪声行事件）
        myRegion?.let { r ->
            val ocr = ocrRegionText(frame, r.topRatio, r.leftRatio, r.widthRatio, r.heightRatio)
            if (ocr.text.isNotBlank()) {
                parseBannerFromText(ocr.text, tMs, BattleBannerParserContract.Side.MY, ocr.confidence, myPets, enemyPets)
                    .forEach { banners.put(it) }
            }
        }
        enemyRegion?.let { r ->
            val ocr = ocrRegionText(frame, r.topRatio, r.leftRatio, r.widthRatio, r.heightRatio)
            if (ocr.text.isNotBlank()) {
                parseBannerFromText(ocr.text, tMs, BattleBannerParserContract.Side.ENEMY, ocr.confidence, myPets, enemyPets)
                    .forEach { banners.put(it) }
            }
        }
        // 战斗结果横幅
        resultRegion?.let { r ->
            val ocr = ocrRegionText(frame, r.topRatio, r.leftRatio, r.widthRatio, r.heightRatio)
            if (ocr.text.isNotBlank()) {
                banners.put(
                    JSONObject()
                        .put("side", "SYSTEM")
                        .put("event", "ResultBanner")
                        .put("raw", ocr.text)
                        .put("detail", JSONObject().put("raw", ocr.text))
                        .put("tMs", tMs)
                        .apply {
                            if (ocr.confidence != null) put("confidence", ocr.confidence.toDouble())
                            else put("confidence", JSONObject.NULL)
                        }
                )
            }
        }
        return banners
    }

    /**
     * 场景过滤：判断当前帧是否应跳过横幅解析。
     *
     * @return true 表示应跳过
     */
    suspend fun shouldSkipBanner(frame: Bitmap, scene: String, tMs: Long): Boolean {
        // 1. 结算画面检测：aux_2 区域文本含"我方战况"或"敌方战况"
        val regions = regionLoader.loadCalibrationRegions(frame.width, frame.height)
        if (regions != null) {
            val aux2Region = regions["battle_result_aux_2"]
            if (aux2Region != null) {
                val ocr = ocrRegionText(frame, aux2Region.topRatio, aux2Region.leftRatio,
                    aux2Region.widthRatio, aux2Region.heightRatio)
                if (ocr.text.contains("我方战况") || ocr.text.contains("敌方战况")) {
                    Log.d(TAG, "场景过滤：结算画面检测 aux_2='${ocr.text.take(20)}' tMs=$tMs")
                    return true
                }
            }
        }

        // 2. 入场动画检测：前10秒且场景未稳定为对战
        if (tMs < ENTRY_ANIMATION_THRESHOLD_MS && !isStartupOrBattleScene(scene)) {
            Log.d(TAG, "场景过滤：入场动画 tMs=$tMs scene=$scene")
            return true
        }

        return false
    }

    /**
     * 从阵容 JSON 提取 pet 列表。
     */
    fun extractPetRefs(lineup: JSONObject, teamKey: String): List<BattleBannerParserContract.PetRef> {
        val team = lineup.optJSONArray(teamKey) ?: return emptyList()
        return (0 until team.length()).mapNotNull { i ->
            val pet = team.optJSONObject(i) ?: return@mapNotNull null
            val petName = pet.optString("pet_name", "").ifBlank { return@mapNotNull null }
            val displayName = pet.optString("display_name", null)
            BattleBannerParserContract.PetRef(
                petName = petName,
                displayName = displayName,
                formId = pet.optString("form_id", ""),
            )
        }
    }

    /** 区域 OCR 结果：文本 + 逐行置信度均值。 */
    private data class RegionOcr(val text: String, val confidence: Float?)

    /**
     * 裁剪子区域 OCR + 空白门控。
     */
    private suspend fun ocrRegionText(
        bitmap: Bitmap, topRatio: Double, leftRatio: Double,
        widthRatio: Double, heightRatio: Double,
    ): RegionOcr {
        val crop = cropRegion(bitmap, topRatio, leftRatio, widthRatio, heightRatio) ?: return RegionOcr("", null)
        return try {
            // ADR-031 Phase 3：空白门控，跳过空白区域 OCR
            if (blankGate.isBlank(crop)) {
                return RegionOcr("", null)
            }
            val result = ocrService.recognize(crop)
            val conf = result.textBoxes
                .mapNotNull { it.confidence }
                .takeIf { it.isNotEmpty() }
                ?.average()
                ?.toFloat()
            RegionOcr(result.text.trim(), conf)
        } catch (e: Exception) {
            Log.w(TAG, "区域 OCR 失败: ${e.message}")
            RegionOcr("", null)
        } finally {
            if (crop !== bitmap) crop.recycle()
        }
    }

    /**
     * 从裁剪区域 OCR 文本解析横幅事件（ADR-103 A5：`parseAll` 全部非噪声行各自成记录）。
     */
    private fun parseBannerFromText(
        text: String, tMs: Long, side: BattleBannerParserContract.Side, confidence: Float? = null,
        myPets: List<BattleBannerParserContract.PetRef> = emptyList(),
        enemyPets: List<BattleBannerParserContract.PetRef> = emptyList(),
    ): List<JSONObject> {
        if (text.isBlank()) return emptyList()
        val events = bannerParser.parseAll(
            side, text, myPets, enemyPets,
            skillCandidatesProvider?.invoke() ?: emptyList(),
        )
        return events.mapNotNull { event ->
            if (event is BattleBannerParserContract.Unknown && event.droppedAsNoise) return@mapNotNull null
            val detail = JSONObject()
            val petResolved: Boolean
            when (event) {
                is BattleBannerParserContract.Switch -> {
                    detail.put("playerName", event.playerName ?: JSONObject.NULL)
                    detail.put("pet", event.pet?.label ?: JSONObject.NULL)
                    petResolved = event.pet != null
                }
                is BattleBannerParserContract.UseSkill -> {
                    detail.put("pet", event.pet?.label ?: JSONObject.NULL)
                    detail.put("star", event.star ?: JSONObject.NULL)
                    detail.put("skillName", event.skillName ?: JSONObject.NULL)
                    detail.put("isCounter", event.isCounter)
                    petResolved = event.pet != null
                }
                is BattleBannerParserContract.TraitEffect -> {
                    detail.put("traitName", event.traitName ?: JSONObject.NULL)
                    petResolved = false
                }
                is BattleBannerParserContract.Surrendered -> {
                    petResolved = false
                }
                is BattleBannerParserContract.Fainted -> {
                    detail.put("pet", event.pet?.label ?: JSONObject.NULL)
                    detail.put(
                        "magicOwner",
                        event.magicOwner?.name ?: JSONObject.NULL,
                    )
                    detail.put(
                        "magicNoLoss",
                        event.magicNoLoss ?: JSONObject.NULL,
                    )
                    petResolved = event.pet != null
                }
                is BattleBannerParserContract.Unknown -> {
                    detail.put("raw", event.raw)
                    petResolved = false
                }
            }
            JSONObject()
                .put("side", side.name)
                .put("event", event.javaClass.simpleName)
                .put("raw", event.raw)
                .put("detail", detail)
                .put("tMs", tMs)
                .put("petResolved", petResolved)
                .apply {
                    if (confidence != null) put("confidence", confidence.toDouble()) else put("confidence", JSONObject.NULL)
                }
        }
    }

    /**
     * 全帧几何关联回退路径。
     */
    private suspend fun fallbackBannerParsing(
        bitmap: Bitmap, scene: String, tMs: Long,
        myPets: List<BattleBannerParserContract.PetRef> = emptyList(),
        enemyPets: List<BattleBannerParserContract.PetRef> = emptyList(),
    ): JSONArray {
        val banners = JSONArray()
        val ocr = runCatching { ocrService.recognize(bitmap) }.getOrElse { return banners }
        val regionTextsJson = regionLoader.regionTextsFor(
            scene, bitmap.width, bitmap.height, ocr.textBoxes, bitmap
        )
        val obj = JSONObject(regionTextsJson)
        parseBannerFromRegionJson(obj, "my_skill_banner", BattleBannerParserContract.Side.MY, tMs, myPets, enemyPets)
            .forEach { banners.put(it) }
        parseBannerFromRegionJson(obj, "enemy_skill_banner", BattleBannerParserContract.Side.ENEMY, tMs, myPets, enemyPets)
            .forEach { banners.put(it) }
        return banners
    }

    /** 从区域文本 JSON 取横幅原文并解析（ADR-103 A5：多行区域产出全部非噪声行事件）。 */
    private fun parseBannerFromRegionJson(
        obj: JSONObject, key: String,
        side: BattleBannerParserContract.Side, tMs: Long,
        myPets: List<BattleBannerParserContract.PetRef> = emptyList(),
        enemyPets: List<BattleBannerParserContract.PetRef> = emptyList(),
    ): List<JSONObject> {
        val raw = obj.optString(key, "").trim()
        if (raw.isEmpty()) return emptyList()
        return parseBannerFromText(raw, tMs, side, myPets = myPets, enemyPets = enemyPets)
    }

    /**
     * 裁剪 bitmap 子区域。
     */
    private fun cropRegion(
        bitmap: Bitmap, topRatio: Double, leftRatio: Double,
        widthRatio: Double, heightRatio: Double,
    ): Bitmap? {
        val w = bitmap.width
        val h = bitmap.height
        val x = (leftRatio * w).toInt().coerceIn(0, w - 1)
        val y = (topRatio * h).toInt().coerceIn(0, h - 1)
        val cw = (widthRatio * w).toInt().coerceIn(1, w - x)
        val ch = (heightRatio * h).toInt().coerceIn(1, h - y)
        if (cw <= 0 || ch <= 0) return null
        return runCatching { Bitmap.createBitmap(bitmap, x, y, cw, ch) }.getOrNull()
    }

    private fun isStartupOrBattleScene(scene: String): Boolean =
        scene == "starter_select" || scene == "battle_4skills" || scene == "battle_7skills"
}
