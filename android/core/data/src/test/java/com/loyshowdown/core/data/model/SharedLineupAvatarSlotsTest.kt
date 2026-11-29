package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 广场卡面小头像槽位映射单元测试（2026-11-01 随机槽补齐）。
 *
 * 用户口径：随机精灵位必须在**小头像层级**出现（小爪子 + 属性图标），
 * 不得在小头像行被整段丢弃（卡面「6 人只看得到固定位那几只」）。
 * 跨端对齐：镜像 Web `lineupAvatarSlots`（lib/lineupSnapshotNames.ts）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class SharedLineupAvatarSlotsTest {

    private fun member(
        name: String,
        slotIndex: Int?,
        memberIndex: Int = 0,
        formName: String = "",
    ): SharedLineupMember = SharedLineupMember(
        petFormUid = "uid-$memberIndex",
        petName = name,
        slotIndex = slotIndex,
        formName = formName,
        natureName = "",
        ivBoostedStats = emptyList(),
        bloodlineType = null,
        bloodlineElement = null,
        skillUids = emptyList(),
        skillNames = emptyList(),
        skillTypes = emptyList(),
        ballType = null,
        spriteUrl = null,
        types = emptyList(),
    )

    private fun lineup(
        members: List<SharedLineupMember>,
        randomSlots: List<SharedRandomSlot> = emptyList(),
        petNames: List<String> = members.map { it.petName },
    ): SharedLineup = SharedLineup(
        id = "l1",
        authorAccountId = "a1",
        authorName = "作者",
        authorAvatarUrl = null,
        sourceTeamLocalId = null,
        title = "随机阵容测试",
        description = null,
        resonanceMagicName = "",
        members = members,
        randomSlots = randomSlots,
        petNames = petNames,
        coverage = null,
        tags = emptyList(),
        version = 1,
        copyCount = 0,
        commentCount = 0,
        likeCount = 0,
        dislikeCount = 0,
        shareCount = 0,
        isActive = true,
        likedByMe = false,
        dislikedByMe = false,
        copiedByMe = false,
        createdAt = "2026-11-01T02:59:00+08:00",
        updatedAt = "2026-11-01T02:59:00+08:00",
    )

    @Test
    fun `按 slotIndex 落位：随机槽保持原位且不挤掉成员`() {
        val slots = lineup(
            members = listOf(member("迪莫", 0, 0), member("音速犬", 2, 1)),
            randomSlots = listOf(
                SharedRandomSlot(1, "grass"),
                SharedRandomSlot(3, null),
            ),
        ).avatarSlots()

        assertEquals(
            listOf(
                SharedLineupAvatarSlot.Member("迪莫", 0),
                SharedLineupAvatarSlot.Random("grass"),
                SharedLineupAvatarSlot.Member("音速犬", 1),
                SharedLineupAvatarSlot.Random(null),
                null,
                null,
            ),
            slots,
        )
    }

    @Test
    fun `成员优先：同 slotIndex 冲突时随机槽不覆盖成员`() {
        val slots = lineup(
            members = listOf(member("迪莫", 4, 0)),
            randomSlots = listOf(SharedRandomSlot(4, "fire")),
        ).avatarSlots()

        assertEquals(SharedLineupAvatarSlot.Member("迪莫", 0), slots[4])
        assertEquals(0, slots.count { it is SharedLineupAvatarSlot.Random })
    }

    @Test
    fun `形态名随成员槽带出：卡面按形态取图，默认形态留空串`() {
        // 2026-11-06 用户反馈「广场小头像形态不对」：槽位必须携带快照 form_name，
        // 否则卡面只能按名字查 default，变体形态被画成默认形态。
        val slots = lineup(
            members = listOf(
                member("卡瓦重", 1, 0, formName = "雪山附近的样子"),
                member("音速犬", 4, 1),
            ),
        ).avatarSlots()

        assertEquals(
            SharedLineupAvatarSlot.Member("卡瓦重", 0, "雪山附近的样子"),
            slots[1],
        )
        assertEquals(SharedLineupAvatarSlot.Member("音速犬", 1, ""), slots[4])
    }

    @Test
    fun `旧快照缺 slotIndex：成员按数组顺序落位`() {
        val slots = lineup(
            members = listOf(member("甲", null, 0), member("乙", null, 1)),
            randomSlots = listOf(SharedRandomSlot(2, "water")),
        ).avatarSlots()

        assertEquals(SharedLineupAvatarSlot.Member("甲", 0), slots[0])
        assertEquals(SharedLineupAvatarSlot.Member("乙", 1), slots[1])
        assertEquals(SharedLineupAvatarSlot.Random("water"), slots[2])
    }

    @Test
    fun `无 members 的旧数据退回 petNames，纯随机队只剩随机槽`() {
        val legacy = lineup(
            members = emptyList(),
            petNames = listOf("甲", "乙"),
        ).avatarSlots()
        assertEquals(SharedLineupAvatarSlot.Member("甲", 0), legacy[0])
        assertEquals(SharedLineupAvatarSlot.Member("乙", 1), legacy[1])

        val pureRandom = lineup(
            members = emptyList(),
            randomSlots = listOf(SharedRandomSlot(0, "grass"), SharedRandomSlot(5, null)),
            petNames = emptyList(),
        ).avatarSlots()
        assertEquals(SharedLineupAvatarSlot.Random("grass"), pureRandom[0])
        assertEquals(SharedLineupAvatarSlot.Random(null), pureRandom[5])
        assertEquals(4, pureRandom.count { it == null })
    }

    @Test
    fun `越界 slotIndex 按 0 到 5 截断不抛错`() {
        val slots = lineup(
            members = listOf(member("越界", 99, 0)),
            randomSlots = listOf(SharedRandomSlot(-3, "grass")),
        ).avatarSlots()

        assertEquals(SharedLineupAvatarSlot.Member("越界", 0), slots[5])
        assertEquals(SharedLineupAvatarSlot.Random("grass"), slots[0])
    }
}
