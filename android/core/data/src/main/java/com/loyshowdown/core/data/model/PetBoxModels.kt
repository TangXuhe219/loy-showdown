package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser

/**
 * 精灵盒子快照模型（ADR-295 `PetBoxSnapshot v1` 端侧解析）。
 *
 * 2026-11-07 从 `feature/tools/viewmodel/PetBoxViewModel.kt` 下沉到 `core/data`（ADR-301）：
 * 「从盒子选择」需要 feature/team 消费同一份模型，跨 feature 共享的数据模型归
 * `core/data`（L1-002 分层 / L2-011 禁止复制）。字段与 Rust Core
 * `protocol_wire::pet_box` 产出的 JSON 一一对应，端上不另算口径（L1-003/L1-016）。
 *
 * ADR-301 扩解析：`base_conf_id`（f15 物种锚，映射图鉴形态的精确锚）、`nature_id`、
 * `blood_id`、`skills[].skill_id`（携带技能的游戏 ID，预填队伍槽位用）——此前端上只
 * 解析展示字段，数值 id 全部丢弃。
 *
 * ✅ 符合 L1-002（跨 feature 模型归 core/data）、L1-019（缺字段一律 null，不填 0）
 */

/** 单维属性（`key` 为契约键；缺值一律 `null`，不填 0）。 */
data class PetBoxStat(
    val key: String,
    val base: Long?,
    val talent: Long?,
    val calc: Long?,
) {
    val label: String
        get() = when (key) {
            "hp" -> "生命"
            "attack" -> "物攻"
            "special_attack" -> "魔攻"
            "defense" -> "物防"
            "special_defense" -> "魔防"
            "speed" -> "速度"
            else -> key
        }
}

/** 一条携带技能（`skills[]` 元素；`slot` = 1..4 槽位，`skillId` = 游戏技能 ID）。 */
data class PetBoxSkillSlot(
    val slot: Int,
    val skillId: Int,
    /** 帧内技能名（可空 = 名字表缺失；展示回退 `#id`）。 */
    val name: String?,
)

/** 一只精灵（展示字段 + 映射/预填所需数值 id 字段）。 */
data class PetBoxPet(
    val gid: String,
    val name: String,
    val formName: String?,
    val nickname: String,
    val level: Int,
    val natureName: String?,
    /** 性格数值 id（ADR-301 扩解析；预填校验用）。 */
    val natureId: Int?,
    val bloodName: String?,
    /** 血脉数值 id（ADR-301 扩解析）。 */
    val bloodId: Int?,
    val traitName: String?,
    /** 游戏侧物种锚（协议 f15，与 `game_base_conf_id` 同 id 空间；映射图鉴的精确锚）。 */
    val baseConfId: Int?,
    val heightCm: Long?,
    val heightPct: Double?,
    val weightG: Long?,
    val weightPct: Double?,
    val voice: Long?,
    val sizeMedal: String?,
    val voiceMedal: String?,
    val shiny: Boolean,
    val colorful: Boolean,
    val obtainedAt: Long?,
    val stats: List<PetBoxStat>,
    /** 携带技能（slot 序；含游戏技能 ID）。 */
    val skillSlots: List<PetBoxSkillSlot>,
    val box: Int?,
    val row: Int?,
    val col: Int?,
) {
    val displayName: String get() = nickname.ifBlank { name }
    /** 头像占位底色用不到真实属性；固定 normal（不猜属性）。 */
    val primaryType: String get() = "normal"

    /** 展示用技能名列表（名字缺失回退 `#id`；PetBoxScreen 详情页消费）。 */
    val skills: List<String>
        get() = skillSlots.map { it.name ?: "#${it.skillId}" }

    fun heightText(): String =
        heightCm?.let { cm -> metric(cm / 100.0, "m") + (heightPct?.let { " · $it%" } ?: "") } ?: "—"

    fun weightText(): String =
        weightG?.let { grams -> metric(grams / 1000.0, "kg") + (weightPct?.let { " · $it%" } ?: "") } ?: "—"

    /** 定点两位小数（固定 Locale.US：避免某些语言把小数点渲染成逗号）。 */
    private fun metric(value: Double, unit: String): String =
        String.format(java.util.Locale.US, "%.2f%s", value, unit)

    fun obtainedText(): String {
        val seconds = obtainedAt ?: return "—"
        if (seconds <= 0) return "—"
        val date = java.util.Date(seconds * 1000)
        return java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.getDefault()).format(date)
    }
}

/** 一个盒子（`slots` 长度 30；`null` = 空槽）。 */
data class PetBoxBox(val no: Int, val slots: List<String?>)

/**
 * 盒子条目 → 本地图鉴形态映射行（ADR-301「从盒子选择」；feature/team 装载、core/ui 渲染）。
 *
 * @param pet 盒子条目（协议直采真实精灵）
 * @param form 映射到的本地图鉴形态；null = 图鉴缺失（UI 置灰不可选，L1-019 不模糊猜测）
 */
data class BoxPickRow(
    val pet: PetBoxPet,
    val form: PetForm?,
)

/** 背包编队（ADR-295 §二·十一；成员顺序 = 协议位次 1..=6）。 */
data class PetBoxBagTeam(val index: Int, val members: List<String>, val marker: Long?)

/** 背包编队信息（`0x0102` 采到后非空）。 */
data class PetBoxBag(
    val activeTeamIndex: Int?,
    val teams: List<PetBoxBagTeam>,
    val unassigned: List<String>,
)

/** 一份完整的 `PetBoxSnapshot v1`（保留原文供上传）。 */
data class PetBoxSnapshot(
    val rawJson: String,
    val capturedAt: String,
    val gameUid: String?,
    val status: String,
    val missing: List<String>,
    /** 槽位引用了本次未采到的精灵的数量。 */
    val slotRefsMissing: Int,
    val pets: List<PetBoxPet>,
    val boxes: List<PetBoxBox>,
    /** 背包编队（旧快照/未采到 = null）。 */
    val bag: PetBoxBag?,
) {
    companion object {
        /** 解析快照 JSON；`schema_version != 1` 或缺关键数组 ⇒ `null`（不猜）。 */
        fun parse(raw: String): PetBoxSnapshot? {
            if (raw.isBlank()) return null
            val root = runCatching { JsonParser.parseString(raw).asJsonObject }.getOrNull() ?: return null
            if (root.longOrNull("schema_version") != 1L) return null
            val petsJson = root.arrayOrNull("pets") ?: return null
            val boxesJson = root.arrayOrNull("boxes") ?: return null
            val positions = mutableMapOf<String, Triple<Int, Int, Int>>()
            val boxes = boxesJson.mapNotNull { element ->
                if (!element.isJsonObject) return@mapNotNull null
                val box = element.asJsonObject
                val no = box.longOrNull("box")?.toInt() ?: return@mapNotNull null
                val slots = box.arrayOrNull("slots")?.map { slot ->
                    if (slot.isJsonNull) null else slot.asString
                } ?: emptyList()
                slots.forEachIndexed { index, gid ->
                    if (gid != null) {
                        positions.putIfAbsent(gid, Triple(no, index / 6 + 1, index % 6 + 1))
                    }
                }
                PetBoxBox(no = no, slots = slots)
            }
            val pets = petsJson.mapNotNull { element ->
                if (!element.isJsonObject) return@mapNotNull null
                val pet = element.asJsonObject
                val gid = pet.stringOrNull("gid") ?: return@mapNotNull null
                val position = positions[gid]
                PetBoxPet(
                    gid = gid,
                    name = pet.stringOrNull("name") ?: "未知精灵",
                    formName = pet.stringOrNull("form_name"),
                    nickname = pet.stringOrNull("nickname").orEmpty(),
                    level = pet.longOrNull("level")?.toInt() ?: 0,
                    natureName = pet.stringOrNull("nature_name"),
                    natureId = pet.longOrNull("nature_id")?.toInt(),
                    bloodName = pet.stringOrNull("blood_name"),
                    bloodId = pet.longOrNull("blood_id")?.toInt(),
                    traitName = pet.stringOrNull("trait_name"),
                    baseConfId = pet.longOrNull("base_conf_id")?.toInt(),
                    heightCm = pet.longOrNull("height_cm"),
                    heightPct = pet.doubleOrNull("height_pct"),
                    weightG = pet.longOrNull("weight_g"),
                    weightPct = pet.doubleOrNull("weight_pct"),
                    voice = pet.longOrNull("voice"),
                    sizeMedal = pet.stringOrNull("size_medal"),
                    voiceMedal = pet.stringOrNull("voice_medal"),
                    shiny = pet.boolOrNull("is_shiny") ?: false,
                    colorful = pet.boolOrNull("is_colorful") ?: false,
                    obtainedAt = pet.longOrNull("obtained_at"),
                    stats = pet.arrayOrNull("stats")?.mapNotNull { stat ->
                        if (!stat.isJsonObject) return@mapNotNull null
                        val obj = stat.asJsonObject
                        PetBoxStat(
                            key = obj.stringOrNull("key") ?: return@mapNotNull null,
                            base = obj.longOrNull("base"),
                            talent = obj.longOrNull("talent"),
                            calc = obj.longOrNull("calc"),
                        )
                    } ?: emptyList(),
                    skillSlots = pet.arrayOrNull("skills")?.mapNotNull { skill ->
                        if (!skill.isJsonObject) return@mapNotNull null
                        val obj = skill.asJsonObject
                        PetBoxSkillSlot(
                            slot = obj.longOrNull("slot")?.toInt() ?: return@mapNotNull null,
                            skillId = obj.longOrNull("skill_id")?.toInt() ?: return@mapNotNull null,
                            name = obj.stringOrNull("name"),
                        )
                    } ?: emptyList(),
                    box = position?.first,
                    row = position?.second,
                    col = position?.third,
                )
            }
            val completeness = root.getAsJsonObject("completeness")
            val bag = root.getAsJsonObject("bag")?.takeIf { it.entrySet().isNotEmpty() }?.let { bagJson ->
                val teams = bagJson.arrayOrNull("teams")?.mapNotNull { team ->
                    if (!team.isJsonObject) return@mapNotNull null
                    val obj = team.asJsonObject
                    PetBoxBagTeam(
                        index = obj.longOrNull("index")?.toInt() ?: return@mapNotNull null,
                        members = obj.arrayOrNull("members")?.mapNotNull {
                            if (it.isJsonNull) null else it.asString
                        } ?: emptyList(),
                        marker = obj.longOrNull("marker"),
                    )
                } ?: emptyList()
                if (teams.isEmpty()) {
                    null
                } else {
                    PetBoxBag(
                        activeTeamIndex = bagJson.longOrNull("active_team_index")?.toInt(),
                        teams = teams,
                        unassigned = bagJson.arrayOrNull("unassigned")?.mapNotNull {
                            if (it.isJsonNull) null else it.asString
                        } ?: emptyList(),
                    )
                }
            }
            return PetBoxSnapshot(
                rawJson = raw,
                capturedAt = root.stringOrNull("captured_at").orEmpty(),
                gameUid = root.getAsJsonObject("game")?.stringOrNull("uid"),
                status = completeness?.stringOrNull("status") ?: "partial",
                missing = completeness?.arrayOrNull("missing")?.mapNotNull {
                    if (it.isJsonNull) null else it.asString
                } ?: emptyList(),
                slotRefsMissing = completeness?.longOrNull("slot_refs_missing")?.toInt() ?: 0,
                pets = pets,
                boxes = boxes,
                bag = bag,
            )
        }
    }
}

// ---- Gson 取值助手（缺字段 / null 一律 `null`，不填 0——L1-019）----

private fun JsonObject.stringOrNull(key: String): String? = try {
    get(key)?.takeIf { !it.isJsonNull }?.asString
} catch (_: Throwable) {
    null
}

private fun JsonObject.longOrNull(key: String): Long? = try {
    get(key)?.takeIf { !it.isJsonNull }?.asLong
} catch (_: Throwable) {
    null
}

private fun JsonObject.doubleOrNull(key: String): Double? = try {
    get(key)?.takeIf { !it.isJsonNull }?.asDouble
} catch (_: Throwable) {
    null
}

private fun JsonObject.boolOrNull(key: String): Boolean? = try {
    get(key)?.takeIf { !it.isJsonNull }?.asBoolean
} catch (_: Throwable) {
    null
}

private fun JsonObject.arrayOrNull(key: String): JsonArray? =
    try {
        get(key)?.takeIf { it.isJsonArray }?.asJsonArray
    } catch (_: Throwable) {
        null
    }
