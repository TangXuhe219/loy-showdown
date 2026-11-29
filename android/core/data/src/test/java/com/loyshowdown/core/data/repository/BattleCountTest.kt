package com.loyshowdown.core.data.repository

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 「我的」页对局计数口径单测（ADR-293 / ADR-296）。
 *
 * 三态：双通道可达 = PVP + 全模式；仅全模式失败 = PVP + 本机非助手；PVP 不可达 = 本机总数。
 */
class BattleCountTest {

    @Test
    fun `both channels available sums pvp and client`() {
        assertEquals(23, BattleCount.compute(pvpTotal = 20, clientTotal = 3, localTotal = 5, localOnly = 4))
    }

    @Test
    fun `client channel failed falls back to local non assistant`() {
        assertEquals(24, BattleCount.compute(pvpTotal = 20, clientTotal = null, localTotal = 5, localOnly = 4))
    }

    @Test
    fun `pvp unavailable falls back to local total`() {
        assertEquals(5, BattleCount.compute(pvpTotal = null, clientTotal = 3, localTotal = 5, localOnly = 4))
    }

    @Test
    fun `zero is a valid count not missing`() {
        assertEquals(0, BattleCount.compute(pvpTotal = 0, clientTotal = 0, localTotal = 0, localOnly = 0))
    }
}
