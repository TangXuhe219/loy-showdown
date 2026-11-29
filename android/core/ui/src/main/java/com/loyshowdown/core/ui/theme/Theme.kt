package com.loyshowdown.core.ui.theme

import android.content.Context
import android.content.res.Configuration
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.R

// ═════════════════════════════════════════════════
//  主题层：全部颜色/间距/圆角/字体取自 Tokens（tokens.json v1.7）
//
//  ⚠️ 令牌单一真相源（L1-007/008）：Tokens.kt 由 tools/gen_tokens.py
//     从 packages/design-tokens/tokens.json 自动生成（ADR-046）；
//     改视觉 → 先改 tokens.json → 重跑生成器，禁止在页面/组件反向硬编码。
// ═════════════════════════════════════════════════

/**
 * 应用颜色（兼容层）。
 *
 * 自 v0.1.0 起所有色值委托 Tokens 单一来源；属性 18 系改用游戏真实
 * 属性（light/cute/machine/phantom），与种子库 types 表一致。
 * 当前实际效果：仅浅色主题（darkTheme 参数暂保留但忽略），
 * 暗色主题已定方案为 M3 自动 tonal（由浅色令牌生成深色 tonal 调色板），
 * 实现推迟到暗色主题专项 Phase 后启用。
 */
object LoyColors {
    val Primary get() = Tokens.Colors.Primary
    val PrimaryContainer get() = Tokens.Colors.PrimarySoft
    val Background get() = Tokens.Colors.Background
    val Surface get() = Tokens.Colors.Surface
    val OnPrimary get() = Color.White
    val OnBackground get() = Tokens.Colors.TextPrimary
    val OnSurface get() = Tokens.Colors.TextPrimary
    val Error get() = Tokens.Colors.Error
}

// ── 主题感知调色板（浅/暗两套，浮窗跟随系统深浅色，2026-08-28）────────────
// 面板/组件通过 LocalLoyPalette 取当前主题色，替代直接硬编码 Tokens.Colors.X；
// 保证浮窗随 isSystemInDarkTheme 在深浅色间切换，避免「黑白两套 UI」割裂。
// 值与 tokens.json -> colors / colorsDark 逐项对齐（L1-007/008 单一真相源）。

/** 主题感知调色板：覆盖面板/浮窗消费的全部色令牌。 */
data class LoyPalette(
    val primary: Color,
    val primaryHover: Color,
    val primarySoft: Color,
    val onPrimary: Color,
    val accent: Color,
    val secondary: Color,
    val surface: Color,
    val surfaceSecondary: Color,
    val surfaceSecondaryStrong: Color,
    val navBackground: Color,
    val background: Color,
    val backgroundSecondary: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textTertiary: Color,
    val textFourth: Color,
    val divider: Color,
    val dividerStrong: Color,
    val success: Color,
    val info: Color,
    val warning: Color,
    val error: Color,
    val warningBg: Color,
    val warningBorder: Color,
    val errorBg: Color,
    val errorBorder: Color,
    val traitActive: Color,
    val traitActiveBg: Color,
    val markClear: Color,
)

/** 默认主题（内置 mist）的两种模式解析结果：与 tokens.json 逐键一致 ⇒ 升级零视觉变化。 */
private val DefaultLightSpec = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = false)
private val DefaultDarkSpec = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = true)

/**
 * 由解析结果构造调色板（ADR-274 P1-Android）。
 *
 * 29 个字段全部按 tokens.json 键名取（= Tokens.Colors 的全部颜色成员）；基底表保证键齐全，
 * 故 getValue 不会抛。暗色无独立档的键由 [ThemeRegistry] 的 BASE_DARK 回落浅色值。
 * 新增字段时须同步 [LoyPalette] 与本函数（LoyThemeColors 注释同口径）。
 */
fun loyPaletteFor(spec: LoyThemeSpec): LoyPalette {
    val c = spec.colors
    return LoyPalette(
        primary = c.getValue("primary"),
        primaryHover = c.getValue("primaryHover"),
        primarySoft = c.getValue("primarySoft"),
        onPrimary = c.getValue("onPrimary"),
        accent = c.getValue("accent"),
        secondary = c.getValue("secondary"),
        surface = c.getValue("surface"),
        surfaceSecondary = c.getValue("surfaceSecondary"),
        surfaceSecondaryStrong = c.getValue("surfaceSecondaryStrong"),
        navBackground = c.getValue("navBackground"),
        background = c.getValue("background"),
        backgroundSecondary = c.getValue("backgroundSecondary"),
        textPrimary = c.getValue("textPrimary"),
        textSecondary = c.getValue("textSecondary"),
        textTertiary = c.getValue("textTertiary"),
        textFourth = c.getValue("textFourth"),
        divider = c.getValue("divider"),
        dividerStrong = c.getValue("dividerStrong"),
        success = c.getValue("success"),
        info = c.getValue("info"),
        warning = c.getValue("warning"),
        error = c.getValue("error"),
        warningBg = c.getValue("warningBg"),
        warningBorder = c.getValue("warningBorder"),
        errorBg = c.getValue("errorBg"),
        errorBorder = c.getValue("errorBorder"),
        traitActive = c.getValue("traitActive"),
        traitActiveBg = c.getValue("traitActiveBg"),
        markClear = c.getValue("markClear"),
    )
}

/** 默认浅/暗调色板（原生 View 浮窗等无组合环境用；等价 ADR-274 之前的静态值）。 */
private val LightPalette = loyPaletteFor(DefaultLightSpec)
private val DarkPalette = loyPaletteFor(DefaultDarkSpec)

/** 按是否暗色返回对应调色板（给原生 View 浮窗用，无 Compose 组合环境）。 */
fun loyPaletteForIsDark(isDark: Boolean): LoyPalette =
    if (isDark) DarkPalette else LightPalette

/** 是否为系统深色模式（原生 View 浮窗用）。 */
fun isSystemDark(context: Context): Boolean =
    (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES

/** 当前主题感知调色板（Compose 内），从系统深浅色取。 */
@Composable
fun loyPalette(): LoyPalette = LocalLoyPalette.current

/** CompositionLocal 提供当前主题调色板，由 LoyShowdownTheme 注入。 */
val LocalLoyPalette = staticCompositionLocalOf { LightPalette }

/**
 * 动效时长档（ADR-274 A9）—— 已乘 motionScale，单位 ms。
 *
 * `motionScale = 0` 时全部为 0（等于「一帧到位」，视觉上关闭动效）；
 * 组件不得直接读 `Tokens.Anim.*`，一律经 `LocalLoyMotion` 取当前档。
 */
@Immutable
data class LoyMotion(val micro: Int, val fast: Int, val normal: Int, val slow: Int)

/** 由倍率生成动效档（clamp 0–1000ms，与 Web §3.3 同规则）。 */
internal fun motionOf(scale: Float): LoyMotion {
    fun scaled(base: Int): Int = (base * scale).toInt().coerceIn(0, 1000)
    return LoyMotion(
        micro = scaled(Tokens.Anim.DurationMicroMs),
        fast = scaled(Tokens.Anim.DurationFastMs),
        normal = scaled(Tokens.Anim.DurationNormalMs),
        slow = scaled(Tokens.Anim.DurationSlowMs),
    )
}

/** CompositionLocal 提供当前动效档，由 LoyShowdownTheme 注入（默认 1x）。 */
val LocalLoyMotion = staticCompositionLocalOf { motionOf(1f) }

/** 组合内取当前动效档（组件统一入口）。 */
@Composable
fun loyMotion(): LoyMotion = LocalLoyMotion.current

/** 遮罩色（M3 scrim；与令牌体系无关的固定半透明黑，双模式同值）。 */
private val ScrimColor = Color(0x99000000) // @theme-fixed: 弹层遮罩（固定 60% 黑）

/**
 * 由解析结果构造 M3 配色方案（ADR-274 P1-Android）。
 *
 * 槽位映射与原静态 LightColorScheme/DarkColorScheme **逐项等价**（含 B4 的容器系对齐
 * Surface 与 surfaceTint 透明），只是取色源从常量改为主题解析结果 ⇒ 换主题即换配色。
 */
internal fun colorSchemeOf(spec: LoyThemeSpec): ColorScheme {
    val c = spec.colors
    val primary = c.getValue("primary")
    val accent = c.getValue("accent")
    val surface = c.getValue("surface")
    val textPrimary = c.getValue("textPrimary")
    // onPrimary 已是令牌（浅白/暗深）：暗色主色提亮后白字仅 2.3:1，必须用深色文字
    val onPrimary = c.getValue("onPrimary")
    val onSecondary = if (spec.isDark) c.getValue("background") else primary
    // 容器系（B4）：token 无独立容器阶梯 → 全部对齐 Surface，层次靠阴影/描边。
    val base = if (spec.isDark) darkColorScheme() else lightColorScheme()
    return base.copy(
        primary = primary,
        onPrimary = onPrimary,
        primaryContainer = c.getValue("primarySoft"),
        onPrimaryContainer = primary,
        secondary = c.getValue("secondary"),
        onSecondary = onSecondary,
        secondaryContainer = c.getValue("primarySoft"),
        onSecondaryContainer = primary,
        tertiary = accent,
        onTertiary = Color.White,
        tertiaryContainer = c.getValue("warningBg"),
        onTertiaryContainer = accent,
        background = c.getValue("background"),
        onBackground = textPrimary,
        surface = surface,
        onSurface = textPrimary,
        surfaceVariant = c.getValue("surfaceSecondary"),
        onSurfaceVariant = c.getValue("textSecondary"),
        outline = c.getValue("divider"),
        outlineVariant = c.getValue("dividerStrong"),
        error = c.getValue("error"),
        onError = Color.White,
        surfaceTint = Color.Transparent,
        surfaceContainerLowest = surface,
        surfaceContainerLow = surface,
        surfaceContainer = surface,
        surfaceContainerHigh = surface,
        surfaceContainerHighest = surface,
        inverseSurface = textPrimary,
        inverseOnSurface = surface,
        errorContainer = c.getValue("errorBg"),
        onErrorContainer = c.getValue("error"),
        scrim = ScrimColor,
    )
}

/** UI 正文字体族：思源黑体 / Noto Sans SC（SIL OFL 1.1，随包分发）。
 *  2026-11-28：弃用华为字体改为 Noto Sans SC；主题档位 id 仍保留 "harmony" 作为
 *  兼容别名（用户主题包可能已存该值），显示名见 strings 的 theme_font_harmony。 */
private val NotoSansFontFamily = FontFamily(
    Font(R.font.noto_sans_sc),
)

/** 字体族档 → Compose FontFamily（"harmony" 为历史兼容 id，现指 Noto Sans SC；其余走系统族）。 */
internal fun fontFamilyOf(id: String): FontFamily = when (id) {
    "system" -> FontFamily.SansSerif
    "serif" -> FontFamily.Serif
    "mono" -> FontFamily.Monospace
    else -> NotoSansFontFamily
}

/** 由字体族生成整套 15 档 Typography（ADR-274 A8：字体档真正生效）。 */
private fun typographyOf(fontFamily: FontFamily): Typography = Typography(
    displayLarge = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.DisplayLargeSize,
        fontWeight = FontWeight(Tokens.Text.DisplayLargeWeight),
        lineHeight = (Tokens.Text.DisplayLargeSize.value * Tokens.Text.DisplayLargeLineHeight).sp,
    ),
    displayMedium = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.DisplayMediumSize,
        fontWeight = FontWeight(Tokens.Text.DisplayMediumWeight),
        lineHeight = (Tokens.Text.DisplayMediumSize.value * Tokens.Text.DisplayMediumLineHeight).sp,
    ),
    displaySmall = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.DisplaySmallSize,
        fontWeight = FontWeight(Tokens.Text.DisplaySmallWeight),
        lineHeight = (Tokens.Text.DisplaySmallSize.value * Tokens.Text.DisplaySmallLineHeight).sp,
    ),
    headlineLarge = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.H1Size,
        fontWeight = FontWeight(Tokens.Text.H1Weight),
        lineHeight = (Tokens.Text.H1Size.value * Tokens.Text.H1LineHeight).sp,
    ),
    headlineMedium = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.H2Size,
        fontWeight = FontWeight(Tokens.Text.H2Weight),
        lineHeight = (Tokens.Text.H2Size.value * Tokens.Text.H2LineHeight).sp,
    ),
    headlineSmall = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.H3Size,
        fontWeight = FontWeight(Tokens.Text.H3Weight),
        lineHeight = (Tokens.Text.H3Size.value * Tokens.Text.H3LineHeight).sp,
    ),
    titleLarge = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.TitleLargeSize,
        fontWeight = FontWeight(Tokens.Text.TitleLargeWeight),
        lineHeight = (Tokens.Text.TitleLargeSize.value * Tokens.Text.TitleLargeLineHeight).sp,
    ),
    titleMedium = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.TitleMediumSize,
        fontWeight = FontWeight(Tokens.Text.TitleMediumWeight),
        lineHeight = (Tokens.Text.TitleMediumSize.value * Tokens.Text.TitleMediumLineHeight).sp,
    ),
    titleSmall = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.TitleSmallSize,
        fontWeight = FontWeight(Tokens.Text.TitleSmallWeight),
        lineHeight = (Tokens.Text.TitleSmallSize.value * Tokens.Text.TitleSmallLineHeight).sp,
    ),
    bodyLarge = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.BodySize,
        fontWeight = FontWeight(Tokens.Text.BodyWeight),
        lineHeight = (Tokens.Text.BodySize.value * Tokens.Text.BodyLineHeight).sp,
    ),
    bodyMedium = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.BodySmallSize,
        fontWeight = FontWeight(Tokens.Text.BodySmallWeight),
        lineHeight = (Tokens.Text.BodySmallSize.value * Tokens.Text.BodySmallLineHeight).sp,
    ),
    bodySmall = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.CaptionSize,
        fontWeight = FontWeight(Tokens.Text.CaptionWeight),
        lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.CaptionLineHeight).sp,
    ),
    labelLarge = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.LabelLargeSize,
        fontWeight = FontWeight(Tokens.Text.LabelLargeWeight),
        lineHeight = (Tokens.Text.LabelLargeSize.value * Tokens.Text.LabelLargeLineHeight).sp,
    ),
    labelMedium = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.CaptionSize,
        fontWeight = FontWeight(Tokens.Text.CaptionWeight),
        lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.CaptionLineHeight).sp,
    ),
    labelSmall = TextStyle(
        fontFamily = fontFamily,
        fontSize = Tokens.Text.CaptionSecondarySize,
        fontWeight = FontWeight(Tokens.Text.CaptionSecondaryWeight),
        lineHeight = (Tokens.Text.CaptionSecondarySize.value * Tokens.Text.CaptionSecondaryLineHeight).sp,
    ),
)

/** 圆角 Shape：自 tokens.json borderRadius 映射，并乘主题 radiusScale（ADR-274）。 */
internal fun shapesOf(spec: LoyThemeSpec): Shapes = Shapes(
    extraSmall = RoundedCornerShape(Tokens.Radius.Sm * spec.radiusScale),
    small = RoundedCornerShape(Tokens.Radius.Md * spec.radiusScale),
    medium = RoundedCornerShape(Tokens.Radius.Lg * spec.radiusScale),
    large = RoundedCornerShape(Tokens.Radius.Xl * spec.radiusScale),
    extraLarge = RoundedCornerShape(Tokens.Radius.Card * spec.radiusScale),
)

/** 默认圆角（未指定主题时 = 内置默认主题）。 */
private val Shapes = shapesOf(DefaultLightSpec)

@Composable
fun LoyShowdownTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    /** 主题解析结果（ADR-274）；null = 内置默认主题，行为与改造前完全一致。 */
    spec: LoyThemeSpec? = null,
    content: @Composable () -> Unit
) {
    val activeSpec = spec ?: if (darkTheme) DefaultDarkSpec else DefaultLightSpec
    val palette = loyPaletteFor(activeSpec)
    // 字体档变化才重建 Typography（15 档 TextStyle，避免每次重组都建对象，L1-009）
    val typography = remember(activeSpec.fontFamily) {
        typographyOf(fontFamilyOf(activeSpec.fontFamily))
    }
    val motion = remember(activeSpec.motionScale) { motionOf(activeSpec.motionScale) }
    CompositionLocalProvider(
        LocalLoyPalette provides palette,
        LocalLoyMotion provides motion,
    ) {
        MaterialTheme(
            colorScheme = colorSchemeOf(activeSpec),
            typography = typography,
            shapes = shapesOf(activeSpec),
            content = content
        )
    }
}