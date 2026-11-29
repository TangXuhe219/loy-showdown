package com.loyshowdown.app.capture

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * [ProtocolReplayFactsCollector] JVM 单测（真 org.json + FFI 装配口替身）。
 *
 * 覆盖任务契约口径：
 * - 收束点记行（roundNo 推进 = 已 Finalize 回合号；同值不重复记）；
 * - `dead` 给**累计集合**（不做回合间 diff——diff 在 Rust 单点，L1-016）；
 * - 阵亡证据 = death 动作行 ∪ liveHp==0（双协议源并集）；
 * - 未观测字段留缺不补 0（hp null / 出战位 0 ⇒ 键缺省，L1-019）；
 * - 空 battleId / 无回合 ⇒ 不上传（不造空记录）；
 * - 结算拍补末回合行；epoch 复位清场。
 */
class ProtocolReplayFactsCollectorTest {

    private lateinit var collector: ProtocolReplayFactsCollector
    private lateinit var capturedRounds: MutableList<String>
    private var builderResult: String = """{"schemaVer":"replay_facts/v1"}"""

    private fun hpRow(slot: Int, side: String, hp: Int?) = ProtocolCaptureProbe.LiveHpRow(
        slot = slot,
        side = side,
        name = "",
        hp = hp,
        hpMax = 100,
        energy = null,
    )

    @Before
    fun setUp() {
        collector = ProtocolReplayFactsCollector()
        capturedRounds = mutableListOf()
        collector.factsBuilder = { battleId, platform, _, roundsJson ->
            capturedRounds.add("$battleId|$platform|$roundsJson")
            builderResult
        }
    }

    /** 读替身捕获到的 roundsJson（`battleId|platform|rounds` 三段）。 */
    private fun capturedRoundsJson(): String {
        assertEquals(1, capturedRounds.size)
        return capturedRounds[0].split("|", limit = 3)[2]
    }

    @Test
    fun records_row_only_when_round_no_advances() {
        val hp = listOf(hpRow(1, "my", 500))
        collector.observePoll(epoch = 1L, roundNo = 1, lastTurn = 1, liveHp = hp, actionsRaw = "[]", myActiveSlot = 1, enemyActiveSlot = 0)
        assertEquals(1, collector.rowCount())
        // 同值重复拍不重复记（一回合一行）
        collector.observePoll(epoch = 1L, roundNo = 1, lastTurn = 1, liveHp = hp, actionsRaw = "[]", myActiveSlot = 1, enemyActiveSlot = 0)
        assertEquals(1, collector.rowCount())
        // 回合 2 收束
        collector.observePoll(epoch = 1L, roundNo = 2, lastTurn = 2, liveHp = hp, actionsRaw = "[]", myActiveSlot = 1, enemyActiveSlot = 0)
        assertEquals(2, collector.rowCount())

        val facts = collector.buildFactsJsonOnSettle(battleId = "42", lastTurn = 2, roundNo = 2, liveHp = hp, myActiveSlot = 1, enemyActiveSlot = 0)
        assertEquals(builderResult, facts)
        val turns = JSONArray(capturedRoundsJson()).let { arr -> (0 until arr.length()).map { arr.getJSONObject(it).getInt("turn") } }
        assertEquals(listOf(1, 2), turns)
        assertEquals("42", capturedRounds[0].split("|")[0])
        assertEquals("android", capturedRounds[0].split("|")[1])
    }

    @Test
    fun dead_is_cumulative_set_not_diff() {
        // 回合 1：敌 2 号 HP 归 0（hp==0 证据）
        val hpT1 = listOf(hpRow(1, "my", 500), hpRow(2, "enemy", 0))
        collector.observePoll(epoch = 1L, roundNo = 1, lastTurn = 1, liveHp = hpT1, actionsRaw = "[]", myActiveSlot = 1, enemyActiveSlot = 1)
        // 回合 2：敌 2 号 HP 行消失（帧缺席），我 3 号阵亡（death 动作行证据）
        val hpT2 = listOf(hpRow(1, "my", 500), hpRow(3, "my", 0))
        val deaths = JSONArray().put(
            JSONObject().put("kind", "death").put("target_side", "enemy").put("slot", 3),
        ).put(
            JSONObject().put("kind", "cast").put("target_side", "enemy").put("slot", 3),
        ).toString()
        collector.observePoll(epoch = 1L, roundNo = 2, lastTurn = 2, liveHp = hpT2, actionsRaw = deaths, myActiveSlot = 1, enemyActiveSlot = 2)

        val facts = collector.buildFactsJsonOnSettle("42", lastTurn = 2, roundNo = 2, liveHp = hpT2, myActiveSlot = 1, enemyActiveSlot = 2)
        assertEquals(builderResult, facts)
        val rounds = JSONArray(capturedRoundsJson())
        // 回合 1：dead = [[1,1]]（敌 2 号，契约槽 0 基）
        val deadT1 = rounds.getJSONObject(0).getJSONArray("dead")
        assertEquals(1, deadT1.length())
        assertEquals(1, deadT1.getJSONArray(0).getInt(0)) // side 1 = enemy
        assertEquals(1, deadT1.getJSONArray(0).getInt(1)) // slot 2-1
        // 回合 2：dead = 累计集合（敌 2 号 hp0 + 我 3 号 hp0 + 敌 3 号 death 行——后者
        // 从未有 hp 观测，由动作行兜住），diff 由 Rust 做
        val deadT2 = rounds.getJSONObject(1).getJSONArray("dead")
        assertEquals(3, deadT2.length())
        assertTrue(deadT2.getJSONArray(2).let { it.getInt(0) == 1 && it.getInt(1) == 2 })
    }

    @Test
    fun unobserved_fields_are_absent_not_zero() {
        // hp 未观测（null）⇒ 无 hp 条目；出战位未观测（0）⇒ 无 onField 键
        val hp = listOf(hpRow(1, "my", null))
        collector.observePoll(epoch = 1L, roundNo = 1, lastTurn = 1, liveHp = hp, actionsRaw = "[]", myActiveSlot = 0, enemyActiveSlot = 0)
        val facts = collector.buildFactsJsonOnSettle("42", lastTurn = 1, roundNo = 1, liveHp = hp, myActiveSlot = 0, enemyActiveSlot = 0)
        assertEquals(builderResult, facts)
        val row = JSONArray(capturedRoundsJson()).getJSONObject(0)
        assertTrue(!row.has("myOnField"))
        assertTrue(!row.has("enemyOnField"))
        assertEquals(0, row.getJSONArray("hp").length())
    }

    @Test
    fun empty_battle_id_and_empty_rounds_skip_upload() {
        // 空 battleId ⇒ null（FFI 也会拒，但收集器先拦）
        val facts1 = collector.buildFactsJsonOnSettle("", lastTurn = 1, roundNo = 1, liveHp = emptyList(), myActiveSlot = 0, enemyActiveSlot = 0)
        assertNull(facts1)
        // 无任何收束回合（roundNo/lastTurn 恒 0）⇒ rows 空 ⇒ null，不造空记录
        collector.observePoll(epoch = 1L, roundNo = 0, lastTurn = 0, liveHp = emptyList(), actionsRaw = "[]", myActiveSlot = 0, enemyActiveSlot = 0)
        val facts2 = collector.buildFactsJsonOnSettle("42", lastTurn = 0, roundNo = 0, liveHp = emptyList(), myActiveSlot = 0, enemyActiveSlot = 0)
        assertNull(facts2)
        assertTrue(capturedRounds.isEmpty())
    }

    @Test
    fun settle_backfills_final_unclosed_turn() {
        val hp = listOf(hpRow(1, "my", 300))
        // 只收束到回合 3，末回合 4 未收束即结算
        repeat(3) { index ->
            collector.observePoll(epoch = 1L, roundNo = index + 1, lastTurn = index + 1, liveHp = hp, actionsRaw = "[]", myActiveSlot = 1, enemyActiveSlot = 1)
        }
        val facts = collector.buildFactsJsonOnSettle("42", lastTurn = 4, roundNo = 3, liveHp = hp, myActiveSlot = 1, enemyActiveSlot = 1)
        assertEquals(builderResult, facts)
        val rounds = JSONArray(capturedRoundsJson())
        assertEquals(4, rounds.length())
        assertEquals(4, rounds.getJSONObject(3).getInt("turn"))
    }

    @Test
    fun epoch_reset_clears_rows() {
        val hp = listOf(hpRow(1, "my", 300))
        collector.observePoll(epoch = 1L, roundNo = 1, lastTurn = 1, liveHp = hp, actionsRaw = "[]", myActiveSlot = 1, enemyActiveSlot = 1)
        assertEquals(1, collector.rowCount())
        // 新局边界：行清空；旧局回合号不得压住新局（roundNo 重新从小值推进）
        collector.resetForEpoch(epoch = 2L)
        assertEquals(0, collector.rowCount())
        collector.observePoll(epoch = 2L, roundNo = 1, lastTurn = 1, liveHp = hp, actionsRaw = "[]", myActiveSlot = 1, enemyActiveSlot = 1)
        assertEquals(1, collector.rowCount())
    }

    @Test
    fun slots_are_converted_one_based_to_zero_based() {
        val hp = listOf(hpRow(1, "my", 500), hpRow(6, "enemy", 120))
        collector.observePoll(epoch = 1L, roundNo = 1, lastTurn = 1, liveHp = hp, actionsRaw = "[]", myActiveSlot = 6, enemyActiveSlot = 1)
        val facts = collector.buildFactsJsonOnSettle("42", lastTurn = 1, roundNo = 1, liveHp = hp, myActiveSlot = 6, enemyActiveSlot = 1)
        assertEquals(builderResult, facts)
        val row = JSONArray(capturedRoundsJson()).getJSONObject(0)
        assertEquals(5, row.getInt("myOnField")) // 协议槽 6 → 契约槽 5
        assertEquals(0, row.getInt("enemyOnField"))
        val hp0 = row.getJSONArray("hp").getJSONArray(0)
        assertEquals(0, hp0.getInt(0)) // my → 0
        assertEquals(0, hp0.getInt(1)) // 协议槽 1 → 契约槽 0
        assertEquals(500, hp0.getInt(2))
        val hp5 = row.getJSONArray("hp").getJSONArray(1)
        assertEquals(1, hp5.getInt(0)) // enemy → 1
        assertEquals(5, hp5.getInt(1)) // 协议槽 6 → 契约槽 5
        assertEquals(120, hp5.getInt(2))
    }
}
