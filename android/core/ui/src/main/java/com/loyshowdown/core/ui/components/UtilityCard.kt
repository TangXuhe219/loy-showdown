package com.loyshowdown.core.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.graphicsLayer
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.LocalLoyMotion
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 工具/入口卡容器（对齐 Flutter HarmonyUtilityCard）。
 *
 * 收敛说明（2026-08-31 对齐检查表 U4）：
 * - 此前 ShowdownHub / ToolsHub 各自硬编码 `Modifier.shadow(4.dp, LoyThemeColors.SurfaceSecondaryStrong)` +
 *   `RoundedCornerShape(16.dp)`，绕过设计令牌且两处阴影档不一致；
 * - 现统一为本组件：
 *   - 阴影：`Tokens.Shadows.Md`（offset 3 / blur 8 / alpha 0.06）——几何对齐 Flutter
 *     harmony_card_shadow_tokens enhanced（3/8/0.08），alpha 取 v1.4 令牌标准档；
 *   - 圆角：`Tokens.Radius.Xl`（16dp）；
 *   - 表面：`MaterialTheme.colorScheme.surface`（明度差分层、无框线）；
 * - 保留原有微交互：按下缩放 0.96（时长取当前动效档 micro，基准 100ms）与禁用态 40% 透明度。
 *
 * 调用方负责内部布局（Row/Column + padding）与 `fillMaxWidth` / `heightIn` 等修饰。
 *
 * ✅ 符合 L1-007（令牌化，禁止页面反向硬编码）、L2-011（抽取公共组件）
 */
@Composable
fun UtilityCard(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    /** 容器底色（默认 surface；开关态入口卡可用淡主色指示「已开启」）。 */
    containerColor: Color = MaterialTheme.colorScheme.surface,
    /** 可选描边（开关态入口卡用淡主色描边强化状态）。 */
    border: BorderStroke? = null,
    content: @Composable () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) Tokens.Anim.PressScale else 1f,
        animationSpec = tween(durationMillis = LocalLoyMotion.current.micro),
        label = "utilityCardScale",
    )
    Surface(
        onClick = onClick,
        enabled = enabled,
        interactionSource = interaction,
        modifier = modifier
            .graphicsLayer { scaleX = scale; scaleY = scale }
            .shadow(
                elevation = Tokens.Shadows.MdOffset,
                shape = RoundedCornerShape(Tokens.Radius.Xl),
                ambientColor = Color.Black.copy(alpha = Tokens.Shadows.MdAlpha),
                spotColor = Color.Black.copy(alpha = Tokens.Shadows.MdAlpha),
            ),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = containerColor.copy(alpha = if (enabled) 1f else 0.4f),
        // 2026-10-27（ADR-201 D1 · 视觉基准 Web）：描边优先——默认 1dp 分隔线，
        // 阴影保持令牌 Md 档（Web standard = 1px border + 0 2px 6px 6%）。
        border = border ?: BorderStroke(1.dp, LoyThemeColors.Divider),
    ) {
        content()
    }
}
