package com.loyshowdown.core.data.repository

import com.loyshowdown.core.common.RandomSlotRecord
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 全模式记录同步载荷单测（ADR-296）。
 *
 * 覆盖：PVP 实战/未知模式跳过、摘要字段、快照 6 槽（slot_index/is_random/form_name）、
 * OCR 随机槽兜底、`recordUid` = 本机记录 id。
 */
class ClientBattleRecordPayloadTest {

    private fun record(
        id: String = "local-1",
        matchType: String = "pvp_ai",
        mySnapshot: String? = null,
        myRandomSlots: List<RandomSlotRecord> = emptyList(),
    ) = BattleHistoryRepository.BattleRecord(
        id = id,
        myTeamName = "我方队伍",
        enemyTeamName = "电脑（专家）",
        result = "loss",
        matchType = matchType,
        totalTurns = 9,
        endedAt = "2026-11-06T10:00:00Z",
        myTeamSnapshotJson = mySnapshot,
        myRandomSlots = myRandomSlots,
    )

    @Test
    fun `skips pvp assistant and unknown modes`() {
        assertNull(ClientBattleRecordPayload.build(record(matchType = "assistant_sim")))
        assertNull(ClientBattleRecordPayload.build(record(matchType = "floating_assistant")))
        assertNull(ClientBattleRecordPayload.build(record(matchType = "unknown_mode")))
    }

    @Test
    fun `builds summary with slots and random flag`() {
        val snapshot = """
            {"pets":[
              {"name":"迪莫","slot_index":0},
              {"name":"岚鸟","form_name":"极夜的样子","slot_index":1}
            ],"random_slots":[
              {"slot_index":3,"name":"棋绮后","form_name":"黑子","is_random":true}
            ]}
        """.trimIndent()
        val payload = ClientBattleRecordPayload.build(
            record(id = "local-9", mySnapshot = snapshot),
        )
        requireNotNull(payload)
        assertEquals("local-9", payload.get("recordUid").asString)
        assertEquals("pvp_ai", payload.get("mode").asString)
        assertEquals("loss", payload.get("result").asString)
        assertEquals(9, payload.get("rounds").asInt)
        val slots = payload.getAsJsonArray("mySlots")
        assertEquals(3, slots.size())
        assertEquals("迪莫", slots[0].asJsonObject.get("name").asString)
        assertEquals(0, slots[0].asJsonObject.get("slot_index").asInt)
        assertEquals("极夜的样子", slots[1].asJsonObject.get("form_name").asString)
        val random = slots[2].asJsonObject
        assertEquals("棋绮后", random.get("name").asString)
        assertEquals(3, random.get("slot_index").asInt)
        assertTrue(random.get("is_random").asBoolean)
        assertEquals("无快照 → 空数组（不猜）", 0, payload.getAsJsonArray("enemySlots").size())
    }

    @Test
    fun `falls back to OCR random slots when snapshot missing`() {
        val payload = ClientBattleRecordPayload.build(
            record(
                myRandomSlots = listOf(
                    RandomSlotRecord(slotIndex = 2, petName = "海豹船长"),
                    RandomSlotRecord(slotIndex = 5, petName = ""),
                ),
            ),
        )
        requireNotNull(payload)
        val slots = payload.getAsJsonArray("mySlots")
        assertEquals("空名字槽不传", 1, slots.size())
        assertEquals("海豹船长", slots[0].asJsonObject.get("name").asString)
        assertEquals(2, slots[0].asJsonObject.get("slot_index").asInt)
        assertTrue(slots[0].asJsonObject.get("is_random").asBoolean)
    }
}
