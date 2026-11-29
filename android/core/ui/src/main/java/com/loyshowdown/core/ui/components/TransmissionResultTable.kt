package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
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
import androidx.compose.material.icons.filled.TableChart
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.TransmissionResult
import com.loyshowdown.core.ui.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 传动模拟结果表格（初始 + N 回合逐回合位置变化，带传动技能单元格主色高亮）。
 *
 * 2026-11-25 · ADR-408 AD-1：自工具页 `TransmissionScreen` 抽出为共享组件，
 * 两处消费——工具页「传动模拟」（自带卡片 + 标题行）与配队编辑技能 tab 的内嵌折叠区
 * （外层已有折叠摘要行，故 `showTitle = false` + `wrapInCard = false`，表格直接嵌在
 * 配队卡内）。**表格逐格数值完全来自引擎结果 [TransmissionResult]，组件内零计算**
 * （L1-003 / L1-016）。
 *
 * 实际渲染效果：
 * - 表头 = 「回合」+ 1..4 号位（4 列等权，位置列宽 1.5 倍）；
 * - 首行「初始」+ 每自然回合一行「第 N 回合」，奇数行交替浅底；
 * - 单元格 = 技能名（带传动的技能主色 + 下方「传动X」标签）；
 * - `lastChangedRound == 0`（全程排列不变）时不画表格，只出一句「位置不会变化」。
 *
 * @param showTitle 是否渲染「位置变化表格」标题行 + 右侧稳定提示（工具页 true；
 *                  配队内嵌 false，稳定信息由外层摘要行承担）
 * @param wrapInCard 是否自带白底圆角卡片（工具页 true；嵌在配队卡内 false）
 */
@Composable
fun TransmissionResultTable(
    result: TransmissionResult,
    modifier: Modifier = Modifier,
    showTitle: Boolean = true,
    wrapInCard: Boolean = true,
) {
    if (wrapInCard) {
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐工具页卡片）。
        Surface(
            modifier = modifier
                .fillMaxWidth()
                .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
            shape = RoundedCornerShape(Tokens.Radius.Xl),
            color = MaterialTheme.colorScheme.surface,
        ) {
            TransmissionResultTableBody(result = result, showTitle = showTitle)
        }
    } else {
        TransmissionResultTableBody(
            result = result,
            showTitle = showTitle,
            modifier = modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun TransmissionResultTableBody(
    result: TransmissionResult,
    showTitle: Boolean,
    modifier: Modifier = Modifier,
) {
    // 位置稳定提示（工具页标题行右侧；嵌入形态不渲染）。
    val roundCount = result.roundStates.size
    val hint: String? = when {
        result.lastChangedRound == 0 -> stringResource(R.string.transmission_position_stable)
        result.lastChangedRound < roundCount -> stringResource(
            R.string.transmission_position_stable_after_fmt,
            result.lastChangedRound,
        )
        else -> null
    }

    Column(modifier = modifier.padding(Tokens.Spacing.Md)) {
        if (showTitle) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Default.TableChart,
                    contentDescription = null,
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.transmission_table_title),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                if (hint != null) {
                    Text(
                        text = hint,
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
        if (result.lastChangedRound == 0) {
            Text(
                text = stringResource(R.string.transmission_no_effect_hint),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
            return@Column
        }
        // 表头：回合 × 位置
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(LoyThemeColors.Primary.copy(alpha = 0.06f)),
        ) {
            Text(
                text = stringResource(R.string.transmission_round_col),
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.Bold,
                modifier = Modifier
                    .weight(1f)
                    .padding(Tokens.Spacing.Sm),
            )
            for (pos in 1..4) {
                Text(
                    text = stringResource(R.string.transmission_slot_no_fmt, pos),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .weight(1.5f)
                        .padding(Tokens.Spacing.Sm),
                )
            }
        }
        // 初始状态行（index 0 = 偶数行，无背景）
        TransmissionStateRow(
            state = result.initialState,
            label = stringResource(R.string.transmission_initial_state),
        )
        HorizontalDivider(color = LoyThemeColors.Divider)
        // 每回合结果（奇数行交替背景）
        result.roundStates.forEachIndexed { index, state ->
            val overallIndex = index + 1 // +1 因为初始状态占 index 0
            TransmissionStateRow(
                state = state,
                label = stringResource(R.string.transmission_round_label_fmt, index + 1),
                modifier = if (overallIndex % 2 == 1) {
                    Modifier.background(LoyThemeColors.SurfaceSecondary)
                } else {
                    Modifier
                },
            )
            if (index < result.roundStates.size - 1) {
                HorizontalDivider(color = LoyThemeColors.Divider)
            }
        }
    }
}
