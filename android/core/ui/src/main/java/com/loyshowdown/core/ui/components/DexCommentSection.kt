package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.DexComment
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 图鉴评论区容器（对齐 Flutter DexCommentSectionWidget，ADR-024）。
 *
 * 精灵详情页（targetType='pet'）与技能详情页（targetType='skill'）共享，
 * targetType / targetId 由调用方 ViewModel（DexCommentViewModel.loadComments）
 * 参数化加载，本组件只负责渲染与登录态交互守卫。
 *
 * - 复用通用 [CommentSection] 渲染（CommentEntry 泛化，DexComment 协变兼容）
 * - 发评论/点赞前置登录态判断：未登录弹「登录后操作」引导对话框（对齐 Flutter
 *   requireLogin + _showLoginGuideDialog），「去登录」跳转登录页
 * - B4-8（检查表 L134 清偿）：回复（含回复指示条 + 副评论挂主评论）/点踩/删除
 *   入口接通（VM toggleDislike/deleteComment/postComment(parent) 既有能力接 UI，
 *   对齐 Web DexCommentSection 全操作面）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun DexCommentSectionHost(
    dexComments: List<DexComment>,
    onCommentRequireLogin: () -> Boolean,
    onOpenLogin: () -> Unit,
    onSend: (String) -> Unit,
    onToggleLike: (String) -> Unit,
    /**
     * B4-8（检查表 L134 清偿）：回复/点踩/删除入口（VM toggleDislike/deleteComment/
     * postComment(parent) 既有能力接 UI；对齐 Web DexCommentSection 全操作面）。
     * [onReplyTo] 入参 = (内容, parentCommentId)；parent 已按「回复副评论挂主评论」
     * 口径在组件内解析（对齐 Web rootId 语义）。
     */
    onReplyTo: ((content: String, parentCommentId: String) -> Unit)? = null,
    onToggleDislike: ((String) -> Unit)? = null,
    onDelete: ((String) -> Unit)? = null,
    canDeleteComment: ((com.loyshowdown.core.data.model.CommentEntry) -> Boolean)? = null,
    modifier: Modifier = Modifier,
) {
    var showLoginDialog by remember { mutableStateOf(false) }
    var loginAction by remember { mutableStateOf("评论") }
    // 回复目标（B4-8）：点「回复」→ 行内显示回复指示条，发送走 onReplyTo(parent)。
    var replyTarget by remember { mutableStateOf<DexComment?>(null) }

    // 交互守卫：已登录直接执行，未登录弹登录引导（对齐 Flutter requireLogin(actionName)）
    fun guard(actionName: String, action: () -> Unit) {
        if (onCommentRequireLogin()) {
            action()
        } else {
            loginAction = actionName
            showLoginDialog = true
        }
    }

    if (showLoginDialog) {
        AlertDialog(
            onDismissRequest = { showLoginDialog = false },
            icon = { Icon(Icons.Filled.Lock, contentDescription = null, tint = LoyThemeColors.Primary) },
            title = { Text("登录后$loginAction") },
            text = { Text("匿名用户可浏览评论，${loginAction}需要登录账号。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        showLoginDialog = false
                        onOpenLogin()
                    },
                ) {
                    Text("去登录", color = LoyThemeColors.Primary)
                }
            },
            dismissButton = {
                TextButton(onClick = { showLoginDialog = false }) {
                    Text("取消", color = LoyThemeColors.TextSecondary)
                }
            },
        )
    }

    Column(modifier = modifier) {
        // 回复指示条（B4-8，对齐 Web replyTarget 指示条：正在回复 @作者 ✕）。
        replyTarget?.let { target ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = Tokens.Spacing.Chip),
            ) {
                Text(
                    text = "正在回复 @${target.authorName}",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { replyTarget = null }) {
                    Text("取消", style = MaterialTheme.typography.labelSmall, color = LoyThemeColors.TextSecondary)
                }
            }
        }
        CommentSection(
            comments = dexComments,
            // 2026-11-03 走查修复：宿主页（精灵/技能详情）右下角有 BackToTopFab，输入行
            // 「发送」按钮原被浮球遮挡（点击命中浮球）⇒ 右侧让位浮球直径(56dp)+边距(16dp)。
            inputEndPadding = 72.dp,
            onLike = { id -> guard("点赞") { onToggleLike(id) } },
            // B4-8：回复/点踩/删除入口接通（VM toggleDislike/deleteComment/postComment(parent)
            // 既有能力接 UI；对齐 Web DexCommentSection 全操作面）。
            onReply = { comment -> guard("回复") { replyTarget = comment as? DexComment } },
            onDislike = onToggleDislike?.let { cb -> { id: String -> guard("点踩") { cb(id) } } },
            onDelete = onDelete?.let { cb ->
                { comment: com.loyshowdown.core.data.model.CommentEntry ->
                    if (canDeleteComment?.invoke(comment) != false) cb(comment.id)
                }
            },
            canDelete = canDeleteComment,
            onSendComment = { content ->
                guard("评论") {
                    val t = replyTarget
                    if (t != null && onReplyTo != null) {
                        // 回复副评论也挂主评论（对齐 Web rootId = parentCommentId ?: id）。
                        onReplyTo(content, t.parentCommentId ?: t.id)
                        replyTarget = null
                    } else {
                        onSend(content)
                    }
                }
            },
        )
    }
}
