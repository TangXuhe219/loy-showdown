package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors

/**
 * 评论三点菜单（举报 / 加入黑名单 / 删除），主评论与副评论共用
 * （对齐 Flutter lib/widgets/comment_more_menu.dart）。
 *
 * 实际实现效果（对齐 Flutter）：
 * - 更多图标 16dp + 三级文本色（低调展示），图标按钮 28dp 命中区；
 * - 下拉菜单：「举报」→ [onReport]、「加入黑名单」→ [onBlock]，[onDelete] 非空时追加「删除」项；
 * - 举报：服务端暂无评论举报端点，由调用方提示「开发中」；
 *   加入黑名单：调用方复用 SocialNotifier.blockUser（服务端拉黑接口）；
 *   删除：调用方校验作者身份后接线（DELETE /social/article-comments/{id}）。
 *
 * ✅ 符合 L1-003（UI 零业务，动作由调用方接线）、L1-007（令牌化）、L2-011（组件复用）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CommentMoreMenu(
    onReport: () -> Unit,
    onBlock: () -> Unit,
    onDelete: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    var expanded by remember { mutableStateOf(false) }

    Box(modifier = modifier) {
        IconButton(
            onClick = { expanded = true },
            modifier = Modifier.size(28.dp),
        ) {
            Icon(
                imageVector = Icons.Default.MoreVert,
                contentDescription = "更多操作",
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(16.dp),
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            modifier = Modifier.align(Alignment.TopEnd),
        ) {
            if (onDelete != null) {
                DropdownMenuItem(
                    text = { Text("删除") },
                    onClick = {
                        expanded = false
                        onDelete()
                    },
                )
            }
            DropdownMenuItem(
                text = { Text("举报") },
                onClick = {
                    expanded = false
                    onReport()
                },
            )
            DropdownMenuItem(
                text = { Text("加入黑名单") },
                onClick = {
                    expanded = false
                    onBlock()
                },
            )
        }
    }
}
