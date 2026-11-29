package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser

/**
 * 分享阵容数据模型（对齐 Flutter lib/models/shared_lineup.dart）。
 *
 * 对应服务端 PG shared_lineups 表的行数据，用于广场列表页和详情页展示。
 * 与本地 [Team] 模型的区别：
 * - 存储在服务端（PostgreSQL），非本地 SQLite
 * - 含社交字段（标题/描述/标签/互动计数）
 * - 含版本号（作者编辑后 version+1）
 *
 * 数据流（对齐 Flutter）：
 * 1. 用户在本地编辑页创建阵容 → Team 模型（本地）
 * 2. 点击分享 → 生成 SharedLineup（含 team_snapshot 快照）→ POST /social/lineups
 * 3. 广场列表页 GET /social/lineups → List<SharedLineup>
 * 4. 详情页 GET /social/lineups/:id → SharedLineup（含完整快照）
 *
 * 实际实现效果（2026-08-21）：
 * - 字段与 Flutter SharedLineup 一一对应，服务端 snake_case 字段名一致
 * - 解析采用 Gson JsonObject 手动解析（与 SocialRepository 风格一致）
 * - 所有可空字段提供安全兜底，避免服务端缺字段导致解析崩溃
 *
 * 契约修正（2026-09-26）：Rust battle-server 的 `team_snapshot_json` / `coverage_json`
 * 均为 **JSON 字符串**（serde 直出），此前按旧 Dart 契约只读 `team_snapshot` 对象键，
 * members/coverage 对 Rust 服务端恒为空 → 详情页无精灵配置、阵容码无法生成；现以
 * 字符串契约为主、对象键兼容旧数据（对齐 Web social.ts），pet_names 缺失时从成员派生。
 *
 * ✅ 符合 L2-007（StateFlow 数据流）、L1-007（无硬编码）
 */
data class SharedLineup(
    val id: String,
    val authorAccountId: String,
    val authorName: String,
    val authorAvatarUrl: String?,
    val sourceTeamLocalId: String?,
    val title: String,
    val description: String?,
    val resonanceMagicName: String,
    val members: List<SharedLineupMember>,
    /** 2026-10-27：随机槽（slot_index + random_type）；旧快照缺省空。 */
    val randomSlots: List<SharedRandomSlot> = emptyList(),
    val petNames: List<String>,
    val coverage: CoverageResult?,
    val tags: List<String>,
    val version: Int,
    val copyCount: Int,
    val commentCount: Int,
    val likeCount: Int,
    val dislikeCount: Int,
    val shareCount: Int,
    val isActive: Boolean,
    val likedByMe: Boolean,
    val dislikedByMe: Boolean,
    val copiedByMe: Boolean,
    val createdAt: String,
    val updatedAt: String,
) {
    /** 是否为当前用户的阵容（详情页判断是否显示编辑/删除按钮）。 */
    fun isOwnedBy(currentAccountId: String?): Boolean =
        currentAccountId != null && authorAccountId == currentAccountId

    companion object {
        /**
         * 解析队伍快照 → members 列表。
         *
         * 服务端（Rust battle-server）实际契约：`team_snapshot_json` 为 **JSON 字符串**
         * （serde 直出结构体字段，见 core/battle-server SharedLineup），须先 parse 再取
         * `members`；`team_snapshot` 对象键仅为旧 Dart 服务端兼容形态（对齐 Web social.ts
         * 双形态兜底）。非法 JSON / 缺 members 数组安全兜底为空列表。
         *
         * 契约修正背景（2026-09-26）：此前按旧 Dart 契约只读 `team_snapshot` 对象键，
         * 对 Rust 服务端恒解析为空 → 详情页无精灵配置、阵容码无法生成、广场导入空槽。
         */
        /** 解析快照顶层 `random_slots`（2026-10-27 新增；旧快照为空）。 */
        private fun parseSnapshotRandomSlots(json: JsonObject): List<SharedRandomSlot> {
            val snapshot = json.getStringOrNull("team_snapshot_json")
                ?.let { raw -> runCatching { JsonParser.parseString(raw) }.getOrNull() }
                ?.takeIf { it.isJsonObject }?.asJsonObject
                ?: json.getAsJsonObjectOrNull("team_snapshot")
            return snapshot?.getAsJsonArrayOrNull("random_slots")
                ?.mapNotNull { el ->
                    if (!el.isJsonObject) return@mapNotNull null
                    val o = el.asJsonObject
                    val idx = runCatching { o.get("slot_index").asInt }.getOrNull() ?: return@mapNotNull null
                    SharedRandomSlot(
                        slotIndex = idx,
                        randomType = o.getStringOrNull("random_type"),
                    )
                }.orEmpty()
        }

        private fun parseSnapshotMembers(json: JsonObject): List<SharedLineupMember> {
            val snapshot = json.getStringOrNull("team_snapshot_json")
                ?.let { raw -> runCatching { JsonParser.parseString(raw) }.getOrNull() }
                ?.takeIf { it.isJsonObject }?.asJsonObject
                ?: json.getAsJsonObjectOrNull("team_snapshot")
            return snapshot?.getAsJsonArrayOrNull("members")
                ?.mapNotNull { if (it.isJsonObject) SharedLineupMember.fromJson(it.asJsonObject) else null }
                .orEmpty()
        }

        /**
         * 解析打击面覆盖 → [CoverageResult]。
         *
         * 服务端契约 `coverage_json` 为 **JSON 字符串**（同 team_snapshot_json 口径）；
         * `coverage` 对象键为旧 Dart 服务端兼容形态。非法 JSON 兜底 null。
         */
        private fun parseCoverage(json: JsonObject): CoverageResult? {
            val coverage = json.getStringOrNull("coverage_json")
                ?.let { raw -> runCatching { JsonParser.parseString(raw) }.getOrNull() }
                ?.takeIf { it.isJsonObject }?.asJsonObject
                ?: json.getAsJsonObjectOrNull("coverage")
            return coverage?.let { CoverageResult.fromJson(it) }
        }

        /**
         * 从 API JSON 响应解析（列表页 / 详情页共用主体）。
         *
         * Rust 服务端列表与详情均返回 `team_snapshot_json` 字符串（详情另含 coverage_json），
         * 解析 members 以便广场卡片按 petFormUid 精确映射多形态精灵头像（对齐 Flutter
         * SharedLineup.fromListJson）；`pet_names` Rust 服务端已不返回，members 非空时从成员
         * 派生（对齐 Web petNamesFromSnapshot）。
         */
        fun fromListJson(json: JsonObject): SharedLineup {
            val members = parseSnapshotMembers(json)
            return parseBase(json, members, coverage = parseCoverage(json))
                .copy(randomSlots = parseSnapshotRandomSlots(json))
        }

        /**
         * 从 API JSON 响应解析（详情页完整版）。
         *
         * 历史上与列表版分叉（详情另读 coverage / 重复解析 members）；team_snapshot_json
         * 契约统一后两者主体共用，保留函数名维持 [com.loyshowdown.core.data.repository.SocialRepository]
         * 调用面稳定。
         */
        fun fromDetailJson(json: JsonObject): SharedLineup = fromListJson(json)

        /** 公共字段解析（列表/详情共用）。 */
        private fun parseBase(
            json: JsonObject,
            members: List<SharedLineupMember>,
            coverage: CoverageResult?,
        ): SharedLineup = SharedLineup(
            id = json.getStringOrEmpty("id"),
            authorAccountId = json.getStringOrEmpty("author_account_id"),
            authorName = json.getStringOrEmpty("author_name").ifEmpty { "匿名用户" },
            authorAvatarUrl = json.getStringOrNull("author_avatar_url"),
            sourceTeamLocalId = json.getStringOrNull("source_team_local_id"),
            title = json.getStringOrEmpty("title"),
            description = json.getStringOrNull("description"),
            resonanceMagicName = json.getStringOrEmpty("resonance_magic_name"),
            members = members,
            // Rust 服务端不返回 pet_names：members 非空时从成员派生（空 pet_name 槽位跳过）；
            // 旧 Dart 服务端的 pet_names 数组仍优先。
            petNames = json.getAsJsonArrayOrNull("pet_names")
                ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                .orEmpty()
                .ifEmpty { members.mapNotNull { it.petName.takeIf { n -> n.isNotEmpty() } } },
            coverage = coverage,
            tags = json.getAsJsonArrayOrNull("tags")
                ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                .orEmpty(),
            version = json.getIntOr("version", 1),
            copyCount = json.getIntOr("copy_count", 0),
            commentCount = json.getIntOr("comment_count", 0),
            likeCount = json.getIntOr("like_count", 0),
            dislikeCount = json.getIntOr("dislike_count", 0),
            shareCount = json.getIntOr("share_count", 0),
            isActive = json.getBooleanOr("is_active", true),
            likedByMe = json.getBooleanOr("liked_by_me", false),
            dislikedByMe = json.getBooleanOr("disliked_by_me", false),
            copiedByMe = json.getBooleanOr("copied_by_me", false),
            createdAt = json.getStringOrEmpty("created_at"),
            updatedAt = json.getStringOrEmpty("updated_at"),
        )

        /**
         * 解析服务端**裸 JSON 数组**列表响应（对齐旧 Dart 契约，2026-08-31 修正）。
         *
         * 服务端 GET /social/lineups 返回 `Json<Vec<SharedLineupSummary>>`（裸数组，
         * 与 Web 端 `PlazaLineupListResponse = PlazaLineup[]` 一致），并非 `{"lineups":[...]}` 包装对象。
         */
        fun parseList(json: JsonArray): List<SharedLineup> =
            json.mapNotNull { if (it.isJsonObject) fromListJson(it.asJsonObject) else null }
    }
}

/** 分享阵容的精灵成员快照（team_snapshot 中 members 数组的单项）。 */
/** 分享快照中的随机槽（无具体精灵，只有槽位下标与指定属性）。 */
data class SharedRandomSlot(
    val slotIndex: Int,
    val randomType: String?,
)

data class SharedLineupMember(
    val petFormUid: String,
    val petName: String,
    /** 原槽位下标（0..5）；旧快照缺省 null → 按 members 顺序落位。 */
    val slotIndex: Int? = null,
    /** 槽位类型：normal / random（随机槽 member 目前不写入 members，保留字段兼容）。 */
    val slotType: String = "normal",
    val randomType: String? = null,
    /**
     * 形态名（快照 `form_name`，ADR-064 AD-4 补齐）。
     *
     * 用途：广场导入/快照重建的 **form 级**匹配（CORR-RECOG-003——同种族多形态必须
     * `(petName, formName)` 同时一致才算命中）。旧数据无该字段 → 空串 → 调用方走
     * 默认形态回退（`PetRepository.resolveFormByName`）。
     */
    val formName: String,
    val natureName: String,
    val ivBoostedStats: List<String>,
    val bloodlineType: String?,
    val bloodlineElement: String?,
    val skillUids: List<String?>,
    val skillNames: List<String?>,
    val skillTypes: List<String?>,
    val ballType: String?,
    val spriteUrl: String?,
    val types: List<String>,
) {
    companion object {
        /**
         * Web 写侧（teamSync.buildTeamSnapshotJson）六维英文键 → 中文加点标签
         * （与 Android 写侧 iv_boosted_stats 中文词表同源：生命/物攻/魔攻/物防/魔防/速度）。
         */
        private val WEB_IV_KEY_ZH: Map<String, String> = mapOf(
            "hp" to "生命",
            "attack" to "物攻",
            "magic_attack" to "魔攻",
            "defense" to "物防",
            "magic_defense" to "魔防",
            "speed" to "速度",
        )

        fun fromJson(json: JsonObject): SharedLineupMember? {
            if (json.isJsonNull) return null
            return SharedLineupMember(
                slotIndex = runCatching { json.get("slot_index").asInt }.getOrNull(),
                slotType = json.getStringOrNull("slot_type") ?: "normal",
                randomType = json.getStringOrNull("random_type"),
                // 安全转换：服务端可能返回 null（旧版本分享的阵容 formUid 为空），
                // 硬转 as String 会抛异常导致整个详情页解析失败（对齐 Flutter 兜底）。
                petFormUid = json.getStringOrEmpty("pet_form_uid"),
                petName = json.getStringOrEmpty("pet_name"),
                formName = json.getStringOrEmpty("form_name"),
                // 双写侧契约归一（2026-10-27，对齐 Web parseLineupSnapshot 同口径）：
                // Flutter/Android 契约 nature_name 优先，回退 Web 写侧 nature（性格名前缀）。
                natureName = json.getStringOrEmpty("nature_name").ifBlank {
                    json.getStringOrNull("nature") ?: ""
                },
                // IV 加点：契约 iv_boosted_stats（中文键数组）优先；回退 Web 写侧 iv
                // （六维英文键 → 0/60 数值对象），取值 > 0 的键映射为中文标签。
                ivBoostedStats = json.getAsJsonArrayOrNull("iv_boosted_stats")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    ?: json.getAsJsonObjectOrNull("iv")?.entrySet()
                        ?.filter { (it.value as? com.google.gson.JsonPrimitive)?.asDouble ?: 0.0 > 0.0 }
                        ?.mapNotNull { WEB_IV_KEY_ZH[it.key] }
                        .orEmpty(),
                // 血脉：契约 bloodline_type(+bloodline_element) 优先；回退 Web 写侧 bloodline
                // 规格串（'leader' | 'type:<element>'）。
                bloodlineType = json.getStringOrNull("bloodline_type") ?: bloodlineSpecOf(json)?.first,
                bloodlineElement = json.getStringOrNull("bloodline_element") ?: bloodlineSpecOf(json)?.second,
                skillUids = json.getAsJsonArrayOrNull("skill_uids")
                    ?.map { if (it.isJsonNull) null else it.asString }
                    .orEmpty(),
                // 技能名：契约 skill_names 优先；回退 Web 写侧 skills（技能名字符串数组）。
                skillNames = json.getAsJsonArrayOrNull("skill_names")
                    ?.map { if (it.isJsonNull) null else it.asString }
                    ?: json.getAsJsonArrayOrNull("skills")
                        ?.map { if (it.isJsonNull || !it.isJsonPrimitive) null else it.asString }
                        ?.takeIf { names -> names.any { it != null } }
                        .orEmpty(),
                skillTypes = json.getAsJsonArrayOrNull("skill_types")
                    ?.map { if (it.isJsonNull) null else it.asString }
                    .orEmpty(),
                ballType = json.getStringOrNull("ball_type"),
                spriteUrl = json.getStringOrNull("sprite_url"),
                types = json.getAsJsonArrayOrNull("types")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty(),
            )
        }

        /** Web 写侧 bloodline 规格串解析：'leader' → (leader, null)；'type:x' → (type, x)；其余 null。 */
        private fun bloodlineSpecOf(json: JsonObject): Pair<String, String?>? =
            when (val spec = json.getStringOrNull("bloodline")) {
                "leader" -> "leader" to null
                null -> null
                else -> if (spec.startsWith("type:")) "type" to spec.removePrefix("type:").ifBlank { null } else null
            }
    }
}

/** 打击面覆盖结果（coverage_json 的解析模型，对齐 Flutter CoverageResult）。 */
data class CoverageResult(
    val coveredTypes: List<String>,
    val uncoveredTypes: List<String>,
    val advantageMatchups: List<String>,
    val disadvantageMatchups: List<String>,
) {
    companion object {
        fun fromJson(json: JsonObject): CoverageResult = CoverageResult(
            coveredTypes = json.getAsJsonArrayOrNull("covered_types")
                ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                .orEmpty(),
            uncoveredTypes = json.getAsJsonArrayOrNull("uncovered_types")
                ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                .orEmpty(),
            advantageMatchups = json.getAsJsonArrayOrNull("advantage_matchups")
                ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                .orEmpty(),
            disadvantageMatchups = json.getAsJsonArrayOrNull("disadvantage_matchups")
                ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                .orEmpty(),
        )
    }
}

/**
 * 阵容广场评论（对齐 Flutter SharedLineupComment，含二级回复）。
 *
 * 实现 [CommentEntry] 通用评论接口（对齐 Flutter
 * `SharedLineupComment implements CommentEntry`），
 * replies 经 List 协变自动兼容 [CommentEntry.replies] 的 List<CommentEntry> 类型。
 */
data class SharedLineupComment(
    override val id: String,
    val lineupId: String,
    override val authorAccountId: String,
    override val authorName: String,
    override val authorAvatarUrl: String?,
    override val content: String,
    val parentCommentId: String?,
    override val replies: List<SharedLineupComment>,
    override val likeCount: Int,
    override val dislikeCount: Int,
    override val isDeleted: Boolean,
    override val likedByMe: Boolean,
    override val dislikedByMe: Boolean,
    override val createdAt: String,
    val updatedAt: String,
) : CommentEntry {
    companion object {
        fun fromJson(json: JsonObject): SharedLineupComment = SharedLineupComment(
            id = json.getStringOrEmpty("id"),
            lineupId = json.getStringOrEmpty("lineup_id"),
            authorAccountId = json.getStringOrEmpty("author_account_id"),
            authorName = json.getStringOrEmpty("author_name").ifEmpty { "匿名用户" },
            authorAvatarUrl = json.getStringOrNull("author_avatar_url"),
            content = json.getStringOrEmpty("content"),
            parentCommentId = json.getStringOrNull("parent_comment_id"),
            replies = json.getAsJsonArrayOrNull("replies")
                ?.mapNotNull { if (it.isJsonObject) fromJson(it.asJsonObject) else null }
                .orEmpty(),
            likeCount = json.getIntOr("like_count", 0),
            dislikeCount = json.getIntOr("dislike_count", 0),
            isDeleted = json.getBooleanOr("is_deleted", false),
            likedByMe = json.getBooleanOr("liked_by_me", false),
            dislikedByMe = json.getBooleanOr("disliked_by_me", false),
            createdAt = json.getStringOrEmpty("created_at"),
            updatedAt = json.getStringOrEmpty("updated_at"),
        )

        /**
         * 解析服务端**裸 JSON 数组**评论列表响应（对齐旧 Dart 契约，2026-08-31 修正）。
         *
         * 服务端 GET /social/lineups/{id}/comments 返回 `Json<Vec<SharedLineupComment>>`，
         * 并非 `{"comments":[...]}` 包装对象。
         */
        fun parseList(json: JsonArray): List<SharedLineupComment> =
            json.mapNotNull { if (it.isJsonObject) fromJson(it.asJsonObject) else null }
    }
}

// ── Gson 安全读取辅助（与 SocialRepository 解析风格一致） ──
// 原为 internal（单模块可见）；M1 模块抽离后 :app 仓库（BattleHistoryRepository 等）
// 跨模块消费，提升为公共 API（:core:data 对外契约，ADR-009 §3.2）。

fun JsonObject.getStringOrEmpty(key: String): String =
    if (has(key) && !get(key).isJsonNull) get(key).asString else ""

fun JsonObject.getStringOrNull(key: String): String? =
    if (has(key) && !get(key).isJsonNull) get(key).asString else null

fun JsonObject.getIntOr(key: String, default: Int): Int =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asInt }.getOrDefault(default) else default

fun JsonObject.getDoubleOr(key: String, default: Double): Double =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asDouble }.getOrDefault(default) else default

fun JsonObject.getBooleanOr(key: String, default: Boolean): Boolean =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asBoolean }.getOrDefault(default) else default

/** ADR-246 D5：可空 Double/Boolean 读取（字段缺失/类型不符 → null；展示层据 null 走兼容分支）。 */
fun JsonObject.getDoubleOrNull(key: String): Double? =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asDouble }.getOrNull() else null

fun JsonObject.getBoolOrNull(key: String): Boolean? =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asBoolean }.getOrNull() else null

fun JsonObject.getAsJsonObjectOrNull(key: String): JsonObject? =
    if (has(key) && get(key).isJsonObject) getAsJsonObject(key) else null

fun JsonObject.getAsJsonArrayOrNull(key: String): JsonArray? =
    if (has(key) && get(key).isJsonArray) getAsJsonArray(key) else null
