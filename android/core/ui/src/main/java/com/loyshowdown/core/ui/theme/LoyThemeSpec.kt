package com.loyshowdown.core.ui.theme

import androidx.compose.ui.graphics.Color

/**
 * 主题包数据（Android 侧）—— 由 `tools/gen_tokens.py` 从 themes 目录下的 theme.json 生成到 [BuiltinThemes]。
 *
 * 与 Web 侧 `ThemePack` 同源同语义：颜色是**稀疏覆盖**（只写与 [Tokens] 基底不同的键），
 * 缺键回落基底 ⇒ tokens.json 新增键时所有主题自动继承，不会「缺色」。
 *
 * 阴影与字体族档不进入 Android：阴影走 elevation 模型（无 box-shadow 等价物）、
 * 字体族档 `[PENDING]`（见 ADR-274 §9.7）。
 *
 * ✅ 符合 L1-008（单一真相源为 themes 目录下的 theme.json）
 */
data class ThemePackData(
    val id: String,
    val nameZh: String,
    val nameEn: String,
    val lightColors: Map<String, Color> = emptyMap(),
    val darkColors: Map<String, Color> = emptyMap(),
    val radiusScale: Float = 1f,
    val motionScale: Float = 1f,
    /** 字体族档（harmony/system/serif/mono；见 Theme.fontFamilyOf）。 */
    val fontFamily: String = "harmony",
)

/**
 * 解析后的主题（Android 侧运行时契约）。
 *
 * 与 Web `ResolvedTheme` 同构但**只含 Android 消费得动的维度**：颜色全表 + 圆角倍率 +
 * 动效倍率。跨端一致性由 golden 契约夹具守护（ADR-274 §4.2）。
 */
data class LoyThemeSpec(
    val packId: String,
    val isDark: Boolean,
    val colors: Map<String, Color>,
    val radiusScale: Float,
    val motionScale: Float,
    val fontFamily: String,
) {
    /** 取色（键与 tokens.json 一致：primary / textPrimary / divider …）。 */
    fun color(key: String, fallback: Color): Color = colors[key] ?: fallback
}

/**
 * 主题解析器（Android）—— 纯函数，无 Context / 无 IO，可 JVM 单测。
 *
 * 解析链与 Web 完全一致：基底（按模式）→ 主题包稀疏覆盖 → 用户倍率覆盖 → clamp。
 * 未知键不生效（主题包出现基底没有的键 = 上游校验失败，这里只忽略，不写入）。
 */
object ThemeRegistry {

    /** 用户主题包（运行时注册；由 app 壳从 filesDir/themes 载入后注入，core/ui 不碰文件 IO）。 */
    private val userPacks = LinkedHashMap<String, ThemePackData>()

    /** 注册/刷新用户包（幂等；传空列表即清空）。 */
    @Synchronized
    fun registerUserPacks(packs: List<ThemePackData>) {
        userPacks.clear()
        packs.forEach { userPacks[it.id] = it }
    }

    /** 当前可用的用户包 id（设置页列用）。 */
    @Synchronized
    fun userPackIds(): List<String> = userPacks.keys.toList()

    @Synchronized
    fun findPack(id: String): ThemePackData? = userPacks[id] ?: BuiltinThemes.byId[id]

    /** 基底色表（供校验器/调试复用；避免各端各抄一份 28 键）。 */
    fun baseColors(isDark: Boolean): Map<String, Color> = if (isDark) BASE_DARK else BASE_LIGHT

    /** 圆角倍率范围（与 Web RADIUS_SCALE_RANGE 对齐） */
    const val MIN_RADIUS_SCALE = 0.5f
    const val MAX_RADIUS_SCALE = 1.5f
    /** 单个圆角上限（px；`full` 档除外） */
    const val MAX_RADIUS_DP = 40f

    /** 基底浅色（键名与 tokens.json 一致）。 */
    private val BASE_LIGHT: Map<String, Color> = mapOf(
        "primary" to Tokens.Colors.Primary,
        "primaryHover" to Tokens.Colors.PrimaryHover,
        "primarySoft" to Tokens.Colors.PrimarySoft,
        "secondary" to Tokens.Colors.Secondary,
        "accent" to Tokens.Colors.Accent,
        "onPrimary" to Tokens.Colors.OnPrimary,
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
        "warning" to Tokens.Colors.Warning,
        "warningBg" to Tokens.Colors.WarningBg,
        "warningBorder" to Tokens.Colors.WarningBorder,
        "error" to Tokens.Colors.Error,
        "errorBg" to Tokens.Colors.ErrorBg,
        "errorBorder" to Tokens.Colors.ErrorBorder,
        "success" to Tokens.Colors.Success,
        "info" to Tokens.Colors.Info,
        "traitActive" to Tokens.Colors.TraitActive,
        "traitActiveBg" to Tokens.Colors.TraitActiveBg,
        "markClear" to Tokens.Colors.MarkClear,
    )

    /** 基底暗色（colorsDark 缺键回落浅色 —— 与 Web themeBase 同口径）。 */
    private val BASE_DARK: Map<String, Color> = BASE_LIGHT + mapOf(
        "primary" to Tokens.ColorsDark.Primary,
        "primaryHover" to Tokens.ColorsDark.PrimaryHover,
        "primarySoft" to Tokens.ColorsDark.PrimarySoft,
        "secondary" to Tokens.ColorsDark.Secondary,
        "accent" to Tokens.ColorsDark.Accent,
        "onPrimary" to Tokens.ColorsDark.OnPrimary,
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
        "warning" to Tokens.ColorsDark.Warning,
        "warningBg" to Tokens.ColorsDark.WarningBg,
        "warningBorder" to Tokens.ColorsDark.WarningBorder,
        "error" to Tokens.ColorsDark.Error,
        "errorBg" to Tokens.ColorsDark.ErrorBg,
        "errorBorder" to Tokens.ColorsDark.ErrorBorder,
        "success" to Tokens.ColorsDark.Success,
    )

    /**
     * 解析主题。
     *
     * @param packId 主题包 id；未知 id 回落默认包（ADR-274 §4.4 降级，不抛错）
     * @param isDark 生效模式
     * @param radiusScale 用户覆盖（null = 用主题包自身设定）
     * @param motionScale 用户覆盖（null = 用主题包自身设定）
     */
    fun resolve(
        packId: String,
        isDark: Boolean,
        radiusScale: Float? = null,
        motionScale: Float? = null,
        fontFamily: String? = null,
    ): LoyThemeSpec {
        val pack = findPack(packId) ?: BuiltinThemes.Default
        val base = if (isDark) BASE_DARK else BASE_LIGHT
        val overrides = if (isDark) pack.darkColors else pack.lightColors
        val colors = base + overrides.filterKeys { it in base }
        return LoyThemeSpec(
            packId = pack.id,
            isDark = isDark,
            colors = colors,
            radiusScale = (radiusScale ?: pack.radiusScale)
                .coerceIn(MIN_RADIUS_SCALE, MAX_RADIUS_SCALE),
            motionScale = (motionScale ?: pack.motionScale).coerceIn(0f, MAX_RADIUS_SCALE),
            fontFamily = (fontFamily ?: pack.fontFamily).let {
                if (it in FONT_FAMILY_IDS) it else "harmony"
            },
        )
    }

    /** 合法字体族档（与 Web FontFamilyId 一致）。 */
    val FONT_FAMILY_IDS: Set<String> = setOf("harmony", "system", "serif", "mono")

    /** 单个圆角的最终值（`full` 档不参与缩放，与 Web 同规则）。 */
    fun radiusDp(key: String, baseDp: Float, spec: LoyThemeSpec): Float {
        if (key == "full") return baseDp
        return (baseDp * spec.radiusScale).coerceIn(0f, MAX_RADIUS_DP)
    }
}
