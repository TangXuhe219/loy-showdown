package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 统一列表行（B4 UI 基座 · 2026-10-27）：图标 + 标题/副标题 + 尾槽，
 * 替代 89 个页面私有 `*Row` 的重复装配（L2-011；对齐 Web SettingsRow 形态）。
 *
 * @param leading 前置图标（null = 无；调用方可换 Composable 槽位版本 [LoyListRowContent]）
 * @param title 主标题（bodyLarge 档）
 * @param subtitle 副标题（bodySmall 档弱灰；null = 不显示）
 * @param trailingText 尾部文本（如「已开启」；与 [trailing] 互斥，trailing 优先）
 * @param onClick 点击回调（非空 = 整行可点 + 自动补右箭头）
 */
@Composable
fun LoyListRow(
    title: String,
    modifier: Modifier = Modifier,
    leading: ImageVector? = null,
    subtitle: String? = null,
    trailingText: String? = null,
    trailing: (@Composable () -> Unit)? = null,
    titleColor: Color = LoyThemeColors.TextPrimary,
    onClick: (() -> Unit)? = null,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
    ) {
        if (leading != null) {
            Icon(
                imageVector = leading,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(22.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Md))
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = titleColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.padding(top = 2.dp),
                )
            }
        }
        when {
            trailing != null -> trailing()
            trailingText != null -> Text(
                text = trailingText,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
        if (onClick != null) {
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Icon(
                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}
