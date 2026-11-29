package com.loyshowdown.core.data.repository

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** ADR-302 D12：settle roster → 悬浮助手 stats 名单（纯函数回归锁）。 */
class SettleRosterStatsNamesTest {

    private fun row(
        side: String = "my",
        slot: Long,
        name: String,
        form: String = "",
        formConfId: Long = 0L,
    ): String = """{"side":"$side","slot":$slot,"cluster_id":$slot,"conf_id":$slot,
        "form_conf_id":$formConfId,"name":"$name","form":"$form","battled":false,"player_id":1}"""

    @Test
    fun `我方行按槽序收名，带形态名拼全标签`() {
        val roster = "[${row(slot = 2, name = "水灵")},${row(slot = 1, name = "鸭吉吉", form = "起来鸭")}]"
        assertEquals(listOf("鸭吉吉（起来鸭）", "水灵"), SettleRosterStatsNames.myNames(roster))
    }

    @Test
    fun `随机位哨兵排除且敌方行不收`() {
        val roster = """[
            ${row(slot = 1, name = "帕帕斯卡")},
            ${row(slot = 3, name = "抽中的随机", formConfId = 20_000_000L)},
            ${row(side = "enemy", slot = 1, name = "恶魔狼")}
        ]"""
        assertEquals(listOf("帕帕斯卡"), SettleRosterStatsNames.myNames(roster))
    }

    @Test
    fun `空名行跳过与空输入安全回落`() {
        val roster = "[${row(slot = 1, name = "")},${row(slot = 2, name = " ")}]"
        assertTrue(SettleRosterStatsNames.myNames(roster).isEmpty())
        assertTrue(SettleRosterStatsNames.myNames(null).isEmpty())
        assertTrue(SettleRosterStatsNames.myNames("not-json").isEmpty())
        assertTrue(SettleRosterStatsNames.myNames("{}").isEmpty())
    }
}
