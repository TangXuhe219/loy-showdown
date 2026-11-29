package com.loyshowdown.app.ui

import androidx.compose.ui.unit.Density
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR-051 底栏显隐状态机单测 —— 方向口径 / 方向迟滞 / 首次隐藏门槛 / 到顶必显 / 复位。
 *
 * 存在理由：**方向做反是静默缺陷**（不报错，只是行为与设计相反，且肉眼在真机上很容易被
 * 「看起来像在跟随手指」蒙混过去），故把方向语义钉成可回归的断言。
 *
 * 口径（与 Web 侧同构）：传给 [BottomBarAutoHideState.onScrollDelta] 的增量
 * **正值 = 内容前进**（往下读，等价手指上滑），负值 = 内容回看。
 * ⚠️ Compose 原生嵌套滚动增量符号与之相反，取负发生在 [BottomBarScrollConnection]；
 * 本测试只覆盖状态机，不覆盖该换算（换算的符号依据见 ADR-051 §3.2）。
 *
 * `Density(1f)` ⇒ 1dp = 1px ⇒ 阈值即 24px（迟滞）/ 56px（首隐门槛）。
 */
class BottomBarAutoHideStateTest {

    private fun newState() = BottomBarAutoHideState(Density(1f))

    // ── 方向口径（本测试的核心） ──────────────────────────────

    @Test
    fun `内容前进逾门槛则隐藏`() {
        val state = newState()
        repeat(4) { state.onScrollDelta(24f) } // 净前进 96 > 56，同向累计 96 ≥ 24
        assertTrue("持续前进应隐藏底栏", state.hidden)
    }

    @Test
    fun `内容回看逾阈值则显示`() {
        val state = newState()
        repeat(4) { state.onScrollDelta(24f) }
        assertTrue(state.hidden)

        repeat(2) { state.onScrollDelta(-24f) } // 同向累计 -48 ≤ -24
        assertFalse("回看应恢复底栏", state.hidden)
    }

    @Test
    fun `纯回看永不隐藏`() {
        val state = newState()
        repeat(20) { state.onScrollDelta(-24f) }
        assertFalse("回看方向不得隐藏底栏（方向做反的回归哨兵）", state.hidden)
    }

    // ── 方向迟滞 ─────────────────────────────────────────────

    @Test
    fun `换向未逾迟滞不切换`() {
        val state = newState()
        state.onScrollDelta(10f)
        state.onScrollDelta(-10f) // 换向即从 -10 重算，|−10| < 24
        assertFalse(state.hidden)
    }

    @Test
    fun `往复抖动不隐藏`() {
        val state = newState()
        repeat(10) {
            state.onScrollDelta(12f)
            state.onScrollDelta(-12f)
        }
        assertFalse("往复抖动不得触发隐藏", state.hidden)
    }

    // ── 首次隐藏门槛 ─────────────────────────────────────────

    @Test
    fun `轻推一下不隐藏`() {
        val state = newState()
        state.onScrollDelta(30f) // 同向累计 30 ≥ 24，但净前进 30 未过 56
        assertFalse("净前进未过首隐门槛不得隐藏", state.hidden)
    }

    // ── 到顶必显 ─────────────────────────────────────────────

    @Test
    fun `回到顶部必显`() {
        val state = newState()
        repeat(4) { state.onScrollDelta(24f) }
        assertTrue(state.hidden)

        // 回看累计超过此前总前进量 ⇒ 净前进量归零 ⇒ 视为回到顶部
        state.onScrollDelta(-1000f)
        assertFalse("净前进量归零（回到顶部）必须显示底栏", state.hidden)
    }

    // ── 复位 ────────────────────────────────────────────────

    @Test
    fun `复位回显示态`() {
        val state = newState()
        repeat(4) { state.onScrollDelta(24f) }
        assertTrue(state.hidden)

        state.reset() // 路由切换 / 关闭沉浸模式
        assertFalse(state.hidden)
    }

    @Test
    fun `复位后再前进仍可隐藏`() {
        val state = newState()
        repeat(4) { state.onScrollDelta(24f) }
        state.reset()
        repeat(4) { state.onScrollDelta(24f) }
        assertTrue("复位只清累计量，不应破坏后续判定", state.hidden)
    }

    @Test
    fun `零增量不改变状态`() {
        val state = newState()
        state.onScrollDelta(0f)
        assertFalse(state.hidden)
    }
}
