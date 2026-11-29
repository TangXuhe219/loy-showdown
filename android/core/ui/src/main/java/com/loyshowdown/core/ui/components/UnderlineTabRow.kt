package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 下划线式 Tab 行（2026-10-27 · ADR-201 D1 对齐 Web PartyHub/Analytics 的 Tab 形态）。
 *
 * Web 基准：`padding: 10px 18px` + 选中 2px 主色底边 + 容器 1px 底边 + 16px 下距。
 * 与既有药丸 `HarmonyTabRow` 并存：药丸用于设置内筛选，页级主 Tab 统一用本组件。
 */
@Composable
fun UnderlineTabRow(
    tabs: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxWidth()) {
        Row(modifier = Modifier.fillMaxWidth()) {
            tabs.forEachIndexed { index, title ->
                val selected = index == selectedIndex
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clickable { onSelect(index) }
                        .padding(vertical = 10.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = title,
                        fontSize = Tokens.Text.BodySmallSize,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                    )
                }
            }
        }
        // 容器底线 1dp + 选中项 2dp（对齐 Web：`border-bottom:1px` + active `2px`）。
        // 此前未选中段也画 2dp 灰线，整条底线看起来 2dp 且被切成三段（ADR-278 D5）。
        Box(modifier = Modifier.fillMaxWidth().height(2.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.BottomCenter),
            ) {
                tabs.forEach { _ ->
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(1.dp)
                            .background(LoyThemeColors.Divider),
                    )
                }
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.BottomCenter),
            ) {
                tabs.forEachIndexed { index, _ ->
                    val selected = index == selectedIndex
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(if (selected) 2.dp else 0.dp)
                            .background(if (selected) LoyThemeColors.Primary else Color.Transparent),
                    )
                }
            }
        }
    }
}
