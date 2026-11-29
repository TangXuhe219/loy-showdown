package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 精灵使用率条目（对齐 Flutter PetUsageEntry）。
 * 数据源 GET /analytics/pets → {"entries": [...]}。
 */
data class PetUsageEntry(
    val petName: String,
    val usageCount: Int,
    val winCount: Int,
    val lossCount: Int,
    val winRate: Double,
    val totalMatches: Int,
    /**
     * 分享来源使用次数（分享数据 8:2 加权标注「含分享N」用；0 = 无分享样本）。
     * 旧版服务端缺该字段 → 0（向后兼容，对齐 Flutter fromJson 默认值）。
     */
    val shareUsageCount: Int = 0,
    /**
     * 服务端加权使用率（0.8 对战 + 0.2 分享，0-1；null = 旧版服务端缺字段，
     * 展示回退 usageCount / totalMatches 对战口径，对齐 Flutter _displayUsageRate）。
     */
    val weightedUsageRate: Double? = null,
    /**
     * ADR-176 玩家口径：窗口内携带过该精灵的去重账号数（每账号每窗口 1 票）。
     * 缺省 0 = 旧版服务端（未归一）；消费方须结合 [sampleSufficient] 判断是否可展示排名。
     */
    val uniqueUsers: Int = 0,
    /** ADR-176：窗口内活跃账号数（玩家口径分母）。 */
    val activeUsers: Int = 0,
    /** ADR-176：玩家普及率 0-1；null = 旧版服务端缺字段 / 分母为 0。 */
    val pickRatePlayer: Double? = null,
    /** ADR-176：样本是否充分（活跃账号 ≥ 10 且计入场次 ≥ 30）；false 时不展示排名/百分比。 */
    val sampleSufficient: Boolean = false,
    /** ADR-176 修订：已判定局数（win+loss；胜率分母）。 */
    val winRateDecided: Int = winCount + lossCount,
    /** ADR-176 修订：玩家口径胜率（每账号收缩等权）；null = 服务端未返回/无判定账号。 */
    val winRatePlayer: Double? = null,
    /** ADR-176 修订：已判定账号数（玩家口径胜率分母）。 */
    val uniqueDecidedUsers: Int = 0,
    /** ADR-176 修订：胜率是否可展示（数据集充分 + 判定局 ≥20 + 判定账号 ≥3）；null = 旧服务端。 */
    val winRateSufficient: Boolean? = null,
    /** ADR-247：形态身份（uploaded 统计键；null = 旧服务端/旧行）。 */
    val formUid: String? = null,
    /** ADR-247：形态名（展示 `petName（formName）`，区分同物种多形态）。 */
    val formName: String? = null,
) {
    /** ADR-247：形态级展示名（同物种多形态不得显示成同名多行）。 */
    val displayName: String
        get() = if (!formName.isNullOrBlank() && formName != petName) "$petName（$formName）" else petName
    /** 展示用胜率：优先玩家口径，回退池化。 */
    val effectiveWinRate: Double
        get() = winRatePlayer ?: winRate

    /** ADR-176 修订：false 时显示「—/样本不足」；旧服务端 null 保持既有行为。 */
    val winRateDisplay: String
        get() = if (winRateSufficient == false) "—" else "${"%.1f".format(effectiveWinRate * 100)}%"

    companion object {
        fun fromJson(json: JsonObject): PetUsageEntry {
            val winRate = json.getDoubleOr("win_rate", 0.0)
            val winCount = json.getIntOr("win_count", 0)
            val lossCount = json.getIntOr("loss_count", 0)
            return PetUsageEntry(
                petName = json.getStringOrEmpty("pet_name").ifEmpty { "未知精灵" },
                usageCount = json.getIntOr("usage_count", 0),
                winCount = winCount,
                lossCount = lossCount,
                // 服务端 win_rate 可能为 0-1 小数或 0-100 百分比，统一归一化到 0-1
                winRate = if (winRate > 1.0) winRate / 100.0 else winRate,
                totalMatches = json.getIntOr("total_matches", 0),
                // 分享数据 8:2 加权字段（2026-09-16 契约补齐；旧版服务端缺省走默认值）
                shareUsageCount = json.getIntOr("share_usage_count", 0),
                weightedUsageRate = runCatching {
                    json.get("weighted_usage_rate")?.takeIf { !it.isJsonNull }?.asDouble
                }.getOrNull(),
                // ADR-176 玩家口径（旧版服务端缺字段 → 默认 0/null/false，向后兼容）。
                uniqueUsers = json.getIntOr("unique_users", 0),
                activeUsers = json.getIntOr("active_users", 0),
                pickRatePlayer = runCatching {
                    json.get("pick_rate_player")?.takeIf { !it.isJsonNull }?.asDouble
                }.getOrNull(),
                sampleSufficient = runCatching {
                    json.get("sample_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull() == true,
                // ADR-176 修订：玩家口径胜率 + 展示闸（旧服务端缺字段 → null 保持既有行为）。
                winRateDecided = json.getIntOr("win_rate_decided", winCount + lossCount),
                winRatePlayer = runCatching {
                    json.get("win_rate_player")?.takeIf { !it.isJsonNull }?.asDouble
                }.getOrNull(),
                uniqueDecidedUsers = json.getIntOr("unique_decided_users", 0),
                winRateSufficient = runCatching {
                    json.get("win_rate_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull(),
                // ADR-247：形态身份（旧服务端缺字段 → null 向后兼容）。
                formUid = json.get("form_uid")?.takeIf { !it.isJsonNull }?.asString,
                formName = json.get("form_name")?.takeIf { !it.isJsonNull }?.asString,
            )
        }
    }
}

/**
 * 热门阵容条目（对齐 Flutter TeamCompositionEntry）。
 * 数据源 GET /analytics/teams → {"entries": [...]}。
 */
data class TeamCompositionEntry(
    val teamIdentity: String,
    val petNames: List<String>,
    val resonanceMagic: String?,
    val usageCount: Int,
    val winCount: Int,
    val lossCount: Int,
    val winRate: Double,
    /** ADR-176 修订：玩家口径（每账号 1 票 + 收缩）、样本闸。 */
    val uniqueUsers: Int = 0,
    val activeUsers: Int = 0,
    val pickRatePlayer: Double? = null,
    val sampleSufficient: Boolean = false,
    val winRateDecided: Int = winCount + lossCount,
    val winRatePlayer: Double? = null,
    val uniqueDecidedUsers: Int = 0,
    val winRateSufficient: Boolean? = null,
    /** ADR-251：形态级组成键（null = 含未识别槽/非完整 6 只，不参与广场来源匹配）。 */
    val compositionKey: String? = null,
    /** ADR-251：是否存在公开来源阵容（false ⇒ 弹层出隐私占位）。 */
    val hasPublicSource: Boolean = false,
    /** ADR-251：公开来源阵容（include_sources=true 时返回）。 */
    val sourceLineups: List<LineupSourceSummary> = emptyList(),
    /** ADR-251：逐槽权威 form_uid（与 petNames 同序；空 = 有槽解析不出）。 */
    val formUids: List<String> = emptyList(),
    /**
     * ADR-228 / B20（2026-11-02）：平均对局回合（1 位小数）。null = 无数据（uploaded 手动
     * 录入无 total_turns 时如实缺席，**不冒充**）；pvp_frames = 0x132c 协议 rounds。
     */
    val avgRounds: Double? = null,
    /** ADR-228：计入时长统计的局数（与 winRateDecided 之差 = 历史缺失量，如实可见）。 */
    val roundsGames: Int = 0,
) {
    /** 阵容精灵名摘要（「·」连接，对齐 Flutter petNamesSummary）。 */
    val petNamesSummary: String
        get() = petNames.joinToString(" · ")

    /** 展示用胜率：优先玩家口径，回退池化。 */
    val effectiveWinRate: Double
        get() = winRatePlayer ?: winRate

    /** 胜率显示；`win_rate_sufficient=false` 时显示「—」，旧服务端 null 保持既有行为。 */
    val winRateDisplay: String
        get() = if (winRateSufficient == false) "—" else "${"%.1f".format(effectiveWinRate * 100)}%"

    companion object {
        fun fromJson(json: JsonObject): TeamCompositionEntry {
            val winRate = json.getDoubleOr("win_rate", 0.0)
            val winCount = json.getIntOr("win_count", 0)
            val lossCount = json.getIntOr("loss_count", 0)
            return TeamCompositionEntry(
                // 阵容身份键：新服务端发 team_identity（2026-10-22 契约修正）；
                // 旧服务端发 team_hash，保留回退兼容。
                teamIdentity = json.getStringOrEmpty("team_identity")
                    .ifEmpty { json.getStringOrEmpty("team_hash") },
                petNames = json.getAsJsonArrayOrNull("pet_names")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty(),
                // 共鸣魔法（2026-09-16 契约修正）：服务端发 resonance_magic_name
                // （此前误读 resonance_magic 恒 null，pill 从未显示）；保留旧键回退兼容。
                resonanceMagic = json.getStringOrNull("resonance_magic_name")
                    ?: json.getStringOrNull("resonance_magic"),
                usageCount = json.getIntOr("usage_count", 0),
                winCount = winCount,
                lossCount = lossCount,
                winRate = if (winRate > 1.0) winRate / 100.0 else winRate,
                uniqueUsers = json.getIntOr("unique_users", 0),
                activeUsers = json.getIntOr("active_users", 0),
                pickRatePlayer = runCatching {
                    json.get("pick_rate_player")?.takeIf { !it.isJsonNull }?.asDouble
                }.getOrNull(),
                sampleSufficient = runCatching {
                    json.get("sample_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull() == true,
                winRateDecided = json.getIntOr("win_rate_decided", winCount + lossCount),
                winRatePlayer = runCatching {
                    json.get("win_rate_player")?.takeIf { !it.isJsonNull }?.asDouble
                }.getOrNull(),
                uniqueDecidedUsers = json.getIntOr("unique_decided_users", 0),
                winRateSufficient = runCatching {
                    json.get("win_rate_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull(),
                compositionKey = json.getStringOrNull("composition_key"),
                hasPublicSource = runCatching {
                    json.get("has_public_source")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull() == true,
                sourceLineups = json.getAsJsonArrayOrNull("source_lineups")
                    ?.mapNotNull { e ->
                        e.takeIf { it.isJsonObject }?.asJsonObject?.let { LineupSourceSummary.fromJson(it) }
                    }
                    .orEmpty(),
                formUids = json.getAsJsonArrayOrNull("form_uids")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty(),
                // ADR-228 / B20：null 保持 null（不回落 0.0——0 回合是假数据，L1-019）。
                avgRounds = runCatching {
                    json.get("avg_rounds")?.takeIf { !it.isJsonNull }?.asDouble
                }.getOrNull(),
                roundsGames = json.getIntOr("rounds_games", 0),
            )
        }
    }
}

/**
 * ADR-251：广场公开来源阵容（弹层「来源阵容」；无则前端出隐私占位）。
 * 只含跳转所需字段；完整配置走 `/social/lineups/{id}`。
 */
data class LineupSourceSummary(
    val id: String,
    val title: String,
    val authorName: String?,
    val likeCount: Int,
    val copyCount: Int,
) {
    companion object {
        fun fromJson(json: JsonObject): LineupSourceSummary = LineupSourceSummary(
            id = json.getStringOrEmpty("id"),
            title = json.getStringOrEmpty("title"),
            authorName = json.getStringOrNull("author_name"),
            likeCount = json.getIntOr("like_count", 0),
            copyCount = json.getIntOr("copy_count", 0),
        )
    }
}

/**
 * 含随机位的阵容骨架条目（ADR-233 / B24，2026-11-02；对齐服务端 `LineupSkeletonEntry`
 * 与 Web `TeamSkeletonEntry` 同名同义）。
 *
 * 为什么单列：随机槽每局抽到的具体精灵不同 ⇒ 完整键每局都是新键，只有「固定位 + 随机属性
 * 多重集」的骨架键能跨局累计样本；与完整阵容各自样本闸，**禁止混排**（L1-019）。
 * 数据源 GET /analytics/teams → {"skeletons": [...]}（与 entries 并列；旧服务端无字段 = 空）。
 */
data class LineupSkeletonEntry(
    /** 骨架键原文（分组/去重键）。 */
    val skeletonKey: String,
    /** 固定位精灵名（conf → 名字；未命中 = 空串，如实不猜）。 */
    val fixedPetNames: List<String>,
    /** 随机位数量。 */
    val randomSlots: Int,
    /** 随机属性 unit_type 列表（升序；null = 属性未知〔历史对局未采到开局帧〕）。 */
    val randomUnits: List<Int?>,
    val usageCount: Int,
    val winCount: Int,
    val lossCount: Int,
    val winRate: Double,
    val uniqueUsers: Int = 0,
    val activeUsers: Int = 0,
    val pickRatePlayer: Double? = null,
    val sampleSufficient: Boolean = false,
    val winRateDecided: Int = winCount + lossCount,
    val winRatePlayer: Double? = null,
    val uniqueDecidedUsers: Int = 0,
    val winRateSufficient: Boolean = false,
    /**
     * ADR-303 D3：骨架组成键（`固定 uid 升序|属性码升序`）——含随机位阵容的来源匹配键。
     * null = 无固定位/固定位含未识别槽（不参与来源匹配，如实不猜）。
     */
    val compositionKey: String? = null,
    /**
     * ADR-303 D4：**固定位组成键**（权威 uid 升序串）——与完整阵容合并成一张卡的分组键；
     * null = 固定位含未识别槽（不可分组，独立成卡）。
     */
    val fixedCompositionKey: String? = null,
    /** ADR-303 D3：是否存在广场公开来源阵容。 */
    val hasPublicSource: Boolean = false,
    /** ADR-303 D3：公开来源阵容（含点赞/复制互动）。 */
    val sourceLineups: List<LineupSourceSummary> = emptyList(),
    /** ADR-303 D3：固定位权威 form_uid（与 [fixedPetNames] 同序；空 = 有槽解析不出）。 */
    val formUids: List<String> = emptyList(),
) {
    /** 展示用胜率：玩家口径优先（每账号一票），池化兜底——与完整阵容同口径。 */
    val effectiveWinRate: Double
        get() = winRatePlayer ?: winRate

    /** 胜率显示；不足闸显「—」。 */
    val winRateDisplay: String
        get() = if (!winRateSufficient) "—" else "${"%.1f".format(effectiveWinRate * 100)}%"

    companion object {
        fun fromJson(json: JsonObject): LineupSkeletonEntry {
            val winRate = json.getDoubleOr("win_rate", 0.0)
            val winCount = json.getIntOr("win_count", 0)
            val lossCount = json.getIntOr("loss_count", 0)
            return LineupSkeletonEntry(
                skeletonKey = json.getStringOrEmpty("skeleton_key"),
                fixedPetNames = json.getAsJsonArrayOrNull("fixed_pet_names")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty(),
                randomSlots = json.getIntOr("random_slots", 0),
                // null 元素保留为 null（属性未知要如实呈现「?」，不能过滤掉）。
                randomUnits = json.getAsJsonArrayOrNull("random_units")
                    ?.map { el -> if (el.isJsonNull) null else runCatching { el.asInt }.getOrNull() }
                    .orEmpty(),
                usageCount = json.getIntOr("usage_count", 0),
                winCount = winCount,
                lossCount = lossCount,
                winRate = if (winRate > 1.0) winRate / 100.0 else winRate,
                uniqueUsers = json.getIntOr("unique_users", 0),
                activeUsers = json.getIntOr("active_users", 0),
                pickRatePlayer = runCatching {
                    json.get("pick_rate_player")?.takeIf { !it.isJsonNull }?.asDouble
                }.getOrNull(),
                sampleSufficient = runCatching {
                    json.get("sample_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull() == true,
                winRateDecided = json.getIntOr("win_rate_decided", winCount + lossCount),
                winRatePlayer = runCatching {
                    json.get("win_rate_player")?.takeIf { !it.isJsonNull }?.asDouble
                }.getOrNull(),
                uniqueDecidedUsers = json.getIntOr("unique_decided_users", 0),
                winRateSufficient = runCatching {
                    json.get("win_rate_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull() == true,
                // ADR-303 D3/D4：骨架来源与分组键（服务端 include_sources=true 时回填）。
                compositionKey = json.getStringOrNull("composition_key"),
                fixedCompositionKey = json.getStringOrNull("fixed_composition_key"),
                hasPublicSource = runCatching {
                    json.get("has_public_source")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull() == true,
                sourceLineups = json.getAsJsonArrayOrNull("source_lineups")
                    ?.mapNotNull { el ->
                        el.takeIf { it.isJsonObject }?.asJsonObject?.let { LineupSourceSummary.fromJson(it) }
                    }
                    .orEmpty(),
                formUids = json.getAsJsonArrayOrNull("form_uids")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty(),
            )
        }
    }
}

/**
 * 精灵主流配装条目（契约 PetBuildEntry，DBT-STATS-009 配装胜率面）。
 * 数据源 GET /analytics/pet-builds → {"entries": [...]}（数据集恒 uploaded，stats_build_meta）。
 */
data class PetBuildEntry(
    val skills: List<String>,
    val natureName: String?,
    val usageCount: Int,
    val winCount: Int,
    val lossCount: Int,
    /** 携带率（同精灵主流配装占比，0..1）。 */
    val share: Double,
    val winRate: Double,
    /** ADR-176 修订：玩家口径（每账号收缩等权）、样本闸。 */
    val uniqueUsers: Int = 0,
    val activeUsers: Int = 0,
    val sampleSufficient: Boolean = false,
    val winRateDecided: Int = winCount + lossCount,
    val winRatePlayer: Double? = null,
    val uniqueDecidedUsers: Int = 0,
    val winRateSufficient: Boolean? = null,
) {
    /** 展示用胜率：优先玩家口径，回退池化。 */
    val effectiveWinRate: Double
        get() = winRatePlayer ?: winRate

    /** 胜率显示；`win_rate_sufficient=false` 时显示「—」（与 Pet/Team 条目同闸）。 */
    val winRateDisplay: String
        get() = if (winRateSufficient == false) "—" else "${"%.1f".format(effectiveWinRate * 100)}%"

    /** 技能组摘要（「·」连接）。 */
    val skillsSummary: String
        get() = skills.joinToString(" · ")

    companion object {
        fun fromJson(json: JsonObject): PetBuildEntry {
            val winCount = json.getIntOr("win_count", 0)
            val lossCount = json.getIntOr("loss_count", 0)
            val winRate = json.getDoubleOr("win_rate", 0.0)
            return PetBuildEntry(
                skills = json.getAsJsonArrayOrNull("skills")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty(),
                natureName = json.getStringOrNull("nature_name"),
                usageCount = json.getIntOr("usage_count", 0),
                winCount = winCount,
                lossCount = lossCount,
                share = json.getDoubleOr("share", 0.0),
                winRate = if (winRate > 1.0) winRate / 100.0 else winRate,
                uniqueUsers = json.getIntOr("unique_users", 0),
                activeUsers = json.getIntOr("active_users", 0),
                sampleSufficient = runCatching {
                    json.get("sample_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull() == true,
                winRateDecided = json.getIntOr("win_rate_decided", winCount + lossCount),
                winRatePlayer = runCatching {
                    json.get("win_rate_player")?.takeIf { !it.isJsonNull }?.asDouble
                }.getOrNull(),
                uniqueDecidedUsers = json.getIntOr("unique_decided_users", 0),
                winRateSufficient = runCatching {
                    json.get("win_rate_sufficient")?.takeIf { !it.isJsonNull }?.asBoolean
                }.getOrNull(),
            )
        }
    }
}

/** 通用解析：服务端 {"entries": [...]} 列表响应。 */
// 原为 internal（单模块可见）；M1 模块抽离后 :app 多个 ViewModel 跨模块消费，提升为公共 API。
inline fun <reified T> parseEntries(
    json: JsonObject,
    crossinline fromJson: (JsonObject) -> T,
): List<T> =
    json.getAsJsonArrayOrNull("entries")
        ?.mapNotNull { if (it.isJsonObject) fromJson(it.asJsonObject) else null }
        .orEmpty()
