package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 药丸式 Tab 栏（对齐 Flutter HarmonyTabBar，替代 M3 TabRow 下划线式选中态）。
 *
 * 收敛说明（ADR-072 P2b）：此前 FollowListScreen / UserProfileScreen / AnalyticsScreen
 * 各持一份逐字相同的私有实现（违反 L2-011），现收编为本组件。
 *
 * - 行高 48dp（对齐 Flutter subNavHeight），透明底，水平 padding 16，Tab 间距 12
 * - 选中 = 品牌色药丸填充 + 白字（15sp titleSmall）；未选中 = 透明底 + 次级文字色
 */
@Composable
fun HarmonyTabRow(
    tabs: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .height(48.dp)
            .padding(horizontal = Tokens.Spacing.Lg),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        tabs.forEachIndexed { index, title ->
            val selected = selectedIndex == index
            Surface(
                onClick = { onSelect(index) },
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                color = if (selected) LoyThemeColors.Primary else Color.Transparent,
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    fontSize = Tokens.Text.TitleTabSize,
                    color = if (selected) Color.White else LoyThemeColors.TextSecondary,
                    modifier = Modifier.padding(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Sm,
                    ),
                )
            }
        }
    }
}
