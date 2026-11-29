package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import com.loyshowdown.core.data.model.TransmissionState
import com.loyshowdown.core.ui.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 传动模拟表格的「单行状态」渲染（初始行 / 每回合行）。
 *
 * 2026-11-25 · ADR-408 AD-1：自 [TransmissionResultTable] 拆出（单组件行数纪律 L2-008），
 * 语义不变：回合标签 + 4 个位置单元格；带传动的技能名主色显示并在下方附「传动X」小字。
 * 零计算——逐格数值直接取引擎结果 [TransmissionState]。
 */

/** 单行状态（回合标签 + 4 个位置单元格；带传动技能名主色 + 「传动X」小字）。 */
@Composable
internal fun TransmissionStateRow(
    state: TransmissionState,
    label: String,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier
                .weight(1f)
                .padding(start = Tokens.Spacing.Sm),
        )
        state.slots.forEach { slot ->
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
                modifier = Modifier.weight(1.5f),
            ) {
                Text(
                    text = slot.skillName,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Medium,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    color = if (slot.hasTransmission) LoyThemeColors.Primary
                    else MaterialTheme.colorScheme.onSurface,
                )
                if (slot.hasTransmission) {
                    Text(
                        text = stringResource(R.string.transmission_has_fmt, slot.transmission),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.Primary,
                    )
                }
            }
        }
    }
}
