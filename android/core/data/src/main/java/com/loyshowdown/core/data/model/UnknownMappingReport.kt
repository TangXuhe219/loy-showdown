package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 未知映射上报数据模型（客户端 → 服务端）。
 *
 * 对应服务端 `unknown_mapping_reports` 表的插入字段。
 *
 * **两种上报场景**：
 * 1. **未知映射**（mappedSkillName == null）：本地无 game_id → skill_uid 映射
 * 2. **错误映射**（mappedSkillName != null）：本地有映射但指向错误技能
 *
 * ✅ 符合 L1-004（纯数据模型，不可变，无依赖）
 */
data class UnknownMappingReport(
    /** 映射类型（skill / pet）。 */
    val type: UnknownMappingType,
    /** 阵容码中的游戏 ID（game_skill_id 或 game_base_conf_id）。 */
    val gameId: Int,
    /** 期望的技能名（从阵容码备注解析）。type == skill 时必填。 */
    val skillName: String?,
    /** 当前错误映射到的技能名（null=未知映射，非空=错误映射）。 */
    val mappedSkillName: String?,
    /** 精灵名（备注解析，技能和精灵修复时均可能携带）。 */
    val petName: String?,
    /** 精灵图鉴号（精灵修复时，若本地按名兜底命中则携带）。 */
    val pokedexNo: Int?,
    /** 上报来源（默认 'lineup_code'）。 */
    val source: String = "lineup_code",
    /** 上报者账号 ID（可空，匿名上报时为 null）。 */
    val reporterAccountId: String?,
    /** 客户端版本。 */
    val clientVersion: String?,
    /** 阵容码哈希。 */
    val lineupHash: String?,
    /**
     * ADR-066 D5 上报分类（缺省 null = 旧语义 unknown，服务端向后兼容）：
     * `wrong_target` = 命中目标名与备注名不符且备注名在本地库存在另一个目标（错配候选）；
     * `name_stale` = 备注名在本地库不存在 ⇒ 判「本地名过时 / 游戏改名」，**只留线索不动映射**
     * （消灭改名场景的假「错误映射」噪音）。
     */
    val reportKind: String? = null,
    /** ADR-066 D5：命中目标的权威库业务键 uid（改名识别的关键证据：uid 稳定、名字可变）。 */
    val mappedUid: String? = null,
) {
    /** 是否为错误映射场景（mappedSkillName 非空）。 */
    val isWrongMapping: Boolean get() = !mappedSkillName.isNullOrEmpty()

    /** 本地去重键。 */
    val dedupKey: String get() {
        val name = if (type == UnknownMappingType.SKILL) skillName else petName
        return "${type.name}:$gameId:${name ?: ""}:${mappedSkillName ?: ""}"
    }

    /** 序列化为 JSON（Gson JsonObject，供 Retrofit @Body 直接使用）。 */
    fun toJson(): JsonObject = JsonObject().apply {
        addProperty("type", type.jsonValue)
        addProperty("game_id", gameId)
        skillName?.let { addProperty("skill_name", it) }
        mappedSkillName?.let { addProperty("mapped_skill_name", it) }
        petName?.let { addProperty("pet_name", it) }
        pokedexNo?.let { addProperty("pokedex_no", it) }
        addProperty("source", source)
        reporterAccountId?.let { addProperty("reporter_account_id", it) }
        clientVersion?.let { addProperty("client_version", it) }
        lineupHash?.let { addProperty("lineup_hash", it) }
        // ADR-066 D5：上报分类与命中目标 uid（旧服务端原样落库，无契约破坏）
        reportKind?.let { addProperty("report_kind", it) }
        mappedUid?.let { addProperty("mapped_uid", it) }
    }
}

/** 未知映射类型。 */
enum class UnknownMappingType(val jsonValue: String) {
    SKILL("skill"),
    PET("pet"),
}