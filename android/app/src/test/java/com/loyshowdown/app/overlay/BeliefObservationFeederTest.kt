package com.loyshowdown.app.overlay

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * [BeliefObservationFeeder.firstActorDirection] 单元测试（ADR-429 批 2b · 速度先手判定）。
 *
 * 锁定的机械判据（纯函数，FFI 不进测试）：
 * 1. 先手 = `t_wall_usec` 最小的动作行（cast/switch），与桶内显示序无关；
 * 2. **双侧都有动作才算证据**——单侧行动（如对方被 tick 死）不构成速度事实（不猜）；
 * 3. 非动作行（damage/death/select）不参与；方向不可判（unknown）不参与。
 *
 * ✅ 符合 L2-004（纯判定可单测）、L1-019（证据不足返回 null）
 */
class BeliefObservationFeederTest {

    private fun row(kind: String, dir: String, ts: Long): String =
        """{"kind":"$kind","direction":"$dir","t_wall_usec":$ts}"""

    private fun rows(vararg json: String): JSONArray =
        JSONArray("[" + json.joinToString(",") + "]")

    @Test
    fun `earliest action decides ordering regardless of display order`() {
        // 显示序在前的是我方，但时间戳更早的是敌方 ⇒ enemy 先手。
        val rows = rows(
            row("cast", "c2s", 200),
            row("cast", "s2c", 100),
        )
        assertEquals("s2c", BeliefObservationFeeder.firstActorDirection(rows))
    }

    @Test
    fun `switch counts as an action`() {
        val rows = rows(
            row("switch", "s2c", 50),
            row("cast", "c2s", 80),
        )
        assertEquals("s2c", BeliefObservationFeeder.firstActorDirection(rows))
    }

    @Test
    fun `one sided round is not speed evidence`() {
        val rows = rows(
            row("cast", "c2s", 100),
            row("cast", "c2s", 150),
            // damage/death 行不构成「该侧行动过」的证据。
            row("damage", "s2c", 120),
            row("death", "s2c", 130),
        )
        assertNull("单侧动作 ⇒ null（可能是对方先被 tick 死）", BeliefObservationFeeder.firstActorDirection(rows))
    }

    @Test
    fun `non action rows and unknown direction ignored`() {
        val rows = rows(
            row("select", "c2s", 10),
            """{"kind":"cast","direction":"unknown","t_wall_usec":20}""",
            row("cast", "c2s", 300),
            row("cast", "s2c", 400),
        )
        assertEquals("c2s", BeliefObservationFeeder.firstActorDirection(rows))
    }
}
