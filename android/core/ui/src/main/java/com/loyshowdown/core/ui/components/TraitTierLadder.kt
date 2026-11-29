package com.loyshowdown.core.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import com.loyshowdown.core.ui.theme.LoyThemeColors

/**
 * 特性评级五档色阶（ADR-075 · 决策稿 Mock1）。
 *
 * 单点实现（L2-011）：每日一问弹窗与社区评级列表共用；对齐 Web
 * `TraitQuizDialog.tsx` 的 `TIER_LADDER`（rgba(94,126,162,α)）——Android 侧不新造颜色值，
 * 一律取主题 primary（Tokens.Colors.Primary / colorsDark.Primary 消费面）的 **alpha 变体**：
 * 档位越高越实（0.95 / 0.72 / 0.50 / 0.30 / 0.14，五档与服务端 tier 契约一一对应）。
 *
 * ✅ 符合 L1-007/008（令牌派生，禁止反向硬编码）、L1-016（色阶单一实现）
 */

/** tier(5..1) → alpha 档；未知 tier 回落不透明（防御，正常契约不会出现）。 */
private fun tierAlpha(tier: Int): Float = when (tier) {
    5 -> 0.95f
    4 -> 0.72f
    3 -> 0.50f
    2 -> 0.30f
    1 -> 0.14f
    else -> 1f
}

/** 五档色阶色（主题感知 primary 的 alpha 变体；@Composable 上下文消费）。 */
@Composable
fun traitTierLadderColor(tier: Int): Color = LoyThemeColors.Primary.copy(alpha = tierAlpha(tier))

/**
 * 主流档徽标文字色（对齐 Web TraitRatingView：低档位阶梯底太浅（0.30/0.14），
 * 白字对比不足 → tier≤2 用 primary 字色，tier≥3 用白字）。
 */
@Composable
fun traitTierBadgeTextColor(tier: Int): Color =
    if (tier >= 3) Color.White else LoyThemeColors.Primary
