package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 区块标题（B4 UI 基座 · 2026-10-27）：左对齐粗标题 + 可选右侧动作，
 * 底部 1dp 分割线（对齐 Web 页面「1.5px borderStrong 分区线」语言，ADR-201 D1）。
 *
 * @param title 区块标题（titleMedium 档）
 * @param actionText 右侧动作文案（与 [onAction] 成对提供才渲染）
 * @param showDivider 标题下是否画分区线（默认 true；紧凑堆叠场景可关）
 */
@Composable
fun LoySectionHeader(
    title: String,
    modifier: Modifier = Modifier,
    actionText: String? = null,
    onAction: (() -> Unit)? = null,
    showDivider: Boolean = true,
) {
    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
                modifier = Modifier.weight(1f),
            )
            if (actionText != null && onAction != null) {
                TextButton(onClick = onAction) {
                    Text(
                        text = actionText,
                        style = MaterialTheme.typography.labelLarge,
                        color = LoyThemeColors.Primary,
                    )
                }
            }
        }
        if (showDivider) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(1.dp)
                    .background(LoyThemeColors.DividerStrong),
            )
        }
    }
}
