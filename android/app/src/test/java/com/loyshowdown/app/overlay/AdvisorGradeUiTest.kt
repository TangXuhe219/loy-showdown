package com.loyshowdown.app.overlay

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * [AdvisorGradeUi] 单元测试（ADR-103 批 A3 · D1=B/D2 拍板落地）。
 *
 * 覆盖：三档展示序与存储值、非法值回落默认档（prefs 可能被外部写入不抛出）、
 * 当前档胶囊文案、持久化键单一来源。
 *
 * ✅ 符合 L2-004（纯映射可单测）、L1-018（预算语义不另造口径，仅展示名映射）
 */
class AdvisorGradeUiTest {

    @Test
    fun `三档展示序与存储值`() {
        assertEquals(
            listOf("Free" to "快速", "Standard" to "均衡", "Elite" to "深度"),
            AdvisorGradeUi.OPTIONS.map { it.value to it.label },
        )
        // 预算标注取 grade_config 真值（Free=200ms/Standard=800ms/Elite=2000ms）
        assertEquals(listOf("≈0.2s", "≈0.8s", "≈2s"), AdvisorGradeUi.OPTIONS.map { it.budgetLabel })
    }

    @Test
    fun `非法值回落默认档不抛出`() {
        assertEquals("Standard", AdvisorGradeUi.optionFor(null).value)
        assertEquals("Standard", AdvisorGradeUi.optionFor("Turbo").value)
        assertEquals("Elite", AdvisorGradeUi.optionFor("Elite").value)
    }

    @Test
    fun `当前档胶囊文案`() {
        assertEquals("当前 · 均衡", AdvisorGradeUi.currentLabel("Standard"))
        assertEquals("当前 · 深度", AdvisorGradeUi.currentLabel("Elite"))
        assertEquals("当前 · 均衡", AdvisorGradeUi.currentLabel("bogus"))
    }

    @Test
    fun `持久化键单一来源`() {
        // 与 MainActivity/FloatingBallService 读写同键（floating_advisor_grade，ADR-044 D5 既有键）
        assertEquals("floating_advisor_grade", AdvisorGradeUi.PREFS_KEY)
        assertEquals("Standard", AdvisorGradeUi.DEFAULT)
    }
}
