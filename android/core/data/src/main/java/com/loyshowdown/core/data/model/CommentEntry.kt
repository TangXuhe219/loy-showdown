package com.loyshowdown.core.data.model

/**
 * 评论条目的通用视图接口（对齐 Flutter lib/models/comment_entry.dart）。
 *
 * 阵容评论（[SharedLineupComment]）与文章评论（ArticleComment，Android 侧暂未移植）
 * 结构高度一致，评论区折叠/评论详情页需要跨类型渲染，因此定义此接口收敛字段访问，
 * 避免 UI 层按具体类型分支。
 *
 * 实现类：[SharedLineupComment]（阵容详情，见 SharedLineup.kt）。
 * 仅暴露评论区渲染所需的字段，实现类的额外字段（如 updatedAt）不影响接口。
 * 纯数据抽象，无 IO / UI 依赖。
 */
interface CommentEntry {
    /** 评论 ID（UUID）。 */
    val id: String

    /** 评论作者账号 ID。 */
    val authorAccountId: String

    /** 评论作者显示名称。 */
    val authorName: String

    /** 评论作者头像 URL（可为 null）。 */
    val authorAvatarUrl: String?

    /** 评论内容。 */
    val content: String

    /** 点赞数。 */
    val likeCount: Int

    /** 点踩数。 */
    val dislikeCount: Int

    /** 当前用户是否已点赞（评论列表个性化标记）。 */
    val likedByMe: Boolean

    /** 当前用户是否已点踩（评论列表个性化标记）。 */
    val dislikedByMe: Boolean

    /** 创建时间（ISO 8601 字符串）。 */
    val createdAt: String

    /** 是否已删除（软删除）。 */
    val isDeleted: Boolean

    /**
     * 二级回复列表（评论详情页平铺展示；实现类返回各自具体评论类型的列表，
     * 经 Kotlin List 协变自动兼容本接口类型，对齐 Flutter 泛型协变语义）。
     */
    val replies: List<CommentEntry>
}
