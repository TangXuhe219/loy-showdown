package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonObject

/**
 * 排行榜条目（对齐 Rust battle-server LeaderboardEntry，2026-08-31 契约修正；2026-09-20 ADR-049 头像回填）。
 *
 * 生产服务端 `GET /leaderboard` 实测返回**裸数组**（非 `{entries: [...]}`），
 * 每项字段为（models/analytics.rs）：`rank/user_id/username/rating/wins/losses/win_rate/streak/is_ai/avatar_url`。
 * —— 与旧 Dart 契约（player_id/nickname/is_anonymous/total_games）不同，
 * Android 在解析层做字段映射：playerId←user_id、nickname←username、totalGames←wins+losses；
 * winRate 优先取服务端 win_rate。
 *
 * ADR-049（2026-09-20 服务端已落地）：
 * - `avatar_url` 真实返回（`players.account_id` 经作者信息单一取数入口解析）；**AI 玩家无账号 → 恒 null**，
 *   故 null 是合法语义（AI / 已删除账号），UI 保持首字母占位，禁止伪造。
 * - `is_ai` 真实返回（2026-09-08 加法字段），UI 据此渲染 AI 徽标。
 * - `is_anonymous` 真实返回（2026-09-20 DBT-PROTO-010 匿名隐私落地）：true 时 `username`
 *   已被服务端就地掩码为「匿名用户」、`avatar_url` 已置 null，客户端据此走专属匿名展示
 *   （LeaderboardScreen 灰底 person 图标 + 本地化文案）。
 */
data class LeaderboardEntry(
    val rank: Int,
    val playerId: String,
    val nickname: String,
    val rating: Double,
    val avatarUrl: String?,
    val isAnonymous: Boolean,
    val wins: Int,
    val losses: Int,
    val totalGames: Int,
    val isAi: Boolean,
) {
    /** 胜率（百分比字符串，无对局返回 "--"，对齐 Flutter winRate getter）。 */
    val winRate: String
        get() = if (totalGames == 0) "--" else "${(wins * 100.0 / totalGames).toInt()}%"

    companion object {
        fun fromJson(json: JsonObject): LeaderboardEntry = LeaderboardEntry(
            rank = json.getIntOr("rank", 0),
            playerId = json.getStringOrEmpty("user_id"),
            nickname = json.getStringOrEmpty("username").ifEmpty { "匿名玩家" },
            rating = json.getDoubleOr("rating", 1500.0),
            // ADR-049：真实头像（人类玩家）；AI 玩家无账号 → 服务端返回 null（合法语义，非缺字段）。
            avatarUrl = json.getStringOrNull("avatar_url"),
            // DBT-PROTO-010（2026-09-20）：服务端真实返回；true 时 username/avatar 已被服务端掩码。
            isAnonymous = json.getBooleanOr("is_anonymous", false),
            wins = json.getIntOr("wins", 0),
            losses = json.getIntOr("losses", 0),
            totalGames = json.getIntOr("wins", 0) + json.getIntOr("losses", 0), // 服务端无 total_games，兜底 wins+losses
            // 服务端 2026-09-08 起返回 is_ai（AI 对手徽标依据），此前恒 false 属漏解析。
            isAi = json.getBooleanOr("is_ai", false),
        )

        /** 解析服务端裸数组响应。 */
        fun parseEntries(json: JsonArray): List<LeaderboardEntry> =
            json.mapNotNull { if (it.isJsonObject) fromJson(it.asJsonObject) else null }
    }
}
