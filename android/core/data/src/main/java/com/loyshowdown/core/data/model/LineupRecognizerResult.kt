package com.loyshowdown.core.data.model

import org.json.JSONArray
import org.json.JSONObject

/**
 * 阵容分享卡片识别结果（跨模块共享契约，P0-4 阶段四）。
 *
 * 对应 Rust `lineup_recognizer::LineupScanResult` 序列化 JSON 的 Kotlin 侧反序列化模型。
 * 字段为**纯数据、不可变**（`val`），无副作用，可脱离平台单测。
 *
 * # 字段来源
 * Rust 侧 `recognize()` 输出的 JSON，字段名与下方 [fromJson] 一一对应：
 * - 顶层：`team_name` / `resonance_magic` / `slots[6]` / `overall_status` / `warnings`
 * - 槽位：`slot_index` / `recognized_pet_name` / `form` / `form_match_confidence` /
 *   `nature` / `ivs` / `bloodline` / `skills[4]` / `types` / `status` / `warnings`
 *
 * # 序列化
 * [toJson] 为 [fromJson] 的逆操作，产出的 JSON 字段与 Rust 侧契约一致；
 * 用于扫码链路（`wire_flow`）将识别结果经导航参数传递至结果页（`result_screen`）。
 *
 * # 与参考端关系
 * 目标是对齐 Flutter `RecognizedLineup` / `RecognizedPetSlot`，但 Android 侧由
 * `LineupRecognizerService` 直接消费 Rust Core 识别结果，不再复制一份 Flutter 模型。
 *
 * ✅ 符合 L1-016（业务规则单一实现收敛至 Rust Core）、L2-004（纯数据可单测）、
 *        F4（工具=结构化输出，跨语言契约收敛至 core:data）
 */
data class LineupRecognizerResult(
    /** 队伍名称（右侧信息区顶部 OCR；可为空）。 */
    val teamName: String? = null,
    /** 共鸣魔法（OCR 文本命中目录；可为空）。 */
    val resonanceMagic: RecognizedResonanceMagic? = null,
    /** 6 个槽位（识别不足时以 `failed` 空槽补齐）。 */
    val slots: List<RecognizedPetSlot> = emptyList(),
    /** 整体状态：`recognized` / `partial` / `failed`。 */
    val overallStatus: String = "failed",
    /** 全局警告。 */
    val warnings: List<String> = emptyList(),
) {

    /**
     * 序列化为 JSON 字符串（字段与 Rust 侧契约、[fromJson] 严格互逆）。
     */
    fun toJson(): String = JSONObject()
        .put("team_name", teamName)
        .put("resonance_magic", resonanceMagic?.toJson() ?: JSONObject.NULL)
        .put("slots", JSONArray().apply { slots.forEach { put(it.toJson()) } })
        .put("overall_status", overallStatus)
        .put("warnings", JSONArray().apply { warnings.forEach { put(it) } })
        .toString()

    companion object {

        /**
         * 从 Rust `recognize()` 输出 / [toJson] 产出的 JSON 反序列化。
         *
         * 解析失败返回 null（由调用方决定兜底），保证跨端契约健壮性。
         */
        fun fromJson(json: String): LineupRecognizerResult? {
            return try {
                val root = JSONObject(json)
                val slotsArr = root.optJSONArray("slots") ?: JSONArray()
                val slots = (0 until slotsArr.length()).map { slotsArr.getJSONObject(it).toSlot() }
                LineupRecognizerResult(
                    teamName = root.optString("team_name").takeIf { it.isNotBlank() },
                    resonanceMagic = root.optJSONObject("resonance_magic")?.toResonance(),
                    slots = slots,
                    overallStatus = root.optString("overall_status", "failed"),
                    warnings = root.optStringArray("warnings"),
                )
            } catch (e: Exception) {
                null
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
    }
}

/**
 * 共鸣魔法（对齐 Rust `RecognizedResonanceMagic`）。
 */
data class RecognizedResonanceMagic(
    val name: String,
    val itemId: Long? = null,
    val playerMagicId: Long? = null,
    val skillId: Long? = null,
) {
    internal fun toJson(): JSONObject = JSONObject()
        .put("name", name)
        .put("item_id", itemId)
        .put("player_magic_id", playerMagicId)
        .put("skill_id", skillId)
}

/**
 * 识别到的精灵槽位（对齐 Rust `RecognizedPetSlot`）。
 */
data class RecognizedPetSlot(
    val slotIndex: Int,
    /** 识别到的精灵名（名称锚点 / 立绘 pHash）。 */
    val recognizedPetName: String? = null,
    /** 形态（pet_name + form_name + 类型 + 主/副属性）。 */
    val form: RecognizedForm? = null,
    /** 形态匹配置信度（0..1）。 */
    val formMatchConfidence: Double = 0.0,
    val nature: RecognizedNature? = null,
    val ivs: RecognizedIvs? = null,
    val bloodline: RecognizedBloodline? = null,
    /** 4 个技能槽。 */
    val skills: List<RecognizedSkill> = emptyList(),
    /** 属性列表（主/副，来自形态目录）。 */
    val types: List<String> = emptyList(),
    /** 槽位状态：`recognized` / `partial` / `failed`。 */
    val status: String = "failed",
    val warnings: List<String> = emptyList(),
) {
    internal fun toJson(): JSONObject = JSONObject()
        .put("slot_index", slotIndex)
        .put("recognized_pet_name", recognizedPetName)
        .put("form", form?.toJson() ?: JSONObject.NULL)
        .put("form_match_confidence", formMatchConfidence)
        .put("nature", nature?.toJson() ?: JSONObject.NULL)
        .put("ivs", ivs?.toJson() ?: JSONObject.NULL)
        .put("bloodline", bloodline?.toJson() ?: JSONObject.NULL)
        .put("skills", JSONArray().apply { skills.forEach { put(it.toJson()) } })
        .put("types", JSONArray().apply { types.forEach { put(it) } })
        .put("status", status)
        .put("warnings", JSONArray().apply { warnings.forEach { put(it) } })
}

/**
 * 形态（含展示用属性）。
 */
data class RecognizedForm(
    val petName: String,
    val formName: String,
    val formType: String,
    val primaryType: String,
    val secondaryType: String? = null,
) {
    internal fun toJson(): JSONObject = JSONObject()
        .put("pet_name", petName)
        .put("form_name", formName)
        .put("form_type", formType)
        .put("primary_type", primaryType)
        .put("secondary_type", secondaryType)
}

/**
 * 性格。
 */
data class RecognizedNature(
    val name: String,
    val modifier: String? = null,
) {
    internal fun toJson(): JSONObject = JSONObject()
        .put("name", name)
        .put("modifier", modifier)
}

/**
 * 个体值（六维）。
 */
data class RecognizedIvs(
    val hp: Int = 0,
    val attack: Int = 0,
    val magicAttack: Int = 0,
    val defense: Int = 0,
    val magicDefense: Int = 0,
    val speed: Int = 0,
) {
    internal fun toJson(): JSONObject = JSONObject()
        .put("hp", hp)
        .put("attack", attack)
        .put("magic_attack", magicAttack)
        .put("defense", defense)
        .put("magic_defense", magicDefense)
        .put("speed", speed)
}

/**
 * 血脉。
 */
data class RecognizedBloodline(
    val label: String,
    val elementType: String? = null,
    val bloodlineType: String? = null,
) {
    internal fun toJson(): JSONObject = JSONObject()
        .put("label", label)
        .put("element_type", elementType)
        .put("bloodline_type", bloodlineType)
}

/**
 * 技能槽。
 */
data class RecognizedSkill(
    val slotIndex: Int,
    val recognizedName: String? = null,
    val matchConfidence: Double = 0.0,
) {
    internal fun toJson(): JSONObject = JSONObject()
        .put("slot_index", slotIndex)
        .put("recognized_name", recognizedName)
        .put("match_confidence", matchConfidence)
}
