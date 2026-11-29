package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.TransmissionResult
import com.loyshowdown.core.ui.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 配队编辑技能 tab 内嵌的「传动模拟 · 5 回合位置变化」折叠区状态（ADR-408 AD-1）。
 *
 * 触发判定与模拟计算全部在宿主 ViewModel（配队编辑 `TeamEditViewModel`）：
 * - 仅当 4 个技能槽全满且任一技能 `transmission > 0` 时，VM 才发布非 null 本状态；
 * - 宿主据此渲染本区块，否则整块不渲染（与工具页「4 槽全满才自动计算」同口径）。
 */
data class TransmissionPreviewState(
    /** 引擎模拟结果（null = 计算中或不可用，按 [isComputing] / [unavailable] 区分）。 */
    val result: TransmissionResult? = null,
    /** 带传动技能数（摘要行「N 个技能带传动」）。 */
    val transmissionCount: Int = 0,
    /** 引擎调用在途（摘要行显示「计算中」）。 */
    val isComputing: Boolean = false,
    /** 引擎导出不可用（旧 .so 缺 `transmissionSimulateJson` / 解析失败；显式降级提示）。 */
    val unavailable: Boolean = false,
)

/**
 * 传动模拟内嵌卡片（ADR-408 AD-1；2026-11-28 v1.1 修订）。
 *
 * 当前实际实现效果（v1.1）：
 * - **默认展开**：进技能 tab 直接看到初始 + 5 回合逐回合位置表（标题行点击可收起），
 *   与工具页**同一** [TransmissionResultTable]（`showTitle = false` / `wrapInCard = false`），
 *   带传动技能单元格主色高亮；结果未就绪时只显示摘要行，不画空表；
 * - 摘要行 =「N 个技能带传动 · 末次变化第 X 回合」；`lastChangedRound == 0`
 *   时为「N 个技能带传动 · 全程排列不变」；
 * - **v1.1 移除「打开完整传动模拟」出口**：工具页并无锁槽/覆写等额外能力，跳过去等于
 *   让用户重选一遍技能（用户 2026-11-28：「跳转另一个页面就没有什么意义了」）；
 *   工具页路由保留（术语弹窗 / 工具 Hub 入口仍可用）；
 * - 引擎不可用时只显示一句降级提示，**不**显示「位置不变」（L1-019 禁静默近似）。
 *
 * 本组件零业务计算：摘要里的 N / X 直接取宿主传入的引擎结果值；技能自动代入当前 4 槽
 * （宿主 VM 按槽序组装入参，拖动排序后重算）。
 */
@Composable
fun TransmissionPreviewSection(
    state: TransmissionPreviewState,
    modifier: Modifier = Modifier,
) {
    // 默认展开（v1.1）；区块离开组合（触发条件消失）后重建 → 再次出现仍默认展开。
    var expanded by remember { mutableStateOf(true) }
    val result = state.result
    val canExpand = result != null && !state.unavailable

    val summary = when {
        state.unavailable -> stringResource(R.string.transmission_preview_unavailable)
        result == null || state.isComputing -> stringResource(R.string.transmission_preview_computing)
        result.lastChangedRound == 0 -> stringResource(
            R.string.transmission_preview_stable_fmt,
            state.transmissionCount,
        )
        else -> stringResource(
            R.string.transmission_preview_summary_fmt,
            state.transmissionCount,
            result.lastChangedRound,
        )
    }

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = LoyThemeColors.Primary.copy(alpha = 0.04f),
    ) {
        Column(
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Sm,
                vertical = Tokens.Spacing.Xs,
            ),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .clickable(enabled = canExpand) { expanded = !expanded }
                    .padding(vertical = Tokens.Spacing.Xs),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Start,
            ) {
                Icon(
                    imageVector = Icons.Default.SwapVert,
                    contentDescription = null,
                    tint = if (state.unavailable) LoyThemeColors.TextTertiary else LoyThemeColors.Primary,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = summary,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = if (state.unavailable) LoyThemeColors.TextTertiary
                    else LoyThemeColors.Primary,
                    modifier = Modifier.weight(1f),
                )
                if (canExpand) {
                    Icon(
                        imageVector = if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                        contentDescription = stringResource(
                            if (expanded) R.string.transmission_preview_collapse
                            else R.string.transmission_preview_expand,
                        ),
                        tint = LoyThemeColors.TextSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
            if (expanded && result != null && !state.unavailable) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                TransmissionResultTable(
                    result = result,
                    showTitle = false,
                    wrapInCard = false,
                )
            }
        }
    }
}
