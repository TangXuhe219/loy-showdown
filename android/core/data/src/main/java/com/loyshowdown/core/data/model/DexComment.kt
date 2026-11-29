package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonObject

/**
 * 图鉴评论数据模型（对齐 Flutter lib/models/dex_comment.dart，PG dex_comments 表）。
 *
 * 实现通用评论视图接口 [CommentEntry]，供评论区折叠/评论详情页跨类型渲染。
 * 与 [SharedLineupComment] 对称，但评论目标为 (targetType ∈ {pet,skill}, targetId)：
 * 精灵按家族共享、技能按稳定键共享。
 *
 * 端点（对齐 Flutter social_api_client）：
 * - GET  /social/dex/{targetType}/{targetId}/comments — 评论列表
 * - POST /social/dex/{targetType}/{targetId}/comments — 发评论（parent_comment_id 非空为二级回复）
 * - POST /social/dex-comments/{commentId}/like — 点赞 toggle
 * - DELETE /social/dex-comments/{commentId} — 作者软删除
 *
 * 解析风格：Gson JsonObject 手动解析，复用同包 internal 安全读取辅助（getStringOrEmpty 等）。
 * 纯数据模型，不依赖 UI。
 *
 * ✅ 符合 L1-003（UI 零业务）、L2-011（组件复用 CommentEntry 接口）
 */
data class DexComment(
    override val id: String,
    /** 目标类型（'pet' | 'skill'）。 */
    val targetType: String,
    /** 目标 ID：pet=家族键，skill=技能稳定键。 */
    val targetId: String,
    override val authorAccountId: String,
    override val authorName: String,
    override val authorAvatarUrl: String?,
    override val content: String,
    val parentCommentId: String?,
    /** 二级回复列表（协变兼容 [CommentEntry.replies]）。 */
    override val replies: List<DexComment>,
    override val likeCount: Int,
    override val dislikeCount: Int,
    override val isDeleted: Boolean,
    override val likedByMe: Boolean,
    override val dislikedByMe: Boolean,
    override val createdAt: String,
    val updatedAt: String,
) : CommentEntry {

    companion object {
        /** 从 API JSON 响应解析（含二级回复，对齐 Flutter DexComment.fromJson）。 */
        fun fromJson(json: JsonObject): DexComment = DexComment(
            id = json.getStringOrEmpty("id"),
            targetType = json.getStringOrEmpty("target_type"),
            targetId = json.getStringOrEmpty("target_id"),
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
         * 服务端 GET /social/dex/{targetType}/{targetId}/comments 返回 `Json<Vec<DexComment>>`
         * （含二级回复树），并非 `{"comments":[...]}` 包装对象。
         */
        fun parseList(json: JsonArray): List<DexComment> =
            json.mapNotNull { if (it.isJsonObject) fromJson(it.asJsonObject) else null }
    }
}
