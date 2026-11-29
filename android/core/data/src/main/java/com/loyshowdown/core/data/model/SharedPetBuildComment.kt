package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonObject

/**
 * 精灵培养投稿评论（对齐 Flutter SharedPetBuildComment，含二级回复）。
 *
 * 实现 [CommentEntry] 通用评论接口（对齐 Flutter
 * `SharedPetBuildComment implements CommentEntry`），
 * 可直接复用 [com.loyshowdown.core.ui.components.CommentSection] 渲染。
 *
 * 实际实现效果（2026-09-01，P0-3 投稿详情页；2026-09-20 ADR-049 作者信息回填）：
 * - 数据源：GET /social/pet-builds/{id}/comments（Rust 服务端已组 replies 二级回复树，裸 JSON 数组）
 * - ADR-049 起服务端经作者信息单一取数入口回填 author_name/author_avatar_url
 *   （顶层与 replies[] 同口径）；author_name 缺失时仍兜底「匿名用户」，
 *   author_avatar_url 为 null = 未设置头像（UI 回落首字占位），禁止伪造。
 */
data class SharedPetBuildComment(
    override val id: String,
    val buildId: String,
    override val authorAccountId: String,
    override val authorName: String,
    override val authorAvatarUrl: String?,
    override val content: String,
    val parentCommentId: String?,
    override val replies: List<SharedPetBuildComment>,
    override val likeCount: Int,
    override val dislikeCount: Int,
    override val isDeleted: Boolean,
    override val likedByMe: Boolean,
    override val dislikedByMe: Boolean,
    override val createdAt: String,
    val updatedAt: String,
) : CommentEntry {
    companion object {
        fun fromJson(json: JsonObject): SharedPetBuildComment = SharedPetBuildComment(
            id = json.getStringOrEmpty("id"),
            buildId = json.getStringOrEmpty("build_id"),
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
         * 服务端 GET /social/pet-builds/{id}/comments 返回 `Json<Vec<SharedPetBuildComment>>`
         * （顶层含 replies 树），并非 `{"comments":[...]}` 包装对象。
         */
        fun parseList(json: JsonArray): List<SharedPetBuildComment> =
            json.mapNotNull { if (it.isJsonObject) fromJson(it.asJsonObject) else null }
    }
}
