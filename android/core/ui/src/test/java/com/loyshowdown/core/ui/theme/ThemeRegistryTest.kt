package com.loyshowdown.core.ui.theme

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ThemeRegistry 单测（ADR-274 A11）
 *
 * 覆盖「解析链」的四条不变量 —— 它们一旦破了，换主题就会在某个端静默失效：
 *  1. 默认包 = 基底（升级零视觉变化）
 *  2. 稀疏覆盖只改声明键，未声明键回落基底
 *  3. 未知 id / 非法字体档 → 回落默认（不抛错、不白屏）
 *  4. 倍率 clamp（radius 0.5–1.5、motion 0–1.5）+ `full` 圆角不缩放
 */
class ThemeRegistryTest {

    @Test
    fun `默认包在两种模式下与基底逐键一致`() {
        val light = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = false)
        val dark = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = true)

        assertEquals("浅色缺键", ThemeRegistry.baseColors(false), light.colors)
        assertEquals("暗色缺键", ThemeRegistry.baseColors(true), dark.colors)
        assertEquals("mist 不应改变 radius", 1f, light.radiusScale, 0.0001f)
        assertEquals("mist 不应改变 motion", 1f, light.motionScale, 0.0001f)
    }

    @Test
    fun `自定义包只覆盖声明键_其余回落基底_未知键被忽略`() {
        // 用合成包而不是内置包：内置包几乎覆盖全部键，无法验证「未声明回落」。
        val pack = ThemePackData(
            id = "user.test",
            nameZh = "测试",
            nameEn = "test",
            lightColors = mapOf(
                "primary" to Color(0xFF123456),
                // 基底没有的键：解析链必须忽略（不能凭空多出一个颜色）
                "notAToken" to Color(0xFF000000),
            ),
        )
        ThemeRegistry.registerUserPacks(listOf(pack))
        try {
            val spec = ThemeRegistry.resolve("user.test", isDark = false)
            val base = ThemeRegistry.baseColors(false)
            assertEquals(Color(0xFF123456), spec.colors["primary"])
            assertEquals("未知键不得进入颜色表", base.keys, spec.colors.keys)
            (base.keys - "primary").forEach { key ->
                assertEquals("$key 应回落基底", base[key], spec.colors[key])
            }
        } finally {
            ThemeRegistry.registerUserPacks(emptyList())
        }
    }

    @Test
    fun `未知主题包与非法字体档回落默认且不抛错`() {
        val ghost = ThemeRegistry.resolve("user.does-not-exist", isDark = false)
        assertEquals("未知 id 应回落默认包", BuiltinThemes.Default.id, ghost.packId)
        assertEquals(ThemeRegistry.baseColors(false), ghost.colors)

        val badFont = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = false, fontFamily = "comic-sans")
        assertEquals("非法字体档应回落 harmony", "harmony", badFont.fontFamily)

        val okFont = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = false, fontFamily = "serif")
        assertEquals("serif", okFont.fontFamily)
    }

    @Test
    fun `倍率被 clamp 到合法区间`() {
        val big = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = false, radiusScale = 5f, motionScale = 9f)
        assertEquals(ThemeRegistry.MAX_RADIUS_SCALE, big.radiusScale, 0.0001f)
        assertEquals(1.5f, big.motionScale, 0.0001f)

        val small = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = false, radiusScale = 0.01f)
        assertEquals(ThemeRegistry.MIN_RADIUS_SCALE, small.radiusScale, 0.0001f)

        // 0 是「关闭动效」的合法值，不能被当成「未设置」
        val off = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = false, motionScale = 0f)
        assertEquals(0f, off.motionScale, 0.0001f)
    }

    @Test
    fun `radiusDp 对 full 档不缩放_普通档按倍率缩放`() {
        val spec = ThemeRegistry.resolve(BuiltinThemes.Default.id, isDark = false, radiusScale = 1.5f)
        assertEquals("full 不参与缩放", 999f, ThemeRegistry.radiusDp("full", 999f, spec), 0.0001f)
        assertEquals("普通档应缩放", 12f, ThemeRegistry.radiusDp("md", 8f, spec), 0.0001f)
        // 上限保护：极端倍率不会超出 MAX_RADIUS_DP
        assertEquals(ThemeRegistry.MAX_RADIUS_DP, ThemeRegistry.radiusDp("card", 100f, spec), 0.0001f)
    }

    @Test
    fun `四套内置包都能解析且颜色表完整`() {
        BuiltinThemes.all.forEach { pack ->
            listOf(false, true).forEach { isDark ->
                val spec = ThemeRegistry.resolve(pack.id, isDark)
                assertEquals("${pack.id} dark=$isDark 包 id 错位", pack.id, spec.packId)
                assertEquals(
                    "${pack.id} dark=$isDark 缺键",
                    ThemeRegistry.baseColors(isDark).keys,
                    spec.colors.keys,
                )
                assertNotEquals("${pack.id} 颜色表为空", 0, spec.colors.size)
            }
        }
    }
}
