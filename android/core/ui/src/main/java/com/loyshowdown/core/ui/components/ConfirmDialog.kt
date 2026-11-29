package com.loyshowdown.core.ui.components

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import com.loyshowdown.core.ui.theme.LoyThemeColors

/**
 * 统一的确认对话框工具函数。
 *
 * 消除各页面重复的 AlertDialog 删除确认代码。
 *
 * 使用方式：
 * ```kotlin
 * var showDialog by remember { mutableStateOf(false) }
 * if (showDialog) {
 *     ConfirmDialog(
 *         title = "删除队伍",
 *         message = "确定删除\"${team.name}\"吗？",
 *         onConfirm = { deleteTeam(team.id); showDialog = false },
 *         onDismiss = { showDialog = false },
 *     )
 * }
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun ConfirmDialog(
    title: String,
    message: String,
    confirmLabel: String = "删除",
    dismissLabel: String = "取消",
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(text = title) },
        text = { Text(text = message) },
        confirmButton = {
            TextButton(
                onClick = onConfirm,
            ) {
                Text(
                    text = confirmLabel,
                    color = LoyThemeColors.Error,
                )
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(text = dismissLabel)
            }
        },
    )
}