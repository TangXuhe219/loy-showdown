package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Reply
import androidx.compose.material.icons.filled.Send
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.ThumbDown
import androidx.compose.material.icons.filled.ThumbDownOffAlt
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.CommentEntry
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 广场投稿详情底部快捷功能栏（评论输入框 + 点赞/点踩/复制/分享，对齐 Flutter _buildBottomBar）。
 *
 * 通用组件：阵容广场详情（PlazaLineupDetailScreen）与精灵配置投稿详情
 * （PlazaPetBuildDetailScreen）共用（L2-011，2026-09-01 从 PlazaLineupDetailScreen 抽取）。
 *
 * 实际实现效果（对齐 Flutter pet_build_detail_page / plaza_lineup_detail_page 底部栏）：
 * - 评论输入框占左 50%（pill 灰底无边线 + send 后缀），回复模式显示「正在回复 @xx」指示条
 * - 右侧 4 个互动按钮占右 50% 等宽（点赞显示计数 / 点踩不显示数字 / 复制显示次数 / 分享）
 * - 互动状态（likedByMe 等）由调用方传入（Rust 详情响应无个性化状态，客户端本地维护）
 *
 * ✅ 符合 L1-003（UI 零业务）、L2-011（组件复用）
 */
@Composable
fun PlazaBottomBar(
    commentText: String,
    replyTarget: CommentEntry?,
    onCommentChange: (String) -> Unit,
    onCancelReply: () -> Unit,
    onSendComment: () -> Unit,
    liked: Boolean,
    likeCount: Int,
    disliked: Boolean,
    copyCount: Int,
    isActionLoading: Boolean,
    onToggleLike: () -> Unit,
    onToggleDislike: () -> Unit,
    onCopy: () -> Unit,
    onShare: () -> Unit,
    shareCount: Int? = null,
) {
    Surface(
        shadowElevation = 8.dp,
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column {
            // 回复模式指示条（对齐 Flutter：reply 图标 + 「正在回复 @xx」 + close 取消）。
            if (replyTarget != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Lg),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        Icons.Default.Reply,
                        contentDescription = null,
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(14.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = "正在回复 @${replyTarget.authorName}",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.Primary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = onCancelReply) {
                        Icon(
                            Icons.Default.Close,
                            contentDescription = "取消回复",
                            tint = LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // 评论输入框（占左侧 50%，filled 灰底 pill 无边线 + send 后缀，对齐 Flutter）。
                OutlinedTextField(
                    value = commentText,
                    onValueChange = onCommentChange,
                    placeholder = {
                        Text(
                            text = if (replyTarget != null) "回复 @${replyTarget.authorName}..." else "写评论...",
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    },
                    trailingIcon = {
                        Icon(
                            Icons.Default.Send,
                            contentDescription = "发送",
                            tint = if (commentText.isNotEmpty()) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(18.dp),
                        )
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = androidx.compose.ui.graphics.Color.Transparent,
                        unfocusedBorderColor = androidx.compose.ui.graphics.Color.Transparent,
                        focusedContainerColor = LoyThemeColors.SurfaceSecondary,
                        unfocusedContainerColor = LoyThemeColors.SurfaceSecondary,
                    ),
                    textStyle = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.weight(1f),
                )

                Spacer(Modifier.width(Tokens.Spacing.Sm))

                // 右侧 4 个互动按钮（占右侧 50%，等宽均分；对齐 Flutter _IconButtonWithCount）。
                Row(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.SpaceEvenly,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // 点赞（toggle，显示计数）。
                    PlazaIconButtonWithCount(
                        icon = if (liked) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                        count = likeCount,
                        active = liked,
                        enabled = !isActionLoading,
                        onClick = onToggleLike,
                    )
                    // 点踩（toggle，不显示数字，对齐 Flutter count: null）。
                    PlazaIconButtonWithCount(
                        icon = if (disliked) Icons.Default.ThumbDown else Icons.Default.ThumbDownOffAlt,
                        count = null,
                        active = disliked,
                        enabled = !isActionLoading,
                        onClick = onToggleDislike,
                    )
                    // 复制（显示复制次数）。
                    PlazaIconButtonWithCount(
                        icon = Icons.Default.ContentCopy,
                        count = copyCount,
                        active = false,
                        enabled = true,
                        onClick = onCopy,
                    )
                    // 分享（显示分享次数；系统分享 Intent 由调用方实现）。
                    PlazaIconButtonWithCount(
                        icon = Icons.Default.Share,
                        count = shareCount,
                        active = false,
                        enabled = true,
                        onClick = onShare,
                    )
                }
            }
        }
    }
}

/**
 * 底部栏图标按钮（带计数，0 不显示数字；对齐 Flutter _IconButtonWithCount）。
 *
 * 固定按钮高度（图标行 + 数字行 14dp 恒占位），四个按钮高度一致、图标垂直位置统一。
 */
@Composable
fun PlazaIconButtonWithCount(
    icon: ImageVector,
    count: Int?,
    active: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .height(44.dp)
            .clickable(enabled = enabled, onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = if (active) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
            modifier = Modifier.size(20.dp),
        )
        Box(modifier = Modifier.height(14.dp)) {
            if (count != null && count > 0) {
                Text(
                    text = "$count",
                    fontSize = Tokens.Text.TinySize,
                    color = if (active) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}
