package com.loyshowdown.feature.tools.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.SPEED_IV_USER_OPTIONS
import com.loyshowdown.core.data.model.SpeedNatureLevel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R

/**
 * 速度配置选择器（性格三档 + 速度个体 0/7/8/9/10）—— 定位浮窗与对比弹窗共用。
 *
 * 对齐 Web `src/components/speedCompare/SpeedConfigSelector.tsx`（chip 行结构 + 选中态视觉）：
 * - 性格档位：加速 / 中性 / 减速（[SpeedNatureLevel]），默认加速；
 * - 速度个体：用户视角 0/7/8/9/10（[SPEED_IV_USER_OPTIONS]，`0` = 未加个体），默认 10；
 * - chip 选中态 = 主色描边 + 主色淡底（[LoyThemeColors.PrimarySoft]）+ 主色加粗文字，
 *   视觉逐项对齐同仓 [com.loyshowdown.core.ui.components.IvSelector] 的 `IvOptionChip`。
 *
 * 组件只上报选择（L1-003：UI 零业务），档位→性格名→速度值的换算全部由 ViewModel 经
 * Rust Core 完成（L1-018：数值规则单一真相源）；速度加成作为用户推演参数另由
 * [SpeedBonusInput] 承担。
 *
 * [ConfigChipRow] / [ConfigChip] 为 internal，供同目录 chip 类选择器复用
 * （保持 chip 视觉与间距完全一致，L2-011）。
 *
 * @param testIdPrefix 语义 testTag 前缀（定位浮窗传 `position`，对比弹窗传 `compare_a` / `compare_b`）
 */
@Composable
fun SpeedConfigSelector(
    natureLevel: SpeedNatureLevel,
    ivUserView: Int,
    onNatureChange: (SpeedNatureLevel) -> Unit,
    onIvChange: (Int) -> Unit,
    testIdPrefix: String,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .semantics { testTag = "speed_config_$testIdPrefix" },
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        ConfigChipRow(label = stringResource(R.string.speed_compare_nature_label)) {
            NATURE_OPTIONS.forEach { (level, labelRes) ->
                ConfigChip(
                    label = stringResource(labelRes),
                    selected = level == natureLevel,
                    tag = "speed_nature_${testIdPrefix}_${level.name.lowercase()}",
                    onClick = { onNatureChange(level) },
                )
            }
        }
        ConfigChipRow(label = stringResource(R.string.speed_compare_iv_label)) {
            SPEED_IV_USER_OPTIONS.forEach { iv ->
                ConfigChip(
                    label = iv.toString(),
                    selected = iv == ivUserView,
                    tag = "speed_iv_${testIdPrefix}_$iv",
                    onClick = { onIvChange(iv) },
                )
            }
        }
    }
}

/** 性格档位 → 文案资源（顺序固定：加速 / 中性 / 减速，对齐 Web SPEED_NATURE_LEVELS）。 */
private val NATURE_OPTIONS: List<Pair<SpeedNatureLevel, Int>> = listOf(
    SpeedNatureLevel.Up to R.string.speed_line_nature_up,
    SpeedNatureLevel.Neutral to R.string.speed_line_nature_neutral,
    SpeedNatureLevel.Down to R.string.speed_line_nature_down,
)

/** 一行「标签 + chip 组」（标签不换行，chip 组左对齐紧贴；供同目录 SpeedBonusInput 复用）。 */
@Composable
internal fun ConfigChipRow(
    label: String,
    content: @Composable () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
            content()
        }
    }
}

/** 单个档位 chip（选中态 = 主色描边 + 主色淡底 + 主色加粗；供同目录 SpeedBonusInput 复用）。 */
@Composable
internal fun ConfigChip(
    label: String,
    selected: Boolean,
    tag: String,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(Tokens.Radius.Md)
    Text(
        text = label,
        fontSize = Tokens.Text.LabelMediumSize,
        fontWeight = if (selected) FontWeight.W600 else FontWeight.Normal,
        color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
        modifier = Modifier
            .clip(shape)
            .background(if (selected) LoyThemeColors.PrimarySoft else Color.Transparent)
            .border(
                border = BorderStroke(
                    1.dp,
                    if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
                ),
                shape = shape,
            )
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs)
            .semantics { testTag = tag },
    )
}
