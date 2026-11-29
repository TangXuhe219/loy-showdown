package com.loyshowdown.core.data.repository

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 对局记录统一视图单测（ADR-293）。
 *
 * 覆盖：battleId 解析（不猜）、模式映射、本机/云端 6 槽投影（随机位真实形态）、
 * 合并（只按 battleId 精确去重 + 本机补展示字段）、筛选（模式/结果/搜索）。
 */
class BattleHistoryMergeTest {

    private fun localRecord(
        id: String,
        battleId: String? = null,
        result: String = "win",
        matchType: String = "assistant_sim",
        endedAt: String = "2026-11-05T13:20:00Z",
        myName: String = "夜煞",
        enemyName: String = "德恒",
        mySnapshot: String? = null,
        myPetNames: List<String> = emptyList(),
    ) = BattleHistoryRepository.BattleRecord(
        id = id,
        myTeamName = myName,
        enemyTeamName = enemyName,
        result = result,
        matchType = matchType,
        totalTurns = 14,
        endedAt = endedAt,
        battleId = battleId,
        myTeamSnapshotJson = mySnapshot,
        myPetNames = myPetNames,
    )

    private fun cloudRecord(
        recordId: Long = 1,
        battleId: String = "2598404597890420310",
        serverReceivedAt: String = "2026-11-05T13:21:00+00:00",
        myNickname: String? = "棒棒糖味猫猫",
        pets: List<CloudBattlePet> = listOf(
            cloudPet(side = "my", slot = 2, confId = 3557, isRandom = true, unitType = 5, petName = "棋绮后", formName = "黑子"),
            cloudPet(side = "enemy", slot = 0, confId = 3241, isRandom = false, petName = "怖哭菇", formName = null),
        ),
    ) = CloudBattleRecord(
        recordId = recordId,
        battleId = battleId,
        outcome = "win",
        resultCode = 66,
        rounds = 14,
        seconds = 240,
        platform = "windows",
        serverReceivedAt = serverReceivedAt,
        clientTimestamp = serverReceivedAt,
        attributionStatus = "participate",
        excluded = false,
        myPlayerId = 604988215,
        myNickname = myNickname,
        opponentRoleId = 671505895,
        opponentName = "德恒",
        // ADR-343：段位块为可空字段（本用例不校验段位；陈旧夹具补齐构造参数以恢复编译）。
        ranks = null,
        pets = pets,
    )

    private fun cloudPet(
        side: String,
        slot: Int?,
        confId: Long,
        isRandom: Boolean,
        unitType: Int? = null,
        petName: String? = null,
        formName: String? = null,
    ) = CloudBattlePet(
        side = side,
        slot = slot,
        confId = confId,
        formConfId = if (isRandom) 20_000_000L else confId,
        isRandom = isRandom,
        unitType = unitType,
        petName = petName,
        formName = formName,
        primaryType = "fighting",
        secondaryType = null,
        battled = true,
        level = 100,
        hp = 120,
        hpMax = 300,
    )

    @Test
    fun `local id prefix maps to battleId, others do not guess`() {
        assertEquals("2598404597890420310", BattleHistoryMerge.parseBattleIdFromLocalId("gb_2598404597890420310"))
        assertEquals("123", BattleHistoryMerge.parseBattleIdFromLocalId("floating_123"))
        assertNull(BattleHistoryMerge.parseBattleIdFromLocalId("uuid-abc"))
        assertNull(BattleHistoryMerge.parseBattleIdFromLocalId("gb_"))
        assertNull(BattleHistoryMerge.parseBattleIdFromLocalId("gb_0"))
        assertNull(BattleHistoryMerge.parseBattleIdFromLocalId("gb_12a"))
        assertNull(BattleHistoryMerge.parseBattleIdFromLocalId("online_123"))
        assertNull(BattleHistoryMerge.normalizeBattleId("0"))
        assertNull(BattleHistoryMerge.normalizeBattleId("abc"))
        assertEquals("456", BattleHistoryMerge.normalizeBattleId(" 456 "))
    }

    @Test
    fun `match type maps to unified modes`() {
        assertEquals(BattleHistoryMode.PVP_ASSISTANT, BattleHistoryMode.of("floating_assistant"))
        assertEquals(BattleHistoryMode.PVP_ASSISTANT, BattleHistoryMode.of("assistant_sim"))
        assertEquals(BattleHistoryMode.ONLINE, BattleHistoryMode.of("pvp_room"))
        assertEquals(BattleHistoryMode.ONLINE, BattleHistoryMode.of("draft_pvp"))
        assertEquals(BattleHistoryMode.LOCAL_AI, BattleHistoryMode.of("pvp_ai"))
        assertEquals(BattleHistoryMode.DRAFT, BattleHistoryMode.of("draft_pve"))
        assertEquals(BattleHistoryMode.MANUAL, BattleHistoryMode.of("manual_record"))
        assertEquals(BattleHistoryMode.OTHER, BattleHistoryMode.of(null))
    }

    @Test
    fun `local snapshot projects slot_index and random slots with real name`() {
        val json = """
            {"pets":[
              {"name":"岚鸟","form_name":"极夜的样子","slot_index":0},
              {"name":"迪莫","slot_index":1}
            ],"random_slots":[
              {"slot_index":3,"name":"棋绮后","form_name":"黑子","is_random":true}
            ]}
        """.trimIndent()
        val slots = BattleHistoryMerge.slotsFromLocalSnapshot(json)
        assertEquals(6, slots.size)
        assertEquals("岚鸟", slots[0]?.name)
        assertEquals("极夜的样子", slots[0]?.formName)
        assertEquals("迪莫", slots[1]?.name)
        assertNull(slots[2])
        assertEquals("棋绮后", slots[3]?.name)
        assertEquals("黑子", slots[3]?.formName)
        assertTrue(slots[3]?.isRandom == true)
    }

    @Test
    fun `local snapshot falls back to names when empty`() {
        val slots = BattleHistoryMerge.slotsFromLocalSnapshot(null, emptyList())
        assertTrue(slots.all { it == null })
    }

    @Test
    fun `cloud pets project by side and slot preserving random flag`() {
        val record = cloudRecord()
        val my = BattleHistoryMerge.slotsFromCloudPets(record.pets, "my")
        val enemy = BattleHistoryMerge.slotsFromCloudPets(record.pets, "enemy")
        assertEquals("棋绮后", my[2]?.name)
        assertTrue(my[2]?.isRandom == true)
        assertEquals(5, my[2]?.unitType)
        assertEquals(3557L, my[2]?.confId)
        assertNull(my[0])
        assertEquals("怖哭菇", enemy[0]?.name)
        assertEquals(false, enemy[0]?.isRandom)
    }

    @Test
    fun `cloud record maps myNickname to playerName and keeps null honest`() {
        // ADR-333 P1：我方昵称来自服务端身份表；未采集 ⇒ null（UI 显式空态，不猜）。
        assertEquals("棒棒糖味猫猫", BattleHistoryMerge.cloudRecordToItem(cloudRecord()).playerName)
        assertNull(BattleHistoryMerge.cloudRecordToItem(cloudRecord(myNickname = null)).playerName)
        assertNull(BattleHistoryMerge.cloudRecordToItem(cloudRecord(myNickname = "   ")).playerName)
    }

    @Test
    fun `merge dedupes by battleId and fills display fields from local`() {
        val cloud = listOf(BattleHistoryMerge.cloudRecordToItem(cloudRecord()))
        val sameLocal = BattleHistoryMerge.localRecordToItem(
            localRecord(id = "gb_2598404597890420310", battleId = "2598404597890420310"),
        )
        val localOnly = BattleHistoryMerge.localRecordToItem(
            localRecord(
                id = "local-uuid",
                battleId = null,
                result = "loss",
                matchType = "pvp_ai",
                endedAt = "2026-11-04T10:00:00Z",
                myName = "我方队伍",
                enemyName = "电脑",
            ),
        )
        val merged = BattleHistoryMerge.merge(cloud, listOf(sameLocal, localOnly))
        assertEquals(2, merged.size)
        val same = merged.first { it.battleId == "2598404597890420310" }
        assertEquals("cloud", same.source)
        assertEquals("gb_2598404597890420310", same.localId)
        assertEquals("德恒", same.opponentName)
        assertTrue(same.mySlots.any { it?.isRandom == true })
        assertTrue(merged.any { it.localId == "local-uuid" })
    }

    @Test
    fun `merge never pairs records without battleId`() {
        val cloud = listOf(BattleHistoryMerge.cloudRecordToItem(cloudRecord()))
        val sameTimeLocal = BattleHistoryMerge.localRecordToItem(
            localRecord(
                id = "local-uuid",
                battleId = null,
                endedAt = "2026-11-05T13:21:00Z",
            ),
        )
        val merged = BattleHistoryMerge.merge(cloud, listOf(sameTimeLocal))
        assertEquals(2, merged.size)
    }

    @Test
    fun `filter combines mode result and query`() {
        val pvp = BattleHistoryMerge.cloudRecordToItem(cloudRecord())
        val ai = BattleHistoryMerge.localRecordToItem(
            localRecord(
                id = "local-1",
                result = "loss",
                matchType = "pvp_ai",
                enemyName = "电脑",
            ),
        )
        val items = listOf(pvp, ai)
        assertEquals(1, BattleHistoryMerge.filter(items, "", "any", BattleHistoryMode.PVP_ASSISTANT).size)
        assertEquals(1, BattleHistoryMerge.filter(items, "", "any", BattleHistoryMode.LOCAL_AI).size)
        assertEquals(1, BattleHistoryMerge.filter(items, "", "loss", null).size)
        assertEquals(1, BattleHistoryMerge.filter(items, "德恒", "any", null).size)
        assertEquals(1, BattleHistoryMerge.filter(items, "电脑", "any", null).size)
        assertEquals(0, BattleHistoryMerge.filter(items, "不存在", "any", null).size)
    }

    // ── ADR-296：云端全模式记录 ──

    private fun clientRow(
        uid: String,
        mode: String = "pvp_ai",
        endedAt: String = "2026-11-06T10:00:00Z",
    ) = ClientBattleRecordRow(
        recordUid = uid,
        mode = mode,
        result = "loss",
        rounds = 9,
        endedAt = endedAt,
        myName = "我方队伍",
        opponentName = "电脑",
        mySlots = listOf(
            ClientBattleSlot("迪莫", null, 0, false, null),
            ClientBattleSlot("棋绮后", "黑子", 2, true, 3557L),
        ),
        enemySlots = listOf(ClientBattleSlot("怖哭菇", null, 0, false, null)),
        platform = "android",
        serverReceivedAt = endedAt,
    )

    @Test
    fun `cloud client record projects slots and mode`() {
        val item = BattleHistoryMerge.cloudClientRecordToItem(clientRow("remote-1", mode = "pvp_human"))
        assertEquals("client", item.source)
        assertEquals("remote-1", item.recordUid)
        assertEquals(BattleHistoryMode.ONLINE, item.mode)
        assertEquals("棋绮后", item.mySlots[2]?.name)
        assertEquals(true, item.mySlots[2]?.isRandom)
        assertEquals(3557L, item.mySlots[2]?.confId)
        assertEquals("怖哭菇", item.oppSlots[0]?.name)
    }

    @Test
    fun `merge keeps local over synced copy and keeps remote records`() {
        val local = BattleHistoryMerge.localRecordToItem(
            localRecord(id = "local-1", matchType = "pvp_ai", enemyName = "电脑"),
        )
        val syncedCopy = BattleHistoryMerge.cloudClientRecordToItem(clientRow("local-1"))
        val remote = BattleHistoryMerge.cloudClientRecordToItem(clientRow("remote-1", mode = "pvp_human"))
        val merged = BattleHistoryMerge.merge(emptyList(), listOf(local), listOf(syncedCopy, remote))
        assertEquals("同 uid 的云端副本不与本机重复", 2, merged.size)
        assertEquals("local", merged.first { it.localId == "local-1" }.source)
        assertEquals("client", merged.first { it.recordUid == "remote-1" }.source)
    }
}
