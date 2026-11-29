package com.loyshowdown.core.ui.theme

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Modifier

/**
 * LoyPalette ↔ Tokens.Colors 逐键守卫（RM-AND-001 第二批）
 *
 * 目的：`LoyThemeColors` 的 KDoc 承诺「浅色下与 Tokens.Colors 逐值相等（零视觉变化）」。
 * 扩成员时若顺手换了取值键、或塞了字面量，只有暗色 / 换主题时才暴露 —— 本测试把承诺变成断言。
 *
 * 覆盖四条不变量：
 *  1. 浅色调色板 == Tokens.Colors（29 个颜色键，逐值相等）；
 *  2. 暗色调色板 == Tokens.ColorsDark；无暗色档的键由 BASE_DARK 回落浅色值；
 *  3. LoyPalette 字段集合 == 本测试的键清单（扩成员忘了加守卫会红，加键不加令牌也会红）；
 *  4. 暗色缺档键是文档登记的那 4 个（tokens.json 补了暗色档时按新值自动生效，不产生假红）。
 *
 * 色值唯一真相源仍是 packages/design-tokens/tokens.json（经 [Tokens] 生成）——
 * 本测试只做「转引是否忠实」的比对，禁止在此写任何色字面量（L1-007/008）。
 */
class LoyPaletteTokensTest {

    /** 浅色基准：键 → Tokens.Colors 同名字段（与 [loyPaletteFor] 的取键一一对应）。 */
    private val lightTokens: Map<String, Color> = mapOf(
        "primary" to Tokens.Colors.Primary,
        "primaryHover" to Tokens.Colors.PrimaryHover,
        "primarySoft" to Tokens.Colors.PrimarySoft,
        "onPrimary" to Tokens.Colors.OnPrimary,
        "secondary" to Tokens.Colors.Secondary,
        "accent" to Tokens.Colors.Accent,
        "background" to Tokens.Colors.Background,
        "backgroundSecondary" to Tokens.Colors.BackgroundSecondary,
        "surface" to Tokens.Colors.Surface,
        "surfaceSecondary" to Tokens.Colors.SurfaceSecondary,
        "surfaceSecondaryStrong" to Tokens.Colors.SurfaceSecondaryStrong,
        "navBackground" to Tokens.Colors.NavBackground,
        "textPrimary" to Tokens.Colors.TextPrimary,
        "textSecondary" to Tokens.Colors.TextSecondary,
        "textTertiary" to Tokens.Colors.TextTertiary,
        "textFourth" to Tokens.Colors.TextFourth,
        "divider" to Tokens.Colors.Divider,
        "dividerStrong" to Tokens.Colors.DividerStrong,
        "success" to Tokens.Colors.Success,
        "info" to Tokens.Colors.Info,
        "warning" to Tokens.Colors.Warning,
        "warningBg" to Tokens.Colors.WarningBg,
        "warningBorder" to Tokens.Colors.WarningBorder,
        "error" to Tokens.Colors.Error,
        "errorBg" to Tokens.Colors.ErrorBg,
        "errorBorder" to Tokens.Colors.ErrorBorder,
        "traitActive" to Tokens.Colors.TraitActive,
        "traitActiveBg" to Tokens.Colors.TraitActiveBg,
        "markClear" to Tokens.Colors.MarkClear,
    )

    /** 暗色覆盖：只列 colorsDark 真正登记过暗色档的键（缺档键见 [darkFallbackKeys]）。 */
    private val darkOverrides: Map<String, Color> = mapOf(
        "primary" to Tokens.ColorsDark.Primary,
        "primaryHover" to Tokens.ColorsDark.PrimaryHover,
        "primarySoft" to Tokens.ColorsDark.PrimarySoft,
        "onPrimary" to Tokens.ColorsDark.OnPrimary,
        "secondary" to Tokens.ColorsDark.Secondary,
        "accent" to Tokens.ColorsDark.Accent,
        "background" to Tokens.ColorsDark.Background,
        "backgroundSecondary" to Tokens.ColorsDark.BackgroundSecondary,
        "surface" to Tokens.ColorsDark.Surface,
        "surfaceSecondary" to Tokens.ColorsDark.SurfaceSecondary,
        "surfaceSecondaryStrong" to Tokens.ColorsDark.SurfaceSecondaryStrong,
        "navBackground" to Tokens.ColorsDark.NavBackground,
        "textPrimary" to Tokens.ColorsDark.TextPrimary,
        "textSecondary" to Tokens.ColorsDark.TextSecondary,
        "textTertiary" to Tokens.ColorsDark.TextTertiary,
        "textFourth" to Tokens.ColorsDark.TextFourth,
        "divider" to Tokens.ColorsDark.Divider,
        "dividerStrong" to Tokens.ColorsDark.DividerStrong,
        "success" to Tokens.ColorsDark.Success,
        "warning" to Tokens.ColorsDark.Warning,
        "warningBg" to Tokens.ColorsDark.WarningBg,
        "warningBorder" to Tokens.ColorsDark.WarningBorder,
        "error" to Tokens.ColorsDark.Error,
        "errorBg" to Tokens.ColorsDark.ErrorBg,
        "errorBorder" to Tokens.ColorsDark.ErrorBorder,
    )

    /**
     * colorsDark 缺档键（tokens.json 未登记暗色值）：
     * info / traitActive / traitActiveBg / markClear —— 暗色下沿用浅色值（BASE_DARK 口径）。
     * traitActiveBg 的亮斑缺口在 tokens.json 仍挂账待裁决，补档后本断言按子集判定不受影响。
     */
    private val darkFallbackKeys: Set<String> = setOf("info", "traitActive", "traitActiveBg", "markClear")

    /** 调色板实际值（显式展开：新增字段未同步此处会在 [LoyPalette 字段守卫] 里被点名）。 */
    private fun paletteValues(p: LoyPalette): Map<String, Color> = mapOf(
        "primary" to p.primary,
        "primaryHover" to p.primaryHover,
        "primarySoft" to p.primarySoft,
        "onPrimary" to p.onPrimary,
        "secondary" to p.secondary,
        "accent" to p.accent,
        "background" to p.background,
        "backgroundSecondary" to p.backgroundSecondary,
        "surface" to p.surface,
        "surfaceSecondary" to p.surfaceSecondary,
        "surfaceSecondaryStrong" to p.surfaceSecondaryStrong,
        "navBackground" to p.navBackground,
        "textPrimary" to p.textPrimary,
        "textSecondary" to p.textSecondary,
        "textTertiary" to p.textTertiary,
        "textFourth" to p.textFourth,
        "divider" to p.divider,
        "dividerStrong" to p.dividerStrong,
        "success" to p.success,
        "info" to p.info,
        "warning" to p.warning,
        "warningBg" to p.warningBg,
        "warningBorder" to p.warningBorder,
        "error" to p.error,
        "errorBg" to p.errorBg,
        "errorBorder" to p.errorBorder,
        "traitActive" to p.traitActive,
        "traitActiveBg" to p.traitActiveBg,
        "markClear" to p.markClear,
    )

    private fun palette(isDark: Boolean): LoyPalette =
        loyPaletteFor(ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = isDark))

    @Test
    fun `浅色调色板与浅色令牌逐值相等`() {
        assertEquals(
            "浅色下 LoyThemeColors 必须与 Tokens.Colors 逐值相等（零视觉变化）",
            lightTokens,
            paletteValues(palette(isDark = false)),
        )
    }

    @Test
    fun `暗色调色板等于 ColorsDark_无暗色档键回落浅色`() {
        val expected = lightTokens + darkOverrides
        assertEquals(
            "暗色下应取 Tokens.ColorsDark；未登记暗色档的键回落浅色值",
            expected,
            paletteValues(palette(isDark = true)),
        )
    }

    @Test
    fun `暗色缺档键仅为文档登记的四个`() {
        val missing = lightTokens.keys - darkOverrides.keys
        assertTrue(
            "暗色缺档键出现未登记项（实际=$missing）：tokens.json 新增颜色键时须补 colorsDark 档，或登记为回落项",
            darkFallbackKeys.containsAll(missing),
        )
    }

    @Test
    fun `LoyPalette 字段集合与守卫清单一一对应`() {
        // 反射读字段名（不读值，规避 Kotlin 值类方法名混淆）：成员增删必须同步本测试与 loyPaletteFor。
        val fields = LoyPalette::class.java.declaredFields
            .filterNot { Modifier.isStatic(it.modifiers) || it.isSynthetic }
            .map { it.name }
            .toSet()
        assertEquals(
            "LoyPalette 成员集合须与 tokens.json colors 颜色键一一对应（新增成员请同步本测试）",
            lightTokens.keys,
            fields,
        )
    }
}
