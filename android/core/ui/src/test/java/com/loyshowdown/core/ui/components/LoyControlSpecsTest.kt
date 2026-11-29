package com.loyshowdown.core.ui.components

import com.loyshowdown.core.ui.theme.Tokens
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 控件规格守卫（ADR-342 §5 · B54 W0）。
 *
 * 守的是「组件规格 == 令牌组合」这条不变量：
 * 1. 新增的按压令牌值与档位未漂移；
 * 2. 三档按钮涌现高度 = 24 / 40 / 48 且严格递增（规格表错位必红）；
 * 3. 每档内距/字号/圆角逐个等于对应 `Tokens.*`（有人改回字面量必红）；
 * 4. chip 与 Web 逐值同构（4×12 + 12sp → 24dp）；
 * 5. 输入框单行高度 = 搜索框同档 40dp。
 *
 * 变异验证（2026-11-11 实测）：把 Md 竖内距 `Spacing.S10` 改为 `Spacing.Sm`，
 * 第 2、3 条失败；还原后全绿。
 */
class LoyControlSpecsTest {

    @Test
    fun `pressScale token equals web press scale`() {
        assertEquals(0.96f, Tokens.Anim.PressScale, 0.0001f)
        assertTrue(
            "按压系数应在 (0.9, 1.0) 之间，当前 ${Tokens.Anim.PressScale}",
            Tokens.Anim.PressScale > 0.9f && Tokens.Anim.PressScale < 1.0f,
        )
        // 按压时长取 micro 档（Web Button 100ms / Flutter HarmonyUtilityCard 100ms）
        assertEquals(100, Tokens.Anim.DurationMicroMs)
    }

    @Test
    fun `button sizes emerge to 24 40 48 and increase strictly`() {
        val sm = LoyControlSpecs.Button.getValue(LoyButtonSize.Sm).emergentHeight
        val md = LoyControlSpecs.Button.getValue(LoyButtonSize.Md).emergentHeight
        val lg = LoyControlSpecs.Button.getValue(LoyButtonSize.Lg).emergentHeight

        // 容差 0.05：lineHeight 是倍率（12×1.33=15.96），涌现高度不会恰好落在整数上，
        // 断言的是「档位可复算且落在 24/40/48」，不是浮点精确相等。
        assertEquals("Sm 涌现高度", 24f, sm, 0.05f)
        assertEquals("Md 涌现高度（审查意见目标档 40）", 40f, md, 0.05f)
        assertEquals("Lg 涌现高度", 48f, lg, 0.05f)
        assertTrue("尺寸必须严格递增：$sm < $md < $lg", sm < md && md < lg)
    }

    @Test
    fun `button spec fields come from tokens not literals`() {
        val sm = LoyControlSpecs.Button.getValue(LoyButtonSize.Sm)
        assertEquals(Tokens.Text.CaptionSize, sm.fontSize)
        assertEquals(Tokens.Text.CaptionLineHeight, sm.lineHeight)
        assertEquals(Tokens.Spacing.Xs, sm.paddingV)
        assertEquals(Tokens.Spacing.Sm, sm.paddingH)
        assertEquals(Tokens.Radius.Sm, sm.radius)

        val md = LoyControlSpecs.Button.getValue(LoyButtonSize.Md)
        assertEquals(Tokens.Text.BodySmallSize, md.fontSize)
        assertEquals(Tokens.Text.BodySmallLineHeight, md.lineHeight)
        assertEquals(Tokens.Spacing.S10, md.paddingV)
        assertEquals(Tokens.Spacing.Md, md.paddingH)
        assertEquals(Tokens.Radius.Ctrl, md.radius)

        val lg = LoyControlSpecs.Button.getValue(LoyButtonSize.Lg)
        assertEquals(Tokens.Text.BodySize, lg.fontSize)
        assertEquals(Tokens.Text.BodyLineHeight, lg.lineHeight)
        assertEquals(Tokens.Spacing.Md, lg.paddingV)
        assertEquals(Tokens.Spacing.Lg, lg.paddingH)
        assertEquals(Tokens.Radius.Ctrl, lg.radius)

        // 三档同一字重（Web Button fontWeight 600）
        assertEquals(listOf(600, 600, 600), LoyControlSpecs.Button.values.map { it.fontWeight })
    }

    @Test
    fun `chip matches web tag editor`() {
        assertEquals(Tokens.Spacing.Xs, LoyControlSpecs.ChipPaddingV)
        assertEquals(Tokens.Spacing.Md, LoyControlSpecs.ChipPaddingH)
        assertEquals(Tokens.Text.CaptionSize, LoyControlSpecs.ChipFontSize)
        assertEquals("chip 涌现高度（Web TagEditor 4x12 + 12sp）", 24f, LoyControlSpecs.chipEmergentHeight, 0.05f)
        assertEquals(Tokens.Text.CaptionWeight, LoyControlSpecs.ChipDefaultWeight)
        assertTrue(
            "选中 chip 需比默认更重（600 vs ${Tokens.Text.CaptionWeight}）",
            LoyControlSpecs.ChipSelectedWeight > LoyControlSpecs.ChipDefaultWeight,
        )
    }

    @Test
    fun `text field single line height equals search input`() {
        assertEquals(Tokens.Dimensions.SearchInputHeight, LoyControlSpecs.TextFieldMinHeight)
        assertEquals(40f, LoyControlSpecs.TextFieldMinHeight.value, 0.01f)
        assertEquals(Tokens.Text.BodySmallSize, LoyControlSpecs.TextFieldFontSize)
    }
}
