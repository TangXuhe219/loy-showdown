package com.loyshowdown.app.overlay

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 技能名闸守卫（ADR-345 批，2026-11-14）——语义逐条对齐桌面 skillNameGuards.ts。
 * 变异验证：删任一判据（如 `^水(星)?\d+$`）即对应负例转绿失败。
 */
class SkillNameGuardsTest {

    @Test
    fun `引擎空槽默认动作判占位`() {
        assertTrue(SkillNameGuards.isPlaceholder("撞击"))
        assertTrue(SkillNameGuards.isPlaceholder("聚能"))
        assertTrue(SkillNameGuards.isPlaceholder("赋予效果用技能"))
        assertTrue(SkillNameGuards.isPlaceholder("文本待补充"))
        assertTrue(SkillNameGuards.isPlaceholder("？？？"))
    }

    @Test
    fun `pak 研发代号判占位`() {
        assertTrue(SkillNameGuards.isPlaceholder("水1"))
        assertTrue(SkillNameGuards.isPlaceholder("水星水1"))
        assertTrue(SkillNameGuards.isPlaceholder("S3流明坎德拉B"))
        assertTrue(SkillNameGuards.isPlaceholder("X1测试用技能"))
    }

    @Test
    fun `unresolved 与效果编号判占位`() {
        assertTrue(SkillNameGuards.isPlaceholder("效果#123"))
        assertTrue(SkillNameGuards.isPlaceholder(null))
        assertTrue(SkillNameGuards.isPlaceholder("  "))
    }

    @Test
    fun `真实技能名放行`() {
        assertFalse(SkillNameGuards.isPlaceholder("过山车"))
        assertFalse(SkillNameGuards.isPlaceholder("应对！水泡盾"))
        assertFalse(SkillNameGuards.isPlaceholder("藤绞"))
    }
}
