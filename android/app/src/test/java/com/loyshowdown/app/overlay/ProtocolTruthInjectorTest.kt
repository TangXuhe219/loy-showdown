package com.loyshowdown.app.overlay

import com.loyshowdown.app.capture.ProtocolCaptureProbe
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [buildProtocolLivePayload] 单元测试（ADR-429 批 1 · 合成式基座的回合号下发）。
 *
 * 锁定的机械判据：
 * 1. `roundNo > 0` ⇒ 载荷带 `turn` = 收束计数 + 1（引擎 `state.turn` 语义 =
 *    「正在决策的回合」，与旧 step 链 / desync 对账公式同口径；只进不退）；
 * 2. `roundNo <= 0`（未收束回合）⇒ **不带键**（不猜，L1-019）；
 * 3. 既有契约不回退：槽位/名字/HP/出战位原样保留（ADR-183 批 5 回归）。
 *
 * ✅ 符合 L2-004（纯构造可单测）、L1-019（未观测不带键）
 */
class ProtocolTruthInjectorTest {

    private fun state(
        roundNo: Int,
        myActiveSlot: Int = 1,
        enemyActiveSlot: Int = 3,
    ): ProtocolCaptureProbe.State = ProtocolCaptureProbe.State(
        running = true,
        roundNo = roundNo,
        myActiveSlot = myActiveSlot,
        enemyActiveSlot = enemyActiveSlot,
        liveHp = listOf(
            ProtocolCaptureProbe.LiveHpRow(
                slot = 1,
                side = "my",
                name = "水灵",
                hp = 231,
                hpMax = 261,
                energy = 4,
            ),
            ProtocolCaptureProbe.LiveHpRow(
                slot = 3,
                side = "enemy",
                name = "霹雳迪迪",
                hp = 180,
                hpMax = 205,
                energy = 2,
            ),
        ),
    )

    @Test
    fun `round number is carried when closed rounds exist`() {
        // 已收束 3 回合 ⇒ 正在决策第 4 回合 ⇒ turn = 4（引擎语义 = 收束 + 1）。
        val payload = JSONObject(buildProtocolLivePayload(state(roundNo = 3))!!)
        assertEquals("turn = 已收束回合数 + 1（引擎「正在决策回合」语义）", 4, payload.optInt("turn"))
    }

    @Test
    fun `no turn key before first round close`() {
        // 默认 -1（未就绪）与 0（尚未收束）都不带键——不猜。
        assertNull(JSONObject(buildProtocolLivePayload(state(roundNo = -1))!!).opt("turn"))
        assertNull(JSONObject(buildProtocolLivePayload(state(roundNo = 0))!!).opt("turn"))
    }

    @Test
    fun `legacy scalar contract unchanged`() {
        val payload = JSONObject(buildProtocolLivePayload(state(roundNo = 2))!!)
        assertEquals(0, payload.optInt("myIndex"))
        assertEquals(1, payload.optJSONObject("activeSlots")?.optInt("my"))
        assertEquals(3, payload.optJSONObject("activeSlots")?.optInt("enemy"))
        val my0 = payload.optJSONObject("sides")?.optJSONArray("my")?.optJSONObject(0)
        assertEquals(1, my0?.optInt("slot"))
        assertEquals("水灵", my0?.optString("name"))
        assertEquals(231, my0?.optInt("hp"))
        assertEquals(261, my0?.optInt("hpMax"))
        assertTrue("出战位已知 ⇒ 阵亡随行下发", my0?.has("fainted") == true)
    }

    @Test
    fun `fainted withheld when active slot unobserved`() {
        val payload = JSONObject(buildProtocolLivePayload(state(roundNo = 1, enemyActiveSlot = 0))!!)
        val enemy0 = payload.optJSONObject("sides")?.optJSONArray("enemy")?.optJSONObject(0)
        assertFalse("出战位未观测 ⇒ 阵亡不下发（ADR-183 既有守卫）", enemy0?.has("fainted") == true)
    }
}
