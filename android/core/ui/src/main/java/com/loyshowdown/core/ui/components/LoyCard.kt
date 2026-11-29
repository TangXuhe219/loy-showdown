package com.loyshowdown.core.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 卡片视觉变体（对齐 Web shared-ui HarmonyCard，B4 · ADR-201 D1 基准）。
 *
 * - [Outlined]：surface 底 + 1px 描边 + 卡片浅影（Web `variant="standard"`，主力卡壳）；
 * - [Elevated]：surface 底 + 仅浅影（Web 无边框形态）；
 * - [TintAura]：主色淡底（PrimarySoft），无描边无影（强调/选中卡）。
 */
enum class LoyCardVariant { Outlined, Elevated, TintAura }

/**
 * 统一卡壳（B4 UI 基座 · 2026-10-27）。
 *
 * 目标：让「不写样式」= 设计稿（ADR-201 D1，视觉基准 = Web 现行 shared-ui）——
 * 16 圆角、令牌卡片影（offset 2/2 · blur 6 · 黑 6%，替代 49 文件手写的
 * `shadow(4.dp, 10% 黑)` 配方）、按下 0.96 缩放 100ms、内容列默认 Lg 内边距。
 *
 * @param variant 视觉变体（默认描边卡 = Web 主力形态）
 * @param onClick 点击回调（非空 = 可点击卡，自带按压缩放；null = 静态卡）
 * @param contentPadding 内容内边距（默认 Lg，对齐 Web 卡 12-16px 档）
 * @param containerColor 底色覆盖（默认 surface；TintAura 恒 PrimarySoft）
 */
@Composable
fun LoyCard(
    modifier: Modifier = Modifier,
    variant: LoyCardVariant = LoyCardVariant.Outlined,
    onClick: (() -> Unit)? = null,
    enabled: Boolean = true,
    shape: Shape = RoundedCornerShape(Tokens.Radius.Xl),
    contentPadding: PaddingValues = PaddingValues(Tokens.Spacing.Lg),
    containerColor: Color? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && onClick != null) Tokens.Anim.PressScale else 1f,
        animationSpec = tween(durationMillis = Tokens.Anim.DurationMicroMs),
        label = "loyCardPressScale",
    )
    val bgColor = when (variant) {
        LoyCardVariant.TintAura -> LoyThemeColors.PrimarySoft
        else -> containerColor ?: LoyThemeColors.Surface
    }
    val border = when (variant) {
        LoyCardVariant.Outlined -> BorderStroke(1.dp, LoyThemeColors.Divider)
        else -> null
    }
    // 令牌卡片影：与 UtilityCard 同源收敛档（Md：offset 3 / 黑 6%，U4 收敛标准档），
    // 经 Modifier.shadow 走 ambient/spot 着色（Surface.shadowElevation 无着色参数）。
    val shadowModifier = when (variant) {
        LoyCardVariant.TintAura -> modifier
        else -> modifier.shadow(
            elevation = Tokens.Shadows.MdOffset,
            shape = shape,
            ambientColor = Color.Black.copy(alpha = Tokens.Shadows.MdAlpha),
            spotColor = Color.Black.copy(alpha = Tokens.Shadows.MdAlpha),
        )
    }
    val decorated = shadowModifier.graphicsLayer {
        scaleX = scale
        scaleY = scale
    }
    val body: @Composable () -> Unit = {
        Column(modifier = Modifier.padding(contentPadding), content = content)
    }
    if (onClick != null) {
        Surface(
            onClick = onClick,
            enabled = enabled,
            interactionSource = interactionSource,
            shape = shape,
            color = bgColor,
            border = border,
            modifier = decorated,
        ) {
            body()
        }
    } else {
        Surface(
            shape = shape,
            color = bgColor,
            border = border,
            modifier = decorated,
        ) {
            body()
        }
    }
}
