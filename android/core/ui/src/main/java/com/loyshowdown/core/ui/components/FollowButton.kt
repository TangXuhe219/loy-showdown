package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlinx.coroutines.launch

/**
 * 关注/取消关注按钮（对齐 Flutter lib/widgets/follow_button.dart）。
 *
 * 实际实现效果（对齐 Flutter）：
 * - 未关注：FilledButton「关注」（主 CTA，主色填充）
 * - 已关注：OutlinedButton「已关注」（描边次 CTA）
 * - Loading：禁用 + 局部 CircularProgressIndicator（仅被点击的按钮转圈，
 *   不影响列表其他按钮 —— 组件内部局部状态，不依赖外部共享 loading）
 * - 点击调用 [onToggle]（挂起函数，由调用方实现关注/取关网络请求），
 *   返回是否成功；成功后调用 [onSuccess]（父组件刷新列表 Provider）
 *
 * 设计决策（对齐 Flutter 2026-08-06 注释）：
 * - 组件持有局部 loading 状态：FollowListPage 中存在多个 FollowButton，
 *   若共享同一 loading 状态会导致所有按钮同时转圈；
 * - 遵循 HarmonyOS 设计：FilledButton = 主 CTA，OutlinedButton = 次 CTA；
 * - [compact] 紧凑模式：减小内边距与最小尺寸，用于列表项中的小按钮。
 *
 * 使用方式：
 * ```kotlin
 * FollowButton(
 *     isFollowing = user.isFollowing,
 *     onToggle = { viewModel.toggleFollow(user.accountId) }, // suspend，返回成功与否
 *     onSuccess = { viewModel.refreshList() },
 * )
 * ```
 *
 * ✅ 符合 L1-003（UI 零业务，网络操作由调用方 [onToggle] 承担）、L1-007（令牌化）
 */
@Composable
fun FollowButton(
    isFollowing: Boolean,
    onToggle: suspend () -> Boolean,
    onSuccess: () -> Unit = {},
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    var isLoading by remember(isFollowing) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    val handleClick: () -> Unit = {
        if (!isLoading) {
            scope.launch {
                isLoading = true
                val success = runCatching { onToggle() }.getOrDefault(false)
                isLoading = false
                if (success) onSuccess()
            }
        }
    }

    // Loading 指示器（紧凑模式更小）。
    val loadingIndicator = @Composable {
        CircularProgressIndicator(
            strokeWidth = if (compact) 1.5.dp else 2.dp,
            modifier = Modifier.size(if (compact) 14.dp else 16.dp),
        )
    }

    val contentPadding = if (compact) {
        PaddingValues(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs)
    } else {
        PaddingValues(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm)
    }
    val shape = RoundedCornerShape(Tokens.Radius.Pill)

    if (isFollowing) {
        // 已关注 → OutlinedButton「已关注」（描边次 CTA）。
        OutlinedButton(
            onClick = handleClick,
            enabled = !isLoading,
            shape = shape,
            contentPadding = contentPadding,
            modifier = modifier,
        ) {
            if (isLoading) {
                loadingIndicator()
            } else {
                Text(
                    text = "已关注",
                    style = MaterialTheme.typography.labelMedium,
                )
            }
        }
    } else {
        // 未关注 → FilledButton「关注」（主 CTA）。
        Button(
            onClick = handleClick,
            enabled = !isLoading,
            shape = shape,
            contentPadding = contentPadding,
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
            modifier = modifier,
        ) {
            if (isLoading) {
                loadingIndicator()
            } else {
                Text(
                    text = "关注",
                    style = MaterialTheme.typography.labelMedium,
                )
            }
        }
    }
}
