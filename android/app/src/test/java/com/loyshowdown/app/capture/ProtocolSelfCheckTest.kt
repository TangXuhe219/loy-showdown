package com.loyshowdown.app.capture

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [ProtocolSelfCheck] 单元测试（ADR-183 验收辅助）。
 *
 * 覆盖：全绿判定、缺席不算失败（L1-019）、跨侧串槽/动作缺侧别/阶段机滞后/结算未落盘
 * 四类**真实历史缺陷**的检出能力。
 */
class ProtocolSelfCheckTest {

    private fun roster(side: String, slot: Int) = ProtocolCaptureProbe.RosterRow(
        side = side,
        slot = slot,
        clusterId = if (side == "my") slot.toLong() else 400L + slot,
        name = "水灵",
        form = "水灵",
        types = listOf("water"),
        hp = 100,
        hpMax = 120,
        state = 3,
    )

    private fun live(side: String, slot: Int, hp: Int) = ProtocolCaptureProbe.LiveHpRow(
        slot = slot,
        side = side,
        name = "水灵",
        hp = hp,
        hpMax = 120,
        energy = 4,
    )

    @Test
    fun `采集停滞被检出且排第一位`() {
        val result = ProtocolSelfCheck.run(
            phase = ProtocolSessionState.IDLE,
            epoch = 0,
            starterSeen = false,
            myRoster = emptyList(),
            enemyRoster = emptyList(),
            liveHp = emptyList(),
            actionLines = emptyList(),
            settleRecordLines = 0,
            settledThisEpoch = false,
            captureStalled = true,
        )
        assertFalse(result.ok)
        // 停滞必须是第一行（根因优先，避免「未观测」掩盖真实问题）。
        // 2026-11-04（B40 顺手修）：实现文案 10-26 已改为「✗ 识别停滞：游戏数据未接入…」
        // （措辞与悬浮助手界面去 VPN/技术路线字样同批），测试仍断言旧「采集停滞」⇒ 恒红。
        // 断言只锁「首行 + 失败符号 + 停滞语义」，不锁整句，避免文案调整再次打红。
        assertTrue(
            "首行应为识别停滞：${result.lines}",
            result.lines.first().startsWith("✗ 识别停滞"),
        )
    }

    @Test
    fun `完整一局全绿`() {
        val result = ProtocolSelfCheck.run(
            phase = ProtocolSessionState.BATTLE,
            epoch = 1,
            starterSeen = true,
            myRoster = (1..6).map { roster("my", it) },
            enemyRoster = (1..6).map { roster("enemy", it) },
            liveHp = (1..6).map { live("my", it, 100) },
            actionLines = listOf("R1 我方水灵 使用 水炮", "R1 敌方水灵 受到 123 伤害（剩 300）"),
            settleRecordLines = 0,
            settledThisEpoch = false,
        )
        assertTrue("无失败项应全绿：${result.lines}", result.ok)
        assertTrue(result.lines.any { it.startsWith("✓ 名单槽位 6/6") })
    }

    @Test
    fun `敌方不足6只不算失败（大师以下不揭示）`() {
        val result = ProtocolSelfCheck.run(
            phase = ProtocolSessionState.STARTER,
            epoch = 1,
            starterSeen = true,
            myRoster = (1..6).map { roster("my", it) },
            enemyRoster = listOf(roster("enemy", 1)),
            liveHp = emptyList(),
            actionLines = emptyList(),
            settleRecordLines = 0,
            settledThisEpoch = false,
        )
        assertTrue(result.ok)
        assertTrue(result.lines.any { it.startsWith("— 敌方名单 1 槽") })
    }

    @Test
    fun `跨侧串槽被检出（side 非法）`() {
        val result = ProtocolSelfCheck.run(
            phase = ProtocolSessionState.BATTLE,
            epoch = 1,
            starterSeen = true,
            myRoster = emptyList(),
            enemyRoster = emptyList(),
            liveHp = listOf(live("", 1, 100)),
            actionLines = emptyList(),
            settleRecordLines = 0,
            settledThisEpoch = false,
        )
        assertFalse(result.ok)
        assertTrue(result.lines.any { it.startsWith("✗ 实时血能 1 条侧别/槽位非法") })
    }

    @Test
    fun `动作行缺侧别被检出`() {
        val result = ProtocolSelfCheck.run(
            phase = ProtocolSessionState.BATTLE,
            epoch = 1,
            starterSeen = true,
            myRoster = emptyList(),
            enemyRoster = emptyList(),
            liveHp = emptyList(),
            actionLines = listOf("水灵 使用 水炮"),
            settleRecordLines = 0,
            settledThisEpoch = false,
        )
        assertFalse(result.ok)
        assertTrue(result.lines.any { it.startsWith("✗ 动作行") })
    }

    @Test
    fun `阶段机滞后被检出（已见0x3bc却IDLE）`() {
        val result = ProtocolSelfCheck.run(
            phase = ProtocolSessionState.IDLE,
            epoch = 3,
            starterSeen = true,
            myRoster = emptyList(),
            enemyRoster = emptyList(),
            liveHp = emptyList(),
            actionLines = emptyList(),
            settleRecordLines = 0,
            settledThisEpoch = false,
        )
        assertFalse(result.ok)
        assertTrue(result.lines.any { it.startsWith("✗ 阶段机") })
    }

    @Test
    fun `结算已发生但未落盘被检出`() {
        val result = ProtocolSelfCheck.run(
            phase = ProtocolSessionState.SETTLE,
            epoch = 2,
            starterSeen = true,
            myRoster = emptyList(),
            enemyRoster = emptyList(),
            liveHp = emptyList(),
            actionLines = emptyList(),
            settleRecordLines = 0,
            settledThisEpoch = true,
        )
        assertFalse(result.ok)
        assertTrue(result.lines.any { it.startsWith("✗ 本局已结算但落盘文件无记录") })
    }
}
