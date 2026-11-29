package com.loyshowdown.app.overlay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [battleDisplayMode] / [computedFacesAllowed] 单元测试。
 *
 * 这两条纯函数是面板「观战三砍」与 HUD「推算面停发」的**唯一判定入口**
 * （ADR-414 AD-3；R-03 判据 3/4 返工）。锁定的机械判据：
 * 1. **视觉模式（协议采集未运行，`stabilized=false`）行为如旧**：即使探针 viewMode
 *    残留 `spectate`，也**不得**收口——面板全量、HUD 推算面照常（R-03 判据 4 防倒置）；
 * 2. 稳定化生效时：`spectate` ⇒ 只留回合动态；`participate` / `unknown` ⇒ 全量
 *    （2026-11-28 用户修订：unknown 不再收口，协议真值只作字段级权威）；
 * 3. HUD 推算面开关 = 面板 `turnsOnly` 的镜像（防 HUD 面回潮加回 damage/threat/speed）。
 *
 * ✅ L2-004（纯函数可单测）、L1-016（面板/HUD 用同一判定，禁止各写一份）
 */
class BattleDisplayModeTest {

    @Test
    fun `visual path keeps the legacy full panel regardless of stale probe mode`() {
        // 协议采集未运行：探针 viewMode 空串（视觉路径常态）。
        assertFalse(battleDisplayMode("", stabilized = false).turnsOnly)
        assertFalse(battleDisplayMode("", stabilized = false).spectate)
        // 残留上一拍的判定值（采集刚停）：同样不收口——stabilized=false 即全量。
        assertFalse(battleDisplayMode(VIEW_MODE_SPECTATE, stabilized = false).turnsOnly)
        assertFalse(battleDisplayMode(VIEW_MODE_UNKNOWN, stabilized = false).turnsOnly)
        // HUD：视觉模式推算面照常。
        assertTrue(computedFacesAllowed("", stabilized = false))
        assertTrue(computedFacesAllowed(VIEW_MODE_SPECTATE, stabilized = false))
    }

    @Test
    fun `stabilized unknown keeps the full panel without declaring spectate`() {
        val mode = battleDisplayMode(VIEW_MODE_UNKNOWN, stabilized = true)
        // 2026-11-28 用户修订：unknown 不再收口——全量面板，但**不显示观战头行**。
        assertFalse(mode.turnsOnly)
        assertFalse(mode.spectate)
        assertTrue(computedFacesAllowed(VIEW_MODE_UNKNOWN, stabilized = true))
        // 空串（旧壳/未判定）在稳定化生效时等价 unknown：同样全量。
        assertFalse(battleDisplayMode("", stabilized = true).turnsOnly)
        assertTrue(computedFacesAllowed("", stabilized = true))
    }

    @Test
    fun `stabilized spectate collapses to head line plus turn log`() {
        val mode = battleDisplayMode(VIEW_MODE_SPECTATE, stabilized = true)
        assertTrue(mode.spectate)
        assertTrue(mode.turnsOnly)
        // HUD 推算面（damage/threat/speed/军师/配置推断/技能池）全部停发。
        assertFalse(computedFacesAllowed(VIEW_MODE_SPECTATE, stabilized = true))
    }

    @Test
    fun `stabilized participate keeps every face`() {
        val mode = battleDisplayMode(VIEW_MODE_PARTICIPATE, stabilized = true)
        assertFalse(mode.turnsOnly)
        assertFalse(mode.spectate)
        assertTrue(computedFacesAllowed(VIEW_MODE_PARTICIPATE, stabilized = true))
        assertEquals(BattleDisplayMode(), battleDisplayMode(VIEW_MODE_PARTICIPATE, stabilized = true))
    }
}
