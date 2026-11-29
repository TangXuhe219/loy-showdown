package com.loyshowdown.app.overlay

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * [BattleViewModeMachine] 单元测试（ADR-414 AD-3 二轮修订 · 显示层模式判定稳定化）。
 *
 * 锁定的四条机械判据（与 Web/Windows 批 3 同一契约）：
 * 1. **正证粘滞**：`0x3bc` / `0x130b` / Rust 判定 participate 任一命中 ⇒ participate，
 *    本局内不再降级；
 * 2. **迟到单向升格**：先按「回合推进 ≥2 且零正证」落 spectate，正证迟到 ⇒ 升 participate；
 * 3. **turn ≥ 2 阈值**：回合数不足 2 时零正证保持 unknown（不提前声明观战）；
 * 4. **换局复位**：epoch 变化后上一局的 participate 粘滞作废，按新局证据重判；
 * 5. **换采集会话复位**（R-03）：VpnService 重启 epoch 从 1 重计，粘滞不得跨会话；
 * 6. **judge=participate 即正证**（R-03 low：原无覆盖）；
 * 7. **`reset()` 生效**（采集停止挂点；复位后同 epoch 重放不带入粘滞）。
 *
 * ✅ 符合 L2-004（纯判定可单测）、L1-019（未落定如实 unknown）
 */
class BattleViewModeMachineTest {

    @Test
    fun `positive evidence sticks for the rest of the battle`() {
        val machine = BattleViewModeMachine()
        // 首发帧命中 ⇒ participate（第 1 回合就落定，不等回合阈值）。
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(epoch = 1L, starterSeen = true, roundNo = 0)),
        )
        // 后续拍证据位消失（证据只增不减的实现细节不应影响判定；即使为 false 也不降级）。
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(epoch = 1L, starterSeen = false, roundNo = 5)),
        )
        // 回合数远超观战阈值也不回落（粘滞优先于 spectate 判据）。
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(epoch = 1L, roundNo = 12, judgeMode = VIEW_MODE_UNKNOWN)),
        )
    }

    @Test
    fun `late evidence upgrades spectate to participate and never downgrades`() {
        val machine = BattleViewModeMachine()
        // 两回合零正证 ⇒ spectate。
        assertEquals(
            VIEW_MODE_SPECTATE,
            machine.update(input(epoch = 1L, roundNo = 2)),
        )
        // 第 3 回合才捕到 0x130b ⇒ 单向升格 participate。
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(epoch = 1L, lockInSeen = true, roundNo = 3)),
        )
        // 再之后的拍（证据位回落）保持 participate——反向降级永不允许（防抖动）。
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(epoch = 1L, roundNo = 4)),
        )
    }

    @Test
    fun `round threshold two gates the spectate verdict`() {
        val machine = BattleViewModeMachine()
        // 回合 0 / 1 且零正证：判定未落定，展示层不声明任何模式（AD-3 第 3 条）。
        assertEquals(VIEW_MODE_UNKNOWN, machine.update(input(epoch = 1L, roundNo = 0)))
        assertEquals(VIEW_MODE_UNKNOWN, machine.update(input(epoch = 1L, roundNo = 1)))
        // 回合推进到 2 ⇒ 落定 spectate。
        assertEquals(VIEW_MODE_SPECTATE, machine.update(input(epoch = 1L, roundNo = 2)))
    }

    @Test
    fun `epoch change resets the sticky participation`() {
        val machine = BattleViewModeMachine()
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(epoch = 1L, starterSeen = true, roundNo = 0)),
        )
        // 换局（epoch 推进）：上一局的粘滞不得延续；新局当前零正证但回合已过 2 ⇒ spectate。
        assertEquals(
            VIEW_MODE_SPECTATE,
            machine.update(input(epoch = 2L, starterSeen = false, roundNo = 3)),
        )
        // 新局正证到达 ⇒ participate。
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(epoch = 2L, lockInSeen = true, roundNo = 3)),
        )
    }

    /**
     * R-03 判据 2（真 bug）：**换采集会话后 epoch 从 1 重计**——上一会话的 participate 粘滞
     * 不得带入新会话的观战局（旧实现只比 epoch ⇒ 撞号即误判参战）。
     */
    @Test
    fun `new capture session resets sticky participation even when epoch replays from 1`() {
        val machine = BattleViewModeMachine()
        // 会话 A（采集起点 1000ms）：epoch=1 首局参战 ⇒ participate 粘滞。
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(session = 1000L, epoch = 1L, starterSeen = true, roundNo = 0)),
        )
        // 采集重启（会话 B，起点 2000ms）：epoch 又从 1 开始，本局是观战（零正证，已过 3 回合）。
        assertEquals(
            VIEW_MODE_SPECTATE,
            machine.update(input(session = 2000L, epoch = 1L, roundNo = 3)),
        )
        // 会话 B 的正证到达 ⇒ participate（新会话记忆正常推进）。
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(session = 2000L, epoch = 1L, lockInSeen = true, roundNo = 3)),
        )
    }

    /** R-03 low：Rust 身份判定给 `participate` 本身即正证（无 0x3bc/0x130b 也能落定参战）。 */
    @Test
    fun `judge participate counts as positive evidence`() {
        val machine = BattleViewModeMachine()
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(epoch = 1L, roundNo = 0, judgeMode = VIEW_MODE_PARTICIPATE)),
        )
        // 反证：judge 只给 spectate/unknown 时不产生参与正证（回合不足仍 unknown）。
        val other = BattleViewModeMachine()
        assertEquals(
            VIEW_MODE_UNKNOWN,
            other.update(input(epoch = 1L, roundNo = 1, judgeMode = VIEW_MODE_SPECTATE)),
        )
    }

    /** `reset()` 是采集停止挂点的实际调用目标：复位后同 epoch 重放不带入旧粘滞。 */
    @Test
    fun `reset clears memory so a replayed epoch cannot inherit participation`() {
        val machine = BattleViewModeMachine()
        assertEquals(
            VIEW_MODE_PARTICIPATE,
            machine.update(input(session = 1000L, epoch = 1L, starterSeen = true)),
        )
        machine.reset()
        assertEquals(VIEW_MODE_UNKNOWN, machine.mode)
        assertEquals(
            VIEW_MODE_SPECTATE,
            machine.update(input(session = 1000L, epoch = 1L, roundNo = 4)),
        )
    }

    private fun input(
        session: Long = 1000L,
        epoch: Long,
        starterSeen: Boolean = false,
        lockInSeen: Boolean = false,
        roundNo: Int = 0,
        judgeMode: String = "",
    ) = BattleViewModeMachine.Input(
        session = session,
        epoch = epoch,
        starterSeen = starterSeen,
        lockInSeen = lockInSeen,
        roundNo = roundNo,
        judgeMode = judgeMode,
    )
}
