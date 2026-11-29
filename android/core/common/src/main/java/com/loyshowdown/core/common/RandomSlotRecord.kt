package com.loyshowdown.core.common

/**
 * 我方随机精灵槽位识别记录（对局内嵌）。
 *
 * 字段语义对齐队伍槽位/阵容码：
 * - [ivHp]~[ivSpeed]：个体值（引擎存储值 0-60，玩家视角 7-10 ×6 换算）
 * - [evAttributes]：加点属性类型（0-5 对应 hp/attack/magicAttack/defense/magicDefense/speed，
 *   最多 3 个，对齐阵容码 DecodedPetInfo.ivAttributes）
 * - [skills]：识别到的技能名（OCR 原始文本）
 *
 * 位于 core:common（零依赖），供 core:data / feature:battle-ui 双向消费（L1-001 合规）。
 * P0a 预拆边界收口（2026-08-26）：从 BattleHistoryRepository 迁出。
 */
data class RandomSlotRecord(
    val slotIndex: Int,
    val petFormId: String? = null,
    val petName: String = "",
    val nature: String? = null,
    val ivHp: Int = 0,
    val ivAttack: Int = 0,
    val ivMagicAttack: Int = 0,
    val ivDefense: Int = 0,
    val ivMagicDefense: Int = 0,
    val ivSpeed: Int = 0,
    val evAttributes: List<Int> = emptyList(),
    val skills: List<String> = emptyList(),
) {
    companion object {
        /** 从 [org.json.JSONObject] 反序列化（兼容 BattleHistoryRepository 读取逻辑）。 */
        fun fromJson(json: org.json.JSONObject): RandomSlotRecord = RandomSlotRecord(
            slotIndex = json.optInt("slot_index", 0),
            petFormId = json.optString("pet_form_id", "").ifEmpty { null },
            petName = json.optString("pet_name", ""),
            nature = json.optString("nature", "").ifEmpty { null },
            ivHp = json.optInt("iv_hp", 0),
            ivAttack = json.optInt("iv_attack", 0),
            ivMagicAttack = json.optInt("iv_magic_attack", 0),
            ivDefense = json.optInt("iv_defense", 0),
            ivMagicDefense = json.optInt("iv_magic_defense", 0),
            ivSpeed = json.optInt("iv_speed", 0),
            evAttributes = json.optJSONArray("ev_attributes")?.let { arr ->
                (0 until arr.length()).mapNotNull { i -> arr.optInt(i).takeIf { it in 0..5 } }
            } ?: emptyList(),
            skills = json.optJSONArray("skills")?.let { arr ->
                (0 until arr.length()).mapNotNull { i -> arr.optString(i, "").takeIf { it.isNotEmpty() } }
            } ?: emptyList(),
        )
    }

    /** 序列化为 [org.json.JSONObject]（兼容 BattleHistoryRepository 写入逻辑）。 */
    fun toJson(): org.json.JSONObject = org.json.JSONObject().apply {
        put("slot_index", slotIndex)
        petFormId?.let { put("pet_form_id", it) }
        if (petName.isNotEmpty()) put("pet_name", petName)
        nature?.let { put("nature", it) }
        put("iv_hp", ivHp)
        put("iv_attack", ivAttack)
        put("iv_magic_attack", ivMagicAttack)
        put("iv_defense", ivDefense)
        put("iv_magic_defense", ivMagicDefense)
        put("iv_speed", ivSpeed)
        if (evAttributes.isNotEmpty()) {
            put("ev_attributes", org.json.JSONArray(evAttributes))
        }
        if (skills.isNotEmpty()) {
            put("skills", org.json.JSONArray(skills))
        }
    }
}
