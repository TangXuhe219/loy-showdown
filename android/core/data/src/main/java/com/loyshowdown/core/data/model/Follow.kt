package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 粉丝/关注列表数据模型（对齐 Rust battle-server，2026-08-31 契约修正）。
 *
 * 对应服务端 GET /social/profiles/<id>/followers|following 的响应体：
 * - [FollowUserSummary]：粉丝/关注列表中的用户摘要项（user_id + username +
 *   followedAt），用于 FollowListPage 列表渲染
 * - [FollowListResult]：列表结果（items + 分页字段兜底）
 *
 * 服务端实测响应（routes/social.rs list_followers_paginated / list_following_paginated）：
 * `{"items": [{user_id, username, followed_at, avatar_url, is_following, is_anonymous}]}`；
 * 旧 Dart 契约的 account_id 键已移除（账号 id 走 user_id 键）。
 * ADR-049（2026-09-20）：`avatar_url` 已真实返回（NULL = 未设置头像，UI 回落首字占位）。
 * 2026-09-20 遗留收尾：`is_following` 已真实返回（**当前查看者视角**；此前缺失导致
 * UI 只能按 Tab 猜，粉丝列表上已回关者被误显示为未关注）。与 `is_following_back`（互关）语义不同。
 * DBT-PROTO-010（2026-09-20）：`is_anonymous` 已真实返回；true 时 `username`/`avatar_url`
 * 已被服务端就地掩码（「匿名用户」/ null），客户端可据此走专属匿名展示。
 * 粉丝列表和关注列表共用同一模型（字段结构完全一致）。
 * 解析采用 Gson JsonObject 手动解析（复用同包 internal 安全读取辅助函数）。
 * 纯数据模型，不依赖 Drift / Riverpod / UI。
 */
data class FollowUserSummary(
    /** 用户账号 ID（服务端 user_id）。 */
    val accountId: String,
    /** 用户名。 */
    val username: String,
    /** 头像 URL（ADR-049 起服务端真实返回；null = 未设置头像）。 */
    val avatarUrl: String?,
    /** 关注时间（ISO 8601，follows.created_at）。 */
    val followedAt: String,
    /**
     * 当前查看者是否已关注此人（2026-09-20 起服务端真实返回；查看者视角）。
     * 旧服务端无该键时回落 false（`#[serde(default)]` 同构的兼容语义）。
     */
    val isFollowing: Boolean,
    /**
     * 匿名标志（DBT-PROTO-010，2026-09-20 起服务端真实返回；`#[serde(default)]` 同构兼容）。
     * true 时 [username] 已是服务端掩码「匿名用户」、[avatarUrl] 已是 null。
     */
    val isAnonymous: Boolean = false,
) {
    companion object {
        /** 从 API 响应 JSON 构造（对齐服务端 user_id/username/followed_at/avatar_url/is_following/is_anonymous）。 */
        fun fromJson(json: JsonObject): FollowUserSummary = FollowUserSummary(
            accountId = json.getStringOrEmpty("user_id"),
            username = json.getStringOrEmpty("username"),
            avatarUrl = json.getStringOrNull("avatar_url"), // ADR-049：真实头像（null = 未设置）
            followedAt = json.getStringOrEmpty("followed_at"),
            isFollowing = json.getBooleanOr("is_following", false), // 遗留收尾：查看者是否已关注
            isAnonymous = json.getBooleanOr("is_anonymous", false), // DBT-PROTO-010：匿名标志
        )
    }
}

/**
 * 粉丝/关注列表结果（对齐服务端 `{"items": [...]}`）。
 *
 * 对应服务端响应体：
 * ```json
 * { "items": [{ "user_id": "...", "username": "...", "followed_at": "..." }] }
 * ```
 * 服务端无分页字段（page/page_size/total_count 均兜底默认值，hasMore 恒为 false）。
 */
data class FollowListResult(
    /** 当前页的用户摘要列表。 */
    val users: List<FollowUserSummary>,
    /** 当前页码（服务端不返回，恒 1）。 */
    val page: Int,
    /** 每页条数（服务端不返回，默认 20）。 */
    val pageSize: Int,
    /** 总数（服务端不返回，默认 0）。 */
    val totalCount: Int,
) {
    /** 是否还有更多页（服务端无分页字段，恒为 false）。 */
    val hasMore: Boolean
        get() = page * pageSize < totalCount

    companion object {
        /** 从 API 响应 JSON 构造（服务端 items 键）。 */
        fun fromJson(json: JsonObject): FollowListResult = FollowListResult(
            users = json.getAsJsonArrayOrNull("items")
                ?.mapNotNull { if (it.isJsonObject) FollowUserSummary.fromJson(it.asJsonObject) else null }
                .orEmpty(),
            page = json.getIntOr("page", 1),
            pageSize = json.getIntOr("page_size", 20),
            totalCount = json.getIntOr("total_count", 0),
        )
    }
}
