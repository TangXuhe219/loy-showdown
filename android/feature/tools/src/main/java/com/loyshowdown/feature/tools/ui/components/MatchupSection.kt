/**
 * DataHub 对位胜率板块（ADR-060 v1.9 遗留处理 · meta 天敌榜查询形态，Android 端）。
 *
 * 选一只精灵 → /analytics/matchups?pet_name=X → 胜率升序（天敌优先：X 打谁最输）。
 * 数据 = 实战对位矩阵（matchup_matrix，minSamples=5 服务端已滤），单一真相源 Rust 引擎
 * 消费的实战统计（L1-018/L1-016）。
 *
 * 合规：L1-003（UI 仅渲染）/ L2-005（const 优先）/ 属性色仅数据可视化。
 */
package com.loyshowdown.feature.tools.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/** 对位板块状态参数（DataHubScreen 组装传入，保持组件无 VM 依赖）。 */
data class MatchupUiState(
    val petNames: List<String>,
    val selectedPet: String?,
    val entries: List<MatchupRow>,
    val loading: Boolean,
    val failed: Boolean,
)

data class MatchupRow(
    val opponent: String,
    val totalMatches: Int,
    val winRate: Double,
    /** ADR-176 修订：玩家口径（本侧 vs 对方）与展示闸。 */
    val winRatePlayer: Double? = null,
    val winRateSufficient: Boolean? = null,
) {
    val effectiveWinRate: Double
        get() = winRatePlayer ?: winRate

    val winRateDisplay: String
        get() = if (winRateSufficient == false) "—" else "%.1f%%".format(effectiveWinRate * 100)
}

/**
 * 对位胜率分区（LazyListScope 扩展，对齐 petTierSections/petWinRateUsageSections 惯例）。
 * 选择器默认取使用率首位精灵（由调用方在进入子 Tab 时触发 selectMatchupPet）。
 */
fun LazyListScope.matchupSections(state: MatchupUiState, onSelectPet: (String) -> Unit) {
    item(key = "matchup_selector") {
        PetSelectorButton(
            petNames = state.petNames.take(50),
            selected = state.selectedPet,
            expandedAllowed = true,
            onSelect = onSelectPet,
        )
    }
    if (state.loading) {
        item(key = "matchup_loading") {
            // 对位区块首次加载：结构骨架行占位（对齐 ADR-239 加载态收敛；failed 分支为
            // 错误态文案，不属加载态，保持不动）。
            SkeletonListRows(
                rows = 3,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Xxl),
            )
        }
    } else if (state.failed) {
        item(key = "matchup_failed") {
            Box(Modifier.fillMaxWidth().padding(Tokens.Spacing.Xxl), contentAlignment = Alignment.Center) {
                Text(text = "对位数据加载失败（可能样本不足）", fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.Error)
            }
        }
    } else if (state.entries.isEmpty()) {
        item(key = "matchup_empty") {
            Box(Modifier.fillMaxWidth().padding(Tokens.Spacing.Xxl), contentAlignment = Alignment.Center) {
                Text(text = "暂无对位数据", fontSize = Tokens.Text.BodySecondarySize, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    } else {
        item(key = "matchup_header") {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(LoyThemeColors.SurfaceSecondary, RoundedCornerShape(Tokens.Radius.Md))
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(text = "天敌优先（它打谁最输）", fontSize = Tokens.Text.CaptionSecondarySize, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(text = "场次 / 胜率", fontSize = Tokens.Text.CaptionSecondarySize, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        items(state.entries, key = { it.opponent }) { row ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { }
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(text = row.opponent, fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md)) {
                    Text(text = "${row.totalMatches}", fontSize = Tokens.Text.BodySecondarySize, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(
                        text = row.winRateDisplay,
                        fontSize = Tokens.Text.TitleSmallSize,
                        fontWeight = FontWeight.SemiBold,
                        color = if (row.winRateSufficient == false) {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        } else if (row.effectiveWinRate >= 0.5) {
                            LoyThemeColors.Success
                        } else {
                            LoyThemeColors.Error
                        },
                    )
                }
            }
        }
    }
}

/** 精灵选择按钮 + 下拉（Top-50 使用率；展开列表限高滚动）。 */
@Composable
private fun PetSelectorButton(
    petNames: List<String>,
    selected: String?,
    expandedAllowed: Boolean,
    onSelect: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { expanded = true }) {
            Text(text = selected?.ifEmpty { "选择精灵" } ?: "选择精灵", fontSize = Tokens.Text.BodySecondarySize)
        }
        DropdownMenu(expanded = expanded && expandedAllowed, onDismissRequest = { expanded = false }) {
            Box(Modifier.heightIn(max = 360.dp)) {
                LazyColumn {
                    items(petNames) { name ->
                        DropdownMenuItem(
                            text = { Text(text = name, fontSize = Tokens.Text.BodySecondarySize) },
                            onClick = {
                                expanded = false
                                onSelect(name)
                            },
                        )
                    }
                }
            }
        }
    }
}
