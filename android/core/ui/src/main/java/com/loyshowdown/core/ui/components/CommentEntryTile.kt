package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.ThumbDown
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.CommentEntry
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 完整样式的评论条目（主评论/评论详情页副评论共用）
 * （对齐 Flutter lib/widgets/comment_entry_tile.dart）。
 *
 * 结构：作者行（头像 + 名称 + 三点菜单）→ 评论内容 → 互动行（时间 + 点赞 + 可选点踩/回复）。
 *
 * 实际实现效果（对齐 Flutter）：
 * - [onToggleLike]：必填，点赞 toggle（参数为评论 ID）；
 * - [onToggleDislike]：非 null 时显示点踩按钮（点踩高亮 warning 色）；
 * - [onReply]：非 null 时显示「回复」按钮（评论详情页「仅展示+点赞」时传 null）；
 * - [onReport] / [onBlock]：同时非 null 且 [showThreeDot]=true 时显示三点菜单；
 * - [onAuthorClick]：非 null 时头像/名称可点击（参数为作者账号 ID）；
 * - 已删除评论：名称显示「已删除」、内容显示「（该评论已删除）」，均三级文本色；
 * - 时间格式化为统一 `yyyy年MM月dd日 HH:mm`（复用 core:common formatIsoTime）；
 * - 头像复用 AuthorAvatar（网络图 + 首字兜底），计数 0 不显示数字。
 *
 * ✅ 符合 L1-003（UI 零业务，动作由调用方接线）、L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun CommentEntryTile(
    comment: CommentEntry,
    onToggleLike: (String) -> Unit,
    onToggleDislike: ((String) -> Unit)? = null,
    onReply: (() -> Unit)? = null,
    onReport: (() -> Unit)? = null,
    onBlock: (() -> Unit)? = null,
    onDelete: (() -> Unit)? = null,
    onAuthorClick: ((String) -> Unit)? = null,
    showThreeDot: Boolean = true,
    modifier: Modifier = Modifier,
) {
    // 三点菜单：举报/拉黑/删除任一接线即显示（删除项仅作者可见，由调用方按 canDelete 传入）。
    val canShowMenu = showThreeDot && (onReport != null || onBlock != null || onDelete != null)

    Column(modifier = modifier) {
        // ── 作者行：头像 + 名称（可点击跳作者主页）+ 三点菜单 ──
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                modifier = if (onAuthorClick != null) {
                    Modifier.clickable { onAuthorClick(comment.authorAccountId) }
                } else {
                    Modifier
                },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AuthorAvatar(
                    avatarUrl = comment.authorAvatarUrl,
                    name = comment.authorName,
                    size = 28.dp,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = if (comment.isDeleted) "已删除" else comment.authorName,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.W500,
                    color = if (comment.isDeleted) {
                        LoyThemeColors.TextTertiary
                    } else {
                        LoyThemeColors.TextPrimary
                    },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.weight(1f))
            if (canShowMenu) {
                CommentMoreMenu(onReport = onReport ?: {}, onBlock = onBlock ?: {}, onDelete = onDelete)
            }
        }

        // ── 评论内容 ──
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = if (comment.isDeleted) "（该评论已删除）" else comment.content,
            style = MaterialTheme.typography.bodyMedium.copy(
                color = if (comment.isDeleted) {
                    LoyThemeColors.TextTertiary
                } else {
                    LoyThemeColors.TextSecondary
                },
                lineHeight = (Tokens.Text.BodySize.value * 1.4f).sp,
            ),
        )

        // ── 互动行（时间 + 点赞 + 可选点踩/回复） ──
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                // 统一时间格式（yyyy年MM月dd日 HH:mm）与 createdAt 绑定，包 remember 缓存（评论列表滚动时避免重复解析）。
                text = remember(comment.createdAt) { formatIsoTime(comment.createdAt) },
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.weight(1f))

            // 点赞（已点赞高亮主色）。
            Row(
                modifier = Modifier.clickable { onToggleLike(comment.id) },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = if (comment.likedByMe) {
                        Icons.Default.Favorite
                    } else {
                        Icons.Default.FavoriteBorder
                    },
                    contentDescription = "点赞",
                    tint = if (comment.likedByMe) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(14.dp),
                )
                if (comment.likeCount > 0) {
                    Spacer(Modifier.width(Tokens.Spacing.Chip))
                    Text(
                        text = "${comment.likeCount}",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (comment.likedByMe) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                    )
                }
            }

            // 点踩（可选，点踩高亮 warning 色）。
            if (onToggleDislike != null) {
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Row(
                    modifier = Modifier.clickable { onToggleDislike(comment.id) },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = if (comment.dislikedByMe) {
                            Icons.Default.ThumbDown
                        } else {
                            Icons.Outlined.ThumbDown
                        },
                        contentDescription = "点踩",
                        tint = if (comment.dislikedByMe) {
                            LoyThemeColors.Warning
                        } else {
                            LoyThemeColors.TextTertiary
                        },
                        modifier = Modifier.size(14.dp),
                    )
                    if (comment.dislikeCount > 0) {
                        Spacer(Modifier.width(Tokens.Spacing.Chip))
                        Text(
                            text = "${comment.dislikeCount}",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (comment.dislikedByMe) {
                                LoyThemeColors.Warning
                            } else {
                                LoyThemeColors.TextTertiary
                            },
                        )
                    }
                }
            }

            // 回复（可选，已删除评论不显示）。
            if (onReply != null && !comment.isDeleted) {
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Text(
                    text = "回复",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier
                        .clickable(onClick = onReply)
                        .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
                )
            }
        }
    }
}
