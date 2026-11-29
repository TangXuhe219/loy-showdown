package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 统一的分区标题组件。
 *
 * 所有页面复用此组件，消除各页面内联实现的样式不一致。
 *
 * 实际实现效果：
 * - 左对齐，左/右内边距 Tokens.Spacing.Md（对齐 Flutter SectionTitle 内边距，
 *   2026-08-21 P1 收敛：Flutter 分区标题 x=32，原 Lg(24) 叠加根 16 内缩到 x=40）
 * - 上 Tokens.Spacing.Sm，下 4dp
 * - 字号 Tokens.Text.BodySmallSize（13sp），字重 SemiBold
 * - 颜色 LoyThemeColors.TextSecondary
 *
 * 使用方式：
 * ```kotlin
 * SectionTitle(title = "设置")
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun SectionTitle(
    title: String,
    modifier: Modifier = Modifier,
) {
    Text(
        text = title,
        // 2026-10-27（ADR-201 D1 对齐 Web SectionTitle）：13sp / w600 / 字距 -0.13，
        // 左缩进 20dp（卡片 16 + 4），修正此前「标题比卡片左 4dp」的错位。
        fontSize = Tokens.Text.BodySecondarySize,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = Tokens.Text.LetterSpacing.Body,
        color = LoyThemeColors.TextSecondary,
        modifier = modifier.padding(
            start = Tokens.Spacing.Xl,
            end = Tokens.Spacing.Md,
            top = Tokens.Spacing.Sm,
            bottom = Tokens.Spacing.Xs,
        ),
    )
}

/**
 * 列表页分区标题（icon 18dp 品牌色 + titleMedium Bold letterSpacing(-0.15).sp）。
 *
 * 对齐 Flutter pet_data_detail_page._buildSectionTitle（icon 18 brand + 8 + titleMedium bold -0.15 fontPrimary）。
 * 供列表页（DataHub / Analytics 等）分区标题使用；水平内边距由外层容器负责
 * （对齐 Flutter ListView h16，与 Android PetDataDetailScreen.SectionHeaderTitle 同款）。
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun SectionHeaderTitle(
    icon: ImageVector,
    title: String,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = LoyThemeColors.Primary,
            modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            letterSpacing = Tokens.Text.LetterSpacing.Body,
            color = LoyThemeColors.TextPrimary,
        )
    }
}
