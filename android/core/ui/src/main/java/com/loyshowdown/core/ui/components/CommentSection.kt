package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ThumbUp
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.CommentEntry
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 评论组件 —— 通用评论区（对齐 Flutter CommentSectionWidget）。
 *
 * 支持：评论列表展示（含二级回复）、点赞、回复输入框（可关闭）。
 * 数据经调用方注入（真实服务端评论，如阵容/文章/图鉴评论）。
 *
 * 实际实现效果（2026-08-21）：
 * - 评论模型统一使用 [CommentEntry] 通用视图接口（[SharedLineupComment] 与
 *   [DexComment] 均已实现该接口，列表经 Kotlin 协变自动兼容，2026-08-21 泛化）
 * - [onSendComment] 发评论（内容非空触发），[onReply] 回复某条评论（调用方设置回复目标）
 * - [onLike] 点赞 toggle（传入评论 ID）
 * - [onReport] / [onBlock] 同时非 null 时，每条评论显示三点菜单（举报/拉黑，
 *   复用 [CommentMoreMenu]，对齐 Flutter CommentSectionWidget 的菜单接线）
 * - [onAuthorClick] 非 null 时评论作者头像/名称可点击（参数为作者账号 ID）
 * - [showInput]=false 时隐藏内置输入框（详情页底部栏已有输入框时使用）
 * - 空列表展示空态文案（不再显示 [TODO] 占位）
 * - 单条评论复用 [CommentEntryTile] 渲染（对齐 Flutter comment_entry_tile），
 *   二级回复在下方展开（保留 Android 现有展开式展示）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-011（组件复用）
 */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
fun CommentSection(
    comments: List<CommentEntry> = emptyList(),
    onLike: (String) -> Unit = {},
    onDislike: ((String) -> Unit)? = null,
    onReply: (CommentEntry) -> Unit = {},
    onSendComment: (String) -> Unit = {},
    onReport: ((CommentEntry) -> Unit)? = null,
    onBlock: ((CommentEntry) -> Unit)? = null,
    onDelete: ((CommentEntry) -> Unit)? = null,
    canDelete: ((CommentEntry) -> Boolean)? = null,
    onAuthorClick: ((String) -> Unit)? = null,
    showInput: Boolean = true,
    /**
     * B4-8 `?comment=` 深链定位（对齐 Web ArticleDetailPage 深链逻辑）：目标评论 id；
     * 命中副评论 → 滚到其主评论（Web 同口径），仅滚一次。null = 不启用。
     */
    deepCommentId: String? = null,
    /**
     * 输入行 + 评论卡整体右侧让位空白（默认 0）。页面右下角有 FAB 组（回到顶部 /
     * 加入临时阵容）时传浮球占位宽度，避免「发送」「回复」等行尾按钮被遮挡
     * （2026-11-03 走查缺陷修复）。
     */
    inputEndPadding: androidx.compose.ui.unit.Dp = 0.dp,
    modifier: Modifier = Modifier,
) {
    var replyText by remember { mutableStateOf("") }

    // 深链定位：目标评论（含副评论回落主评论）挂 BringIntoViewRequester，
    // 评论就绪后滚一次（外层页面 verticalScroll 响应 bringIntoView 语义）。
    val anchorId = remember(deepCommentId, comments) {
        deepCommentId?.let { target ->
            fun findRoot(list: List<CommentEntry>): String? {
                for (c in list) {
                    if (c.id == target) return c.id
                    c.replies.forEach { r -> if (r.id == target) return c.id }
                }
                return null
            }
            findRoot(comments) ?: target
        }
    }
    val anchorRequester = remember { BringIntoViewRequester() }
    var deepScrolled by remember { mutableStateOf(false) }
    LaunchedEffect(anchorId, comments.size) {
        if (anchorId != null && !deepScrolled && comments.isNotEmpty()) {
            // 等一帧确保锚点卡完成布局，再触发滚动（未布局时 bringIntoView 为 no-op）。
            kotlinx.coroutines.delay(300)
            runCatching { anchorRequester.bringIntoView() }
            deepScrolled = true
        }
    }

    // 整列右缩（输入行与评论卡同步让位右侧 FAB 组，见 inputEndPadding 注释）。
    Column(modifier = modifier.padding(end = inputEndPadding)) {
        // 评论输入框（详情页底部栏已有输入框时传 showInput=false 隐藏）
        if (showInput) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // 评论输入（B54 W3）：基座输入框（40dp / 令牌描边）
                LoyTextField(
                    value = replyText,
                    onValueChange = { replyText = it },
                    placeholder = "发表评论...",
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Button(
                    onClick = {
                        if (replyText.isNotBlank()) {
                            onSendComment(replyText)
                            replyText = ""
                        }
                    },
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                    enabled = replyText.isNotBlank(),
                ) {
                    Text("发送")
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }

        if (comments.isEmpty()) {
            Text(
                text = "暂无评论，快来发表第一条评论吧",
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier.padding(vertical = Tokens.Spacing.Md),
            )
        } else {
            comments.forEach { comment ->
                // 深链锚点卡：bringIntoView 滚动目标（仅锚点挂 requester）。
                val anchorModifier = if (comment.id == anchorId) {
                    Modifier.bringIntoViewRequester(anchorRequester)
                } else {
                    Modifier
                }
                Box(modifier = anchorModifier) {
                    CommentCard(
                        comment = comment,
                        onLike = onLike,
                        onDislike = onDislike,
                        onReply = onReply,
                        onReport = onReport,
                        onBlock = onBlock,
                        onDelete = onDelete,
                        canDelete = canDelete,
                        onAuthorClick = onAuthorClick,
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
        }
    }
}

@Composable
private fun CommentCard(
    comment: CommentEntry,
    onLike: (String) -> Unit,
    onDislike: ((String) -> Unit)?,
    onReply: (CommentEntry) -> Unit,
    onReport: ((CommentEntry) -> Unit)?,
    onBlock: ((CommentEntry) -> Unit)?,
    onDelete: ((CommentEntry) -> Unit)?,
    canDelete: ((CommentEntry) -> Boolean)?,
    onAuthorClick: ((String) -> Unit)?,
) {
    // 评论条目卡（B54 W3）：M3 Card → LoyCard(Elevated)（同 Md 圆角 + 令牌影）
    LoyCard(
        variant = LoyCardVariant.Elevated,
        shape = RoundedCornerShape(Tokens.Radius.Md),
        contentPadding = PaddingValues(0.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            // 作者行 + 内容 + 互动行（对齐 Flutter CommentEntryTile；三点菜单在
            // onReport/onBlock/onDelete 任一接线时显示）。
            // 删除项仅作者可见：canDelete 返回 true（或未提供）时才接 onDelete。
            val deleteAction: (() -> Unit)? =
                if (onDelete != null && (canDelete?.invoke(comment) != false)) {
                    { onDelete(comment) }
                } else {
                    null
                }
            CommentEntryTile(
                comment = comment,
                onToggleLike = onLike,
                onToggleDislike = onDislike,
                onReply = { onReply(comment) },
                onReport = onReport?.let { report -> { report(comment) } },
                onBlock = onBlock?.let { block -> { block(comment) } },
                onDelete = deleteAction,
                onAuthorClick = onAuthorClick,
            )

            // 二级回复（B4-2 楼中楼最低配：逐条点赞/点踩/回复，行内紧凑操作）
            if (comment.replies.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                comment.replies.forEach { reply ->
                    ReplyCard(
                        reply = reply,
                        onLike = onLike,
                        onDislike = onDislike,
                        onReply = onReply,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                }
            }
        }
    }
}

/**
 * 二级回复卡（B4-2 楼中楼最低配）：作者 + 内容 + 行内互动（点赞/点踩/回复）——
 * 副评论与主评论同接口（[CommentEntry]），操作回调直接复用主评论链路
 * （点赞 toggle / 回复以该副评论为 parent）。
 */
@Composable
private fun ReplyCard(
    reply: CommentEntry,
    onLike: (String) -> Unit,
    onDislike: ((String) -> Unit)?,
    onReply: (CommentEntry) -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.3f),
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = Tokens.Spacing.Md),
    ) {
        Column(
            modifier = Modifier.padding(Tokens.Spacing.Sm),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = reply.authorName,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.Primary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = reply.content,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextPrimary,
                    modifier = Modifier.weight(1f),
                )
            }
            // 行内互动行（紧凑：图标 + 计数；与主评论同语义，未接线方传 null 即隐藏）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { onLike(reply.id) }, modifier = Modifier.size(24.dp)) {
                    Icon(
                        if (reply.likedByMe) Icons.Filled.ThumbUp else Icons.Outlined.ThumbUp,
                        contentDescription = null,
                        tint = if (reply.likedByMe) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                        modifier = Modifier.size(14.dp),
                    )
                }
                if (reply.likeCount > 0) {
                    Text(
                        text = "${reply.likeCount}",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (reply.likedByMe) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                    )
                }
                if (onDislike != null) {
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    IconButton(onClick = { onDislike(reply.id) }, modifier = Modifier.size(24.dp)) {
                        Icon(
                            Icons.Outlined.ThumbDown,
                            contentDescription = null,
                            tint = if (reply.dislikedByMe) LoyThemeColors.Error else LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(14.dp),
                        )
                    }
                    if (reply.dislikeCount > 0) {
                        Text(
                            text = "${reply.dislikeCount}",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (reply.dislikedByMe) LoyThemeColors.Error else LoyThemeColors.TextTertiary,
                        )
                    }
                }
                Spacer(Modifier.weight(1f))
                Text(
                    text = "回复",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier
                        .clickable { onReply(reply) }
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                )
            }
        }
    }
}
