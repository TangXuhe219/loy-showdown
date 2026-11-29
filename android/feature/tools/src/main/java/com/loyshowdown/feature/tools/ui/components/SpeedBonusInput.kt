package com.loyshowdown.feature.tools.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.SPEED_BONUS_MAX
import com.loyshowdown.core.data.model.SPEED_BONUS_MIN
import com.loyshowdown.core.data.model.SPEED_BONUS_STEP
import com.loyshowdown.core.data.model.SpeedBonus
import com.loyshowdown.core.data.model.SpeedCompareAnalyzer
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R

/**
 * 速度加成输入（**固定值与百分比两个独立输入组并排**）—— 定位浮窗与对比弹窗共用。
 *
 * 口径（2026-09-13 用户确认）：
 * - 置于「性格 + 速度个体」之外，供用户推演「加成后」的速度线位置（增 / 减益）；
 * - 固定值与百分比**各自独立可填、同时生效**（非二选一）：
 *   固定值直接加到配置速度上，百分比以「**加完固定值之后的速度**」为基准
 *   → `round((配置速度 + flat) × (1 + percent / 100))`，示例：配置 200 + 固定 20 + 百分比 10% → 242；
 * - 每组独立步进 10（[SPEED_BONUS_STEP]）→ 各配 `-` / `+` 按钮；
 * - 允许负值，合法范围 [SPEED_BONUS_MIN] ~ [SPEED_BONUS_MAX]；非数字 / 超范围 → **轻提示**（不阻断
 *   输入）且不参与速度计算（沿用上一次合法值），失焦后回退显示为上一次合法值。
 *
 * 组件只做输入态与轻提示（L1-003：UI 零业务），解析 / 叠加全部走 [SpeedCompareAnalyzer] 纯函数；
 * 组内 `− 输入 +` 布局与标签样式对齐 [SpeedConfigSelector] 的同排视觉（L2-011）。
 *
 * @param bonus 当前速度加成（由 ViewModel 持有，作为「上一次合法值」的真源）
 * @param onBonusChange 合法变更时上报（非法输入不触发，ViewModel 沿用原值）
 * @param testIdPrefix 语义 testTag 前缀（定位浮窗传 `position`，对比弹窗传 `compare_a` / `compare_b`）
 */
@Composable
fun SpeedBonusInput(
    bonus: SpeedBonus,
    onBonusChange: (SpeedBonus) -> Unit,
    testIdPrefix: String,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .semantics { testTag = "speed_config_bonus_$testIdPrefix" },
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Text(
            text = stringResource(R.string.speed_compare_bonus_label),
            style = MaterialTheme.typography.labelSmall,
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
            verticalAlignment = Alignment.Top,
        ) {
            BonusFieldGroup(
                label = stringResource(R.string.speed_compare_bonus_flat),
                value = bonus.flat,
                percent = false,
                testIdSuffix = "${testIdPrefix}_flat",
                onChange = { onBonusChange(bonus.copy(flat = it)) },
                modifier = Modifier.weight(1f),
            )
            BonusFieldGroup(
                label = stringResource(R.string.speed_compare_bonus_percent),
                value = bonus.percent,
                percent = true,
                testIdSuffix = "${testIdPrefix}_percent",
                onChange = { onBonusChange(bonus.copy(percent = it)) },
                modifier = Modifier.weight(1f),
            )
        }
    }
}

/**
 * 单个加成输入组（标签 + `− 输入 % +`，含独立轻提示）。
 *
 * 文本 / 合法性为组内本地态：允许输入过程中的非法中间态（空串 / 只有负号）而不立即改写真源值。
 *
 * @param percent 是否展示 `%` 后缀（仅百分比组为 true）
 * @param testIdSuffix 语义 testTag 后缀（`${testIdPrefix}_flat` / `..._percent`）
 * @param onChange 合法数值上报（非法输入不触发）
 */
@Composable
private fun BonusFieldGroup(
    label: String,
    value: Int,
    percent: Boolean,
    testIdSuffix: String,
    onChange: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    var text by remember { mutableStateOf(value.toString()) }
    var invalid by remember { mutableStateOf(false) }

    // 真源值变化（步进 / 浮窗切换形态重置）时同步文本，避免本地态滞留
    LaunchedEffect(value) {
        text = value.toString()
        invalid = false
    }

    /** 步进：每次 [SPEED_BONUS_STEP]，结果夹取到合法范围。 */
    fun step(delta: Int) {
        val next = SpeedCompareAnalyzer.stepSpeedBonus(value, delta)
        text = next.toString()
        invalid = false
        onChange(next)
    }

    /** 输入变更：合法即上报；非法仅置轻提示（不改变参与计算的值）。 */
    fun handleInput(raw: String) {
        text = raw
        val parsed = SpeedCompareAnalyzer.parseSpeedBonusValue(raw)
        if (parsed == null) {
            invalid = true
        } else {
            invalid = false
            onChange(parsed)
        }
    }

    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            StepButton("−", "speed_bonus_dec_$testIdSuffix") { step(-SPEED_BONUS_STEP) }
            BonusField(
                text = text,
                invalid = invalid,
                testIdSuffix = testIdSuffix,
                onValueChange = ::handleInput,
                onBlur = {
                    // 失焦回退：非法文本不保留（值本身未被采纳），恢复为上一次合法值
                    if (invalid) {
                        text = value.toString()
                        invalid = false
                    }
                },
            )
            if (percent) {
                Text(text = "%", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextSecondary)
            }
            StepButton("+", "speed_bonus_inc_$testIdSuffix") { step(SPEED_BONUS_STEP) }
        }
        // 轻提示：非阻断，仅说明合法范围（非法时输入框描边同步转错误色）
        if (invalid) {
            Text(
                text = stringResource(
                    R.string.speed_compare_bonus_invalid,
                    SPEED_BONUS_MIN,
                    SPEED_BONUS_MAX,
                ),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.Error,
                modifier = Modifier.semantics { testTag = "speed_bonus_hint_$testIdSuffix" },
            )
        }
    }
}

/** 步进按钮（B25 · ADR-238：命中区 48dp（原 24×26 几乎点不中）；视觉芯片 32dp 居中，与输入框等高观感）。 */
@Composable
private fun StepButton(label: String, tag: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(48.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .clickable(onClick = onClick)
            .semantics { testTag = tag },
        contentAlignment = Alignment.Center,
    ) {
        val shape = RoundedCornerShape(Tokens.Radius.Md)
        Box(
            modifier = Modifier
                .size(32.dp)
                .clip(shape)
                .border(BorderStroke(1.dp, LoyThemeColors.Divider), shape),
            contentAlignment = Alignment.Center,
        ) {
            Text(text = label, fontSize = Tokens.Text.BodySmallSize, color = LoyThemeColors.TextPrimary)
        }
    }
}

/** 加成数值输入框（B25 · ADR-238：高 26→44dp 触控达标；非法时描边转错误色；失焦回调交回父级处理回退）。 */
@Composable
private fun BonusField(
    text: String,
    invalid: Boolean,
    testIdSuffix: String,
    onValueChange: (String) -> Unit,
    onBlur: () -> Unit,
) {
    val shape = RoundedCornerShape(Tokens.Radius.Md)
    Box(
        modifier = Modifier
            .width(56.dp)
            .height(44.dp)
            .clip(shape)
            .border(
                BorderStroke(1.dp, if (invalid) LoyThemeColors.Error else LoyThemeColors.Divider),
                shape,
            )
            .padding(horizontal = Tokens.Spacing.Sm),
        contentAlignment = Alignment.Center,
    ) {
        BasicTextField(
            value = text,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = TextStyle(
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextPrimary,
                textAlign = TextAlign.Center,
            ),
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Number,
                imeAction = ImeAction.Done,
            ),
            cursorBrush = SolidColor(LoyThemeColors.Primary),
            modifier = Modifier
                .fillMaxWidth()
                .onFocusChanged { if (!it.isFocused) onBlur() }
                .semantics { testTag = "speed_bonus_input_$testIdSuffix" },
        )
    }
}
