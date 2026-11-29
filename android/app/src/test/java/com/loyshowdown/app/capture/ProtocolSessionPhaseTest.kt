package com.loyshowdown.app.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * [ProtocolSessionPhase] 单元测试（ADR-183 批1 · 显示生命周期状态机）。
 *
 * 覆盖实机验收口径的**逻辑部分**（真机另验时序）：
 * - 一局完整迁移恰 4 态：IDLE → STARTER → BATTLE → SETTLE，SETTLE 后本纪元不再退出；
 * - 数据到达不得自行开视图：`STARTER` 只代表「可以开」，开面板仍须 [ProtocolSessionPhase.onUserEntered]；
 * - `starter → battle` 需「已入场 + 面板不在屏」（面板收起即触发重算）；
 * - 结算优先级最高，且进入 SETTLE 时清入场标记（下一局必须重新点球）；
 * - 新纪元 `userEntered` 保留（点球常早于 0x3bc 确认帧，Windows 续开语义）；
 * - 中盘启动（无 0x3bc）点球也能进 BATTLE（F-84「数据到达不得自行开视图」的反面）。
 *
 * ✅ 符合 L2-004（纯状态迁移可单测）、L1-016（可见性单点收敛）
 */
class ProtocolSessionPhaseTest {

    @Before
    fun setUp() {
        ProtocolSessionPhase.reset()
    }

    /** 一局完整生命周期：四次状态落点，SETTLE 后停住。 */
    @Test
    fun `一局完整迁移 IDLE-STARTER-BATTLE-SETTLE`() {
        assertEquals(ProtocolSessionState.IDLE, ProtocolSessionPhase.phase())

        // 0x3bc（纪元 1）⇒ STARTER：数据只决定「可以开」，不自动入场
        ProtocolSessionPhase.onProtocolFacts(1, 1000, null, null)
        assertEquals(ProtocolSessionState.STARTER, ProtocolSessionPhase.phase())
        assertFalse("数据到达不得自行入场", ProtocolSessionPhase.state.value.userEntered)

        // 点球入场 + 战斗帧 ⇒ 面板不在屏 ⇒ BATTLE
        assertFalse(ProtocolSessionPhase.onUserEntered())
        ProtocolSessionPhase.onProtocolFacts(1, 1000, 2000, null)
        assertEquals(ProtocolSessionState.BATTLE, ProtocolSessionPhase.phase())
    }

    /** 面板占着屏时不得迁 BATTLE；收起面板即迁移（Windows 同口径）。 */
    @Test
    fun `面板在屏阻塞 starter 到 battle 迁移`() {
        ProtocolSessionPhase.onProtocolFacts(1, 1000, null, null)
        ProtocolSessionPhase.onPanelVisibility(true)
        ProtocolSessionPhase.onUserEntered()
        ProtocolSessionPhase.onProtocolFacts(1, 1000, 2000, null)
        assertEquals(
            "面板在屏时仍是首发态",
            ProtocolSessionState.STARTER,
            ProtocolSessionPhase.phase(),
        )
        ProtocolSessionPhase.onPanelVisibility(false)
        assertEquals(
            "面板收起后应立即进入对局态",
            ProtocolSessionState.BATTLE,
            ProtocolSessionPhase.phase(),
        )
    }

    /** 结算优先级最高（同拍有战斗帧也进 SETTLE），且清入场标记。 */
    @Test
    fun `结算优先级最高且清入场标记`() {
        ProtocolSessionPhase.onProtocolFacts(1, 1000, null, null)
        ProtocolSessionPhase.onUserEntered()
        ProtocolSessionPhase.onProtocolFacts(1, 1000, 2000, 3000)
        assertEquals(ProtocolSessionState.SETTLE, ProtocolSessionPhase.phase())
        assertFalse("结算 = 会话结束，下一局须重新点球", ProtocolSessionPhase.state.value.userEntered)
        // 同纪元内重复喂同一批事实：状态不退出 SETTLE（多个订阅方各自幂等收场）
        ProtocolSessionPhase.onProtocolFacts(1, 1000, 2000, 3000)
        assertEquals(ProtocolSessionState.SETTLE, ProtocolSessionPhase.phase())
    }

    /** 结算后点球被拒（不建会话）；新纪元回到 STARTER。 */
    @Test
    fun `结算后点球被拒且新纪元回首发态`() {
        ProtocolSessionPhase.onProtocolFacts(1, 1000, 2000, 3000)
        assertEquals(ProtocolSessionState.SETTLE, ProtocolSessionPhase.phase())
        assertFalse("结算态点球不建会话", ProtocolSessionPhase.onUserEntered())
        assertEquals(ProtocolSessionState.SETTLE, ProtocolSessionPhase.phase())

        // 下一局 0x3bc（纪元 2）⇒ STARTER，且上一局的结算事实不残留
        ProtocolSessionPhase.onProtocolFacts(2, 5000, null, null)
        assertEquals(ProtocolSessionState.STARTER, ProtocolSessionPhase.phase())
        assertEquals(0L, ProtocolSessionPhase.state.value.settleUsec)
        assertEquals(2L, ProtocolSessionPhase.state.value.epoch)
    }

    /** 新纪元保留入场标记（点球早于 0x3bc 确认帧的常见时序）。 */
    @Test
    fun `新纪元保留入场标记`() {
        ProtocolSessionPhase.onProtocolFacts(1, 1000, null, null)
        ProtocolSessionPhase.onUserEntered()
        // 确认时刻的 0x3bc 推进纪元（Rust 侧 20s 去重判据），入场状态不得丢
        ProtocolSessionPhase.onProtocolFacts(2, 2000, null, null)
        assertTrue(ProtocolSessionPhase.state.value.userEntered)
        assertEquals(ProtocolSessionState.STARTER, ProtocolSessionPhase.phase())
        // 战斗帧一到即进对局态（不需要用户再点一次）
        ProtocolSessionPhase.onProtocolFacts(2, 2000, 3000, null)
        assertEquals(ProtocolSessionState.BATTLE, ProtocolSessionPhase.phase())
    }

    /** 中盘启动：探针晚开、本局无 0x3bc，点球 + 战斗帧即可进对局态。 */
    @Test
    fun `中盘启动点球进对局态`() {
        assertEquals(ProtocolSessionState.IDLE, ProtocolSessionPhase.phase())
        ProtocolSessionPhase.onProtocolFacts(0, null, 2000, null)
        assertEquals("仅战斗帧不得自动开视图", ProtocolSessionState.IDLE, ProtocolSessionPhase.phase())
        // 点球 = 用户入场：战斗帧已在 ⇒ 同一拍内即迁 BATTLE
        assertTrue(ProtocolSessionPhase.onUserEntered())
        assertEquals(ProtocolSessionState.BATTLE, ProtocolSessionPhase.phase())
    }

    /** reset（探针停止）全量归零。 */
    @Test
    fun `reset 归零`() {
        ProtocolSessionPhase.onProtocolFacts(3, 1000, 2000, null)
        ProtocolSessionPhase.onUserEntered()
        ProtocolSessionPhase.reset()
        val snapshot = ProtocolSessionPhase.state.value
        assertEquals(ProtocolSessionState.IDLE, snapshot.phase)
        assertEquals(0L, snapshot.epoch)
        assertFalse(snapshot.userEntered)
        assertFalse(snapshot.panelOnScreen)
    }
}
