package com.loyshowdown.feature.tools.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.SpeedCompareResult
import com.loyshowdown.core.data.model.SpeedCompareWinner
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R

/** 对比速度条高度。 */
private val BAR_HEIGHT = 12.dp

/** 对比速度条圆角。 */
private val BAR_RADIUS = 6.dp

/** 对比速度条左侧名称列宽度（对齐 Web 120）。 */
private val BAR_LABEL_WIDTH = 120.dp

/** 对比速度条右侧数值列宽度（对齐 Web 40）。 */
private val BAR_VALUE_WIDTH = 40.dp

/**
 * 速度对比结果视图（对齐 Web `SpeedCompareDialog.CompareResult`）：
 * 判定文案（谁更快 / 同速）+ 双方速度条（胜方绿、负方红、同速灰）+ 速度差。
 *
 * 数值全部来自调用方传入的 [SpeedCompareResult]（VM 经 Rust Core 算好后判定），
 * 本视图只做渲染（L1-003）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌消费）、L2-008（独立组件文件）
 */
@Composable
internal fun SpeedCompareResultView(
    result: SpeedCompareResult,
    modifier: Modifier = Modifier,
) {
    val tie = result.faster == SpeedCompareWinner.Tie
    val maxSpeed = maxOf(result.a.speed, result.b.speed, 1)

    Column(
        modifier = modifier
            .fillMaxWidth()
            .semantics { testTag = "speed_compare_result" },
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Text(
            text = if (tie) {
                stringResource(R.string.speed_compare_tie)
            } else {
                stringResource(
                    R.string.speed_compare_verdict,
                    formLabel(if (result.faster == SpeedCompareWinner.A) result.a.form else result.b.form),
                )
            },
            fontSize = Tokens.Text.TitleSmallSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
        )

        SpeedBarRow(
            label = formLabel(result.a.form),
            speed = result.a.speed,
            maxSpeed = maxSpeed,
            barColor = barColor(result, SpeedCompareWinner.A),
        )
        SpeedBarRow(
            label = formLabel(result.b.form),
            speed = result.b.speed,
            maxSpeed = maxSpeed,
            barColor = barColor(result, SpeedCompareWinner.B),
        )

        // 同速不展示「速度差 0」文案（对齐 Web：tie 时该行留空）
        if (!tie) {
            Text(
                text = stringResource(R.string.speed_compare_diff_format, result.diff),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}

/** 单侧速度条：名称 + 比例条 + 速度值。 */
@Composable
private fun SpeedBarRow(
    label: String,
    speed: Int,
    maxSpeed: Int,
    barColor: Color,
) {
    val fraction = (speed.toFloat() / maxSpeed).coerceIn(0f, 1f)
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.width(BAR_LABEL_WIDTH),
        )
        Box(
            modifier = Modifier
                .weight(1f)
                .height(BAR_HEIGHT)
                .clip(RoundedCornerShape(BAR_RADIUS))
                .background(barColor.copy(alpha = 0.12f)),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth(fraction)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(BAR_RADIUS))
                    .background(barColor),
            )
        }
        Text(
            text = speed.toString(),
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.Bold,
            color = barColor,
            modifier = Modifier
                .width(BAR_VALUE_WIDTH)
                .padding(end = Tokens.Spacing.Xs),
        )
    }
}

/** 速度条配色：同速 → 三级文字色；胜方 → 成功色；负方 → 错误色（对齐 Web）。 */
@Composable
private fun barColor(result: SpeedCompareResult, side: SpeedCompareWinner): Color = when {
    result.faster == SpeedCompareWinner.Tie -> LoyThemeColors.TextTertiary
    result.faster == side -> LoyThemeColors.Success
    else -> LoyThemeColors.Error
}
