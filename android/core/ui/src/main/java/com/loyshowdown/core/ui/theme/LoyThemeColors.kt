package com.loyshowdown.core.ui.theme

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/**
 * 主题感知语义色访问器 —— `Tokens.Colors.*` 的暗色可读替代面。
 *
 * 背景（2026-09-25 修复「夜间模式文字仍为黑色」）：`Tokens.Colors.*` 为生成器产出的
 * **浅色常量**（ADR-046，禁止手改），页面/组件大面积直接消费导致暗色模式下
 * 文字/表面/分割线恒用浅色值（黑字配暗底不可读）。本对象以**同名成员**经
 * [loyPalette]（`LocalLoyPalette`，由 `LoyShowdownTheme` 按当前主题注入）取值：
 * - 浅色下与 `Tokens.Colors` 逐值相等（零视觉变化）；
 * - 暗色下落到 `Tokens.ColorsDark` 登记值（同一 tokens.json 真相源的暗色档）。
 *
 * 约束：
 * - 成员须在 `@Composable` 上下文消费（`color =` 参数等组合期求值场景）；
 * - 非组合上下文（原生 View 浮窗等）改用 `loyPaletteForIsDark(isDark)`；
 * - 新增成员须同步 `LoyPalette` 字段与 `LightPalette`/`DarkPalette` 赋值，
 *   禁止在此反向硬编码色值（L1-007/008，值一律转引自 Tokens 双档）。
 *
 * ✅ 符合 L1-007/008（令牌单一真相源）、L1-016（主题色单一实现）、L2-018
 */
object LoyThemeColors {

    val Primary: Color @Composable get() = loyPalette().primary

    val PrimaryHover: Color @Composable get() = loyPalette().primaryHover

    val PrimarySoft: Color @Composable get() = loyPalette().primarySoft

    val OnPrimary: Color @Composable get() = loyPalette().onPrimary

    val Secondary: Color @Composable get() = loyPalette().secondary

    val Accent: Color @Composable get() = loyPalette().accent

    val Background: Color @Composable get() = loyPalette().background

    val BackgroundSecondary: Color @Composable get() = loyPalette().backgroundSecondary

    val Surface: Color @Composable get() = loyPalette().surface

    val SurfaceSecondary: Color @Composable get() = loyPalette().surfaceSecondary

    val SurfaceSecondaryStrong: Color @Composable get() = loyPalette().surfaceSecondaryStrong

    val NavBackground: Color @Composable get() = loyPalette().navBackground

    val TextPrimary: Color @Composable get() = loyPalette().textPrimary

    val TextSecondary: Color @Composable get() = loyPalette().textSecondary

    val TextTertiary: Color @Composable get() = loyPalette().textTertiary

    val TextFourth: Color @Composable get() = loyPalette().textFourth

    val Divider: Color @Composable get() = loyPalette().divider

    val DividerStrong: Color @Composable get() = loyPalette().dividerStrong

    val Success: Color @Composable get() = loyPalette().success

    val Info: Color @Composable get() = loyPalette().info

    val Warning: Color @Composable get() = loyPalette().warning

    val WarningBg: Color @Composable get() = loyPalette().warningBg

    val WarningBorder: Color @Composable get() = loyPalette().warningBorder

    val Error: Color @Composable get() = loyPalette().error

    val ErrorBg: Color @Composable get() = loyPalette().errorBg

    val ErrorBorder: Color @Composable get() = loyPalette().errorBorder

    val TraitActive: Color @Composable get() = loyPalette().traitActive

    val TraitActiveBg: Color @Composable get() = loyPalette().traitActiveBg

    val MarkClear: Color @Composable get() = loyPalette().markClear
}
