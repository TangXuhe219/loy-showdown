package com.loyshowdown.core.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 统一按钮（B54 W0 · ADR-342）—— 对齐 Web `shared-ui/Button.tsx`。
 *
 * 为什么必须收口：页面此前各自手写按钮（40dp 自绘 / M3 `Button` / 裸 `Surface`），
 * 高度、字号、圆角三套并存；M3 `Button` 的字号/内距又不跟 Web 同档。本组件把
 * 三变体 × 三尺寸收成单点，页面只选档位不写字号。
 *
 * 当前实际实现效果：
 * - 高度由 `Tokens` 内距 + 行高**涌现**（Sm 24 / Md 40 / Lg 48），不设独立高度令牌；
 * - 命中区经 [minimumInteractiveComponentSize] 保证 ≥48dp（视觉尺寸不变，触摸目标不缩水）；
 * - 按压回缩 `Tokens.Anim.PressScale`(0.96) + `DurationMicroMs`(100ms)，与 Web/iOS 手感同值；
 * - 禁用态走 M3 禁用配色（底 `SurfaceSecondary` / 字 `TextTertiary`），不用透明度（差异 D3）；
 * - `loading` 期间不派发点击（与 Web `disabled={loading}` 同义）。
 *
 * @param text 按钮文案（单行，超长省略）
 * @param onClick 点击回调（禁用/加载时不触发）
 * @param variant 视觉变体（Primary 主色底 / Secondary 主色描边 / Ghost 纯文字）
 * @param size 尺寸档（见 [LoyControlSpecs.Button]）
 * @param enabled 是否可用（false = 禁用配色且不派发点击）
 * @param loading 加载态（替换前置图标为指示器，且不派发点击）
 * @param fullWidth 是否占满可用宽度
 * @param icon 前置图标（16-18dp 的 Icon 即可）
 * @param trailingIcon 尾随图标
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007/008（全部取 Tokens / LoyThemeColors）、L1-016（规格单点）、L2-011
 */
@Composable
fun LoyButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    variant: LoyButtonVariant = LoyButtonVariant.Primary,
    size: LoyButtonSize = LoyButtonSize.Md,
    enabled: Boolean = true,
    loading: Boolean = false,
    fullWidth: Boolean = false,
    icon: (@Composable () -> Unit)? = null,
    trailingIcon: (@Composable () -> Unit)? = null,
) {
    val spec = LoyControlSpecs.Button.getValue(size)
    val interactive = enabled && !loading
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed && interactive) Tokens.Anim.PressScale else 1f,
        animationSpec = tween(durationMillis = Tokens.Anim.DurationMicroMs),
        label = "loyButtonPressScale",
    )

    val container: Color
    val content: Color
    val border: BorderStroke?
    when (variant) {
        LoyButtonVariant.Primary -> {
            container = if (interactive) LoyThemeColors.Primary else LoyThemeColors.SurfaceSecondary
            content = if (interactive) LoyThemeColors.OnPrimary else LoyThemeColors.TextTertiary
            border = null
        }
        LoyButtonVariant.Secondary -> {
            container = Color.Transparent
            content = if (interactive) LoyThemeColors.Primary else LoyThemeColors.TextTertiary
            // 描边宽度取 Hairline（1dp）：与全仓卡壳/药丸同档（Web 为 1.5px，差异 D5）
            border = BorderStroke(
                width = Tokens.Spacing.Hairline,
                color = if (interactive) LoyThemeColors.Primary else LoyThemeColors.Divider,
            )
        }
        LoyButtonVariant.Ghost -> {
            container = Color.Transparent
            content = if (interactive) LoyThemeColors.Primary else LoyThemeColors.TextTertiary
            border = null
        }
    }

    Surface(
        onClick = onClick,
        enabled = interactive,
        shape = RoundedCornerShape(spec.radius),
        color = container,
        contentColor = content,
        border = border,
        interactionSource = interactionSource,
        modifier = modifier
            .then(if (fullWidth) Modifier.fillMaxWidth() else Modifier)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .minimumInteractiveComponentSize(),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
            modifier = Modifier.padding(spec.contentPadding),
        ) {
            if (loading) {
                CircularProgressIndicator(
                    color = content,
                    strokeWidth = Tokens.Spacing.Chip,
                    modifier = Modifier.size(Tokens.Spacing.S14),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
            } else if (icon != null) {
                icon()
                Spacer(Modifier.width(Tokens.Spacing.Sm))
            }
            Text(
                text = text,
                fontSize = spec.fontSize,
                lineHeight = (spec.fontSize.value * spec.lineHeight).sp,
                fontWeight = FontWeight(spec.fontWeight),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (trailingIcon != null) {
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                trailingIcon()
            }
        }
    }
}
