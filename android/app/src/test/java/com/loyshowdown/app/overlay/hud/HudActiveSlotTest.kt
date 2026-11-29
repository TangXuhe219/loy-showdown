package com.loyshowdown.app.overlay.hud

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * HUD 出战槽消费单点守卫（ADR-345 批，2026-11-14）。
 *
 * 锁死契约：`OverlayState.protocolActiveMy/Enemy` 是 1 基槽号（Rust
 * `PanelSnapshot.activeSlot`，1..6）。旧 HUD 直接当 0 基下标 ⇒ 出战位 1 读到
 * 2 号位数据；本测试防该口径回退（变异：去掉 `-1` 即槽1⇒下标1 断言失败）。
 */
class HudActiveSlotTest {

    private val pets = listOf("甲", "乙", "丙")

    @Test
    fun `槽1 = 首只（1 基契约）`() {
        assertEquals("甲", activeBySlot(pets, 1))
    }

    @Test
    fun `槽3 = 第三只`() {
        assertEquals("丙", activeBySlot(pets, 3))
    }

    @Test
    fun `空槽号 = null 不猜`() {
        assertNull(activeBySlot(pets, null))
    }

    @Test
    fun `越界与非法槽 = null（0 不是合法槽）`() {
        assertNull(activeBySlot(pets, 0))
        assertNull(activeBySlot(pets, 4))
        assertNull(activeBySlot(pets, -1))
    }
}
