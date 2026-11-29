package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 技能筛选标签栏（水平滚动标签）。
 *
 * 从 PetBuildEdit 和 TeamEdit 的内联实现中抽取的共享组件。
 *
 * 实际实现效果：
 * - 水平滚动的筛选标签（横向 ScrollView）
 * - 选中态：品牌色底（15% 透明度）+ 品牌色边框
 * - 未选中态：透明底 + 分割线色边框
 * - 右侧关闭按钮
 *
 * 使用方式：
 * ```kotlin
 * SkillFilterBar(
 *     filterLabels = listOf("全部", "基础", "技能石", "血脉"),
 *     selectedIndex = selectedIndex,
 *     onChanged = { index -> /* 切换筛选 */ },
 *     onClose = { /* 关闭面板 */ },
 * )
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun SkillFilterBar(
    filterLabels: List<String>,
    selectedIndex: Int,
    onChanged: (Int) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(LoyThemeColors.Surface)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            filterLabels.forEachIndexed { index, label ->
                val isSelected = selectedIndex == index
                val chipColor = LoyThemeColors.Primary

                Box(
                    modifier = Modifier
                        .clickable { onChanged(index) }
                        .background(
                            color = if (isSelected) chipColor.copy(alpha = 0.15f) else Color.Transparent,
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        )
                        .border(
                            width = 1.dp,
                            color = if (isSelected) chipColor else LoyThemeColors.Divider,
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        )
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                ) {
                    Text(
                        text = label,
                        fontSize = Tokens.Text.LabelMediumSize,
                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (isSelected) chipColor else LoyThemeColors.TextSecondary,
                    )
                }
            }
        }

        IconButton(
            onClick = onClose,
            modifier = Modifier.size(32.dp),
        ) {
            Icon(
                Icons.Default.Close,
                contentDescription = "关闭",
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}