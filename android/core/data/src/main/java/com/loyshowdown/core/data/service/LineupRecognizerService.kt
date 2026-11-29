package com.loyshowdown.core.data.service

import android.app.Application
import android.graphics.Bitmap
import android.util.Log
import com.loyshowdown.core.data.constants.SkillNameFixes
import com.loyshowdown.core.data.model.LineupRecognizerResult
import com.loyshowdown.core.data.model.NatureModifier
import com.loyshowdown.core.data.model.RecognizedBloodline
import com.loyshowdown.core.data.model.RecognizedForm
import com.loyshowdown.core.data.model.RecognizedIvs
import com.loyshowdown.core.data.model.RecognizedNature
import com.loyshowdown.core.data.model.RecognizedPetSlot
import com.loyshowdown.core.data.model.RecognizedResonanceMagic
import com.loyshowdown.core.data.model.RecognizedSkill
import com.loyshowdown.core.data.model.StatType
import com.loyshowdown.core.data.model.natureOptions
import java.nio.ByteBuffer
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.FfiLineupException
import uniffi.loy_showdown_ffi.FfiLineupRecognizer
import uniffi.loy_showdown_ffi.FfiLineupScanInput
import uniffi.loy_showdown_ffi.FfiOcrTextBox

/**
 * 阵容分享卡片识别服务（P0-4 阶段四 · core:data）。
 *
 * # 职责
 * 消费 Rust Core `FfiLineupRecognizer`（阶段三落地）的 Android 侧编排层：
 * 1. 从 assets 读取 7 个特征 JSON（宠物/技能/性格/共鸣魔法目录 + 立绘/血脉/技能图标 pHash 特征库）；
 * 2. 其中 `pets.json`（家族嵌套）展平、`skills.json`（字段名不匹配）映射、`natures` 由 Kotlin
 *    `natureOptions` 构造——其余 4 个特征库直接透传（与 Rust serde 字段一致）；
 * 3. 构造一次性注入全部 7 个 JSON 的 `FfiLineupRecognizer`（惰性 + 幂等）；
 * 4. 每次识别仅传最小输入（整图 RGBA + OCR 文字块），Rust 侧做卡片/区域识别。
 *
 * # 与 Flutter 参考端关系
 * 参考端 `LineupImageRecognizer` 的「名称锚点反推卡片区域 → 子区域识别」管线已在 Rust Core
 * 重建（stage 三），本服务不复制该逻辑（L1-016：业务规则单一实现收敛至 Rust Core）。
 *
 * # 边界与例外
 * - 任一 assets 缺失 / JSON 解析失败 / 引擎构造失败 → 返回 `overall_status="failed"` 兜底结果
 *   （双保险，不阻塞 UI），并写日志。
 * - 识别在 [Dispatchers.Default] 执行（L2-017：UniFFI 调用非阻塞、禁止占用主线程）。
 *
 * ✅ 符合 L1-012（跨语言边界收敛至 core:data）、L1-013（前端不直接触库，统一经 Rust Core）、
 *        L2-017（非阻塞协程）、L2-004（纯数据模型可单测）、F4（工具=结构化输出）
 */
@Singleton
class LineupRecognizerService @Inject constructor(
    private val application: Application,
) {

    companion object {
        private const val TAG = "LineupRecognizer"

        // assets/seed_data 下的特征 JSON（均由 app build.gradle `assets.srcDir("../../assets")` 打包）
        private const val PETS_ASSET = "seed_data/pets.json"
        private const val SKILLS_ASSET = "seed_data/skills.json"
        private const val RESONANCE_ASSET = "seed_data/resonance_magics.json"
        private const val SPRITE_PHASH_ASSET = "seed_data/sprite_phash.json"
        private const val BLOODLINE_PHASH_ASSET = "seed_data/bloodline_phash.json"
        private const val SKILL_ICON_PHASH_ASSET = "seed_data/skill_icon_phash.json"
    }

    /** Rust 识别引擎（惰性创建；native 对象，App 生命周期内不复用销毁）。 */
    @Volatile
    private var engine: FfiLineupRecognizer? = null

    /** 初始化是否已尝试（无论成败，避免失败后反复重试拖慢后续扫描）。 */
    @Volatile
    private var initAttempted = false

    private val initMutex = Mutex()

    /**
     * 预初始化引擎（幂等）。
     *
     * 可由调用方在用户进入扫描页时提前触发（与 OCR 并行预热）；失败仅记录，
     * 后续 [recognize] 会返回 `failed` 兜底结果，不抛出中断 UI。
     */
    suspend fun initialize() {
        ensureEngine()
    }

    /**
     * 执行阵容卡片识别。
     *
     * @param bitmap 整图（相册选图 / 拍照所得）
     * @param ocrBlocks 全图 ML Kit 中文 OCR 文字块（阶段二产出，[OcrServiceContract.recognize]）
     * @return [LineupRecognizerResult] 识别结果；引擎未就绪/识别失败时返回 `failed` 兜底
     */
    suspend fun recognize(
        bitmap: Bitmap,
        ocrBlocks: List<OcrServiceContract.OcrTextBox>,
    ): LineupRecognizerResult {
        val eng = ensureEngine() ?: return failedResult("阵容识别引擎未就绪（特征JSON缺失或解析失败）")
        return withContext(Dispatchers.Default) {
            try {
                val rgba = bitmapToRgba(bitmap)
                val input = FfiLineupScanInput(
                    imageWidth = bitmap.width.toUInt(),
                    imageHeight = bitmap.height.toUInt(),
                    imageRgba = rgba,
                    ocrBlocks = ocrBlocks.map { it.toFfi() },
                )
                parseResult(eng.recognize(input))
            } catch (e: Exception) {
                Log.e(TAG, "阵容识别异常: ${e.message}")
                failedResult("阵容识别异常: ${e.message}")
            }
        }
    }

    /**
     * 惰性创建 Rust 引擎（双重检查锁）。
     *
     * 构建 7 个特征 JSON（含 assets 读取 + 3 个目录转换），任一失败则返回 null，
     * 由调用方走 `failed` 兜底。线程安全：并发调用仅构造成功率。
     */
    private suspend fun ensureEngine(): FfiLineupRecognizer? {
        engine?.let { return it }
        if (initAttempted) return null
        initMutex.withLock {
            engine?.let { return it }
            if (initAttempted) return null
            initAttempted = true
            return try {
                val petsJson = buildPetsCatalog()
                val skillsJson = buildSkillsCatalog()
                val naturesJson = buildNaturesCatalog()
                val resonanceJson = readAsset(RESONANCE_ASSET)
                val spritePhashJson = readAsset(SPRITE_PHASH_ASSET)
                val bloodlinePhashJson = readAsset(BLOODLINE_PHASH_ASSET)
                val skillIconPhashJson = readAsset(SKILL_ICON_PHASH_ASSET)
                FfiLineupRecognizer(
                    petsJson = petsJson,
                    skillsJson = skillsJson,
                    naturesJson = naturesJson,
                    resonanceJson = resonanceJson,
                    spritePhashJson = spritePhashJson,
                    bloodlinePhashJson = bloodlinePhashJson,
                    skillIconPhashJson = skillIconPhashJson,
                ).also { engine = it }
            } catch (e: Exception) {
                Log.e(TAG, "阵容识别引擎初始化失败: ${e.message}", e)
                null
            }
        }
    }

    // ── 目录 JSON 构建（3 个需转换，其余透传） ──

    /**
     * 读取 assets/seed_data/ 下任意文本资源。
     */
    private fun readAsset(path: String): String {
        return application.assets.open(path).use { it.bufferedReader().readText() }
    }

    /**
     * `pets.json` 家族嵌套 → Rust `PetCatalog` 扁平条目。
     *
     * 源：`[{id, name, family_id, forms:[{id, form_uid, pet_name, form_name, form_type,
     *      primary_type, secondary_type, ...}]}]`；每个 family 的 `forms` 数组展平为一条
     * `{pet_name, form_name, form_type, primary_type, secondary_type}`。
     */
    private fun buildPetsCatalog(): String {
        val root = JSONArray(readAsset(PETS_ASSET))
        val pets = JSONArray()
        for (i in 0 until root.length()) {
            val family = root.getJSONObject(i)
            val forms = family.optJSONArray("forms") ?: continue
            for (j in 0 until forms.length()) {
                val form = forms.getJSONObject(j)
                pets.put(
                    JSONObject()
                        .put("pet_name", form.optString("pet_name", ""))
                        .put("form_name", form.optString("form_name", ""))
                        .put("form_type", form.optString("form_type", "default"))
                        .put("primary_type", form.optString("primary_type", ""))
                        .apply {
                            val secondary = form.optString("secondary_type", "")
                            if (secondary.isNotEmpty()) put("secondary_type", secondary)
                        },
                )
            }
        }
        return JSONObject().put("pets", pets).toString()
    }

    /**
     * `skills.json` 字段映射 → Rust `SkillCatalog`。
     *
     * 源字段为 `{id, game_skill_id, skill_uid, name, type, category, ...}`；
     * Rust serde 需要 `{skill_uid, skill_name, element_type}`，故 `name→skill_name`、`type→element_type`。
     */
    private fun buildSkillsCatalog(): String {
        val root = JSONObject(readAsset(SKILLS_ASSET)).optJSONArray("skills") ?: JSONArray()
        val skills = JSONArray()
        for (i in 0 until root.length()) {
            val s = root.getJSONObject(i)
            val sid = s.optInt("id", 0)
            skills.put(
                JSONObject()
                    .put("skill_uid", s.optString("skill_uid", ""))
                    // 2026-11-20：图鉴旧名（7130330=虫蛊）不得进 Rust 名字面；按 id 正名。
                    .put("skill_name", SkillNameFixes.canonical(sid, s.optString("name", "")))
                    .apply {
                        val element = s.optString("type", "")
                        if (element.isNotEmpty()) put("element_type", element)
                    },
            )
        }
        return JSONObject().put("skills", skills).toString()
    }

    /**
     * 从 Kotlin `natureOptions`（30 个，跨端契约）构造 `natures.json`（Rust `NatureCatalog`）。
     *
     * 源：`NatureOption(name, NatureModifier(increasedStat, decreasedStat))`；`name` 为带修正后缀的
     * 全名（如「聪明 魔攻+ 物攻-」）。Rust serde 需要 `{name, modifier}`，且 `name` 仅用于
     * OCR 区域文本命中（`text.contains(name)`），故：
     * - `name` 取**基础名**（空格前第一个 token，如「聪明」），与卡片 OCR 短名一致；
     * - `modifier` 由增减属性拼为中文串（如「魔攻+ 物攻-」）。
     */
    private fun buildNaturesCatalog(): String {
        val natures = JSONArray()
        natureOptions.forEach { option ->
            natures.put(
                JSONObject()
                    .put("name", option.name.substringBefore(' '))
                    .put("modifier", modifierToZh(option.modifier)),
            )
        }
        return JSONObject().put("natures", natures).toString()
    }

    /** 属性枚举 → 中文名（用于性格 modifier 展示串）。 */
    private fun StatType.zhName(): String = when (this) {
        StatType.hp -> "生命"
        StatType.attack -> "物攻"
        StatType.magicAttack -> "魔攻"
        StatType.defense -> "物防"
        StatType.magicDefense -> "魔防"
        StatType.speed -> "速度"
    }

    /** 性格修正 → 「提升+ 降低-」中文串（如「魔攻+ 物攻-」）。 */
    private fun modifierToZh(modifier: NatureModifier): String {
        val inc = modifier.increasedStat?.zhName() ?: ""
        val dec = modifier.decreasedStat?.zhName() ?: ""
        return buildString {
            if (inc.isNotEmpty()) append("$inc+")
            if (dec.isNotEmpty()) {
                if (inc.isNotEmpty()) append(" ")
                append("$dec-")
            }
        }.trim()
    }

    // ── 输入 / 输出转换 ──

    /** Bitmap（整图）→ RGBA8888 原始字节数组（长度恒为 width*height*4）。 */
    private fun bitmapToRgba(bitmap: Bitmap): ByteArray {
        val buffer = ByteBuffer.allocate(bitmap.byteCount)
        bitmap.copyPixelsToBuffer(buffer)
        return buffer.array()
    }

    /** `OcrServiceContract.OcrTextBox` → Rust `FfiOcrTextBox`（bounding box 用整图像素坐标）。 */
    private fun OcrServiceContract.OcrTextBox.toFfi(): FfiOcrTextBox = FfiOcrTextBox(
        text = text,
        left = box.left.toDouble(),
        top = box.top.toDouble(),
        width = box.width().toDouble(),
        height = box.height().toDouble(),
        confidence = confidence?.toDouble(),
    )

    /** Rust `recognize()` 返回 JSON → [LineupRecognizerResult]。 */
    private fun parseResult(json: String): LineupRecognizerResult {
        return try {
            val root = JSONObject(json)
            val slotsArr = root.optJSONArray("slots") ?: JSONArray()
            val slots = (0 until slotsArr.length()).map { i -> slotsArr.getJSONObject(i).toSlot() }
            LineupRecognizerResult(
                teamName = root.optString("team_name").takeIf { it.isNotBlank() },
                resonanceMagic = root.optJSONObject("resonance_magic")?.toResonance(),
                slots = slots,
                overallStatus = root.optString("overall_status", "failed"),
                warnings = root.optStringArray("warnings"),
            )
        } catch (e: Exception) {
            Log.e(TAG, "阵容识别结果解析失败: ${e.message}")
            failedResult("识别结果解析失败: ${e.message}")
        }
    }

    private fun JSONObject.toSlot(): RecognizedPetSlot {
        val skillsArr = optJSONArray("skills") ?: JSONArray()
        val skills = (0 until skillsArr.length()).map { i ->
            val s = skillsArr.getJSONObject(i)
            RecognizedSkill(
                slotIndex = s.optInt("slot_index", i),
                recognizedName = s.optString("recognized_name").takeIf { it.isNotBlank() },
                matchConfidence = s.optDouble("match_confidence", 0.0),
            )
        }
        val ivsObj = optJSONObject("ivs")?.let {
            RecognizedIvs(
                hp = it.optInt("hp", 0),
                attack = it.optInt("attack", 0),
                magicAttack = it.optInt("magic_attack", 0),
                defense = it.optInt("defense", 0),
                magicDefense = it.optInt("magic_defense", 0),
                speed = it.optInt("speed", 0),
            )
        }
        return RecognizedPetSlot(
            slotIndex = optInt("slot_index", 0),
            recognizedPetName = optString("recognized_pet_name").takeIf { it.isNotBlank() },
            form = optJSONObject("form")?.let {
                RecognizedForm(
                    petName = it.optString("pet_name", ""),
                    formName = it.optString("form_name", ""),
                    formType = it.optString("form_type", "default"),
                    primaryType = it.optString("primary_type", ""),
                    secondaryType = it.optString("secondary_type").takeIf { s -> s.isNotBlank() },
                )
            },
            formMatchConfidence = optDouble("form_match_confidence", 0.0),
            nature = optJSONObject("nature")?.let {
                RecognizedNature(
                    name = it.optString("name", ""),
                    modifier = it.optString("modifier").takeIf { m -> m.isNotBlank() },
                )
            },
            ivs = ivsObj,
            bloodline = optJSONObject("bloodline")?.let {
                RecognizedBloodline(
                    label = it.optString("label", ""),
                    elementType = it.optString("element_type").takeIf { s -> s.isNotBlank() },
                    bloodlineType = it.optString("bloodline_type").takeIf { s -> s.isNotBlank() },
                )
            },
            skills = skills,
            types = optStringArray("types"),
            status = optString("status", "failed"),
            warnings = optStringArray("warnings"),
        )
    }

    private fun JSONObject.toResonance(): RecognizedResonanceMagic = RecognizedResonanceMagic(
        name = optString("name", ""),
        itemId = if (has("item_id") && !isNull("item_id")) optLong("item_id") else null,
        playerMagicId = if (has("player_magic_id") && !isNull("player_magic_id")) optLong("player_magic_id") else null,
        skillId = if (has("skill_id") && !isNull("skill_id")) optLong("skill_id") else null,
    )

    /** 读取可选字符串数组（`types` / `warnings`），未命中返回空列表。 */
    private fun JSONObject.optStringArray(key: String): List<String> {
        val arr = optJSONArray(key) ?: return emptyList()
        return (0 until arr.length()).map { arr.optString(it) }
    }

    /** 构造 `failed` 兜底结果（双保险，不中断 UI）。 */
    private fun failedResult(message: String): LineupRecognizerResult = LineupRecognizerResult(
        overallStatus = "failed",
        slots = emptyList(),
        warnings = listOf(message),
    )
}
