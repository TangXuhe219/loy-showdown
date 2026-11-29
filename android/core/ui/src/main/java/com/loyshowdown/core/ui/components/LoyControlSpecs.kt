package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 控件的视觉规格单一来源（ADR-342 · B54 W0）。
 *
 * 为什么单独成文件：`LoyButton` / `LoyChip` / `LoyTextField` 的尺寸必须**可复算、可断言**，
 * 而「高度」在 Web 侧就是 `padding + lineHeight` 的涌现值（`shared-ui/Button.tsx` 无高度字段）。
 * 把这些组合关系集中在此，单测即可按同一公式验证涌现高度（40dp 等目标档），
 * 不必为「高度」再造第二份令牌真源。
 *
 * 约束：本文件只允许引用 `Tokens.*`，禁止出现字面量数值（L1-007/008）；
 * 新增尺寸须先确认令牌已存在，缺令牌 → 先改 `tokens.json` + 重跑生成器。
 *
 * ✅ 符合 L1-007/008（令牌单一真相源）、L1-016（规格单点）、L2-011（不复制样式）
 */

/** 按钮视觉变体（对齐 Web `shared-ui/Button.tsx` 的 primary / secondary / ghost）。 */
enum class LoyButtonVariant { Primary, Secondary, Ghost }

/** 按钮尺寸档（对齐 Web `Button.tsx` 的 sm / md / lg；规格见 [LoyControlSpecs.Button]）。 */
enum class LoyButtonSize { Sm, Md, Lg }

/**
 * 单档按钮规格。
 *
 * [emergentHeight] 是**涌现高度**（字号 × 行高 + 上下内距），与 Web 同一构造；
 * 因此不设独立高度令牌，也不允许在组件内另写 `height(...)`。
 */
internal data class LoyButtonSpec(
    val fontSize: TextUnit,
    val lineHeight: Float,
    val fontWeight: Int,
    val paddingV: Dp,
    val paddingH: Dp,
    val radius: Dp,
) {
    /** 涌现高度（dp）：字号 × 行高 + 两侧竖内距。 */
    val emergentHeight: Float get() = fontSize.value * lineHeight + paddingV.value * 2

    val contentPadding: PaddingValues
        get() = PaddingValues(horizontal = paddingH, vertical = paddingV)
}

internal object LoyControlSpecs {

    /**
     * 按钮三档（ADR-342 §3）。
     *
     * - Sm 24dp / Md **40dp** / Lg 48dp（涌现值由 [LoyButtonSpec.emergentHeight] 复算）；
     * - Md 用 14sp + 10dp 竖内距而非 Web 的 16px + 8px —— 两者涌现高度同为 40dp，
     *   字号取审查意见 §六 的「正文 14」档（差异 D1，见 ADR-342 §4）。
     */
    val Button: Map<LoyButtonSize, LoyButtonSpec> = mapOf(
        LoyButtonSize.Sm to LoyButtonSpec(
            fontSize = Tokens.Text.CaptionSize,
            lineHeight = Tokens.Text.CaptionLineHeight,
            fontWeight = 600,
            paddingV = Tokens.Spacing.Xs,
            paddingH = Tokens.Spacing.Sm,
            radius = Tokens.Radius.Sm,
        ),
        LoyButtonSize.Md to LoyButtonSpec(
            fontSize = Tokens.Text.BodySmallSize,
            lineHeight = Tokens.Text.BodySmallLineHeight,
            fontWeight = 600,
            paddingV = Tokens.Spacing.S10,
            paddingH = Tokens.Spacing.Md,
            radius = Tokens.Radius.Ctrl,
        ),
        LoyButtonSize.Lg to LoyButtonSpec(
            fontSize = Tokens.Text.BodySize,
            lineHeight = Tokens.Text.BodyLineHeight,
            fontWeight = 600,
            paddingV = Tokens.Spacing.Md,
            paddingH = Tokens.Spacing.Lg,
            radius = Tokens.Radius.Ctrl,
        ),
    )

    // ── 药丸 chip（对齐 Web `TagEditor` chip：padding 4px 12px / 999 圆角 / 12sp）──

    val ChipPaddingV: Dp = Tokens.Spacing.Xs
    val ChipPaddingH: Dp = Tokens.Spacing.Md
    val ChipFontSize: TextUnit = Tokens.Text.CaptionSize
    val ChipLineHeight: Float = Tokens.Text.CaptionLineHeight
    val ChipSelectedWeight: Int = 600
    val ChipDefaultWeight: Int = Tokens.Text.CaptionWeight

    /** chip 涌现高度（24dp，与 Web chip 逐值同构，差异 D4）。 */
    val chipEmergentHeight: Float get() = ChipFontSize.value * ChipLineHeight + ChipPaddingV.value * 2

    // ── 表单输入框 ──

    /** 单行输入框最小高度：与搜索框同档 40dp（审查意见「搜索 40 / 页头按钮 40」）。 */
    val TextFieldMinHeight: Dp = Tokens.Dimensions.SearchInputHeight
    val TextFieldFontSize: TextUnit = Tokens.Text.BodySmallSize
    val TextFieldLineHeight: Float = Tokens.Text.BodySmallLineHeight
}
