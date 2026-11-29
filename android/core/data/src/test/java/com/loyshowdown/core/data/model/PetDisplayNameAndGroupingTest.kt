package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR-303 D1/D4 · 跨端镜像回归锁（对齐 Web `tests/pet-avatar-display-name.test.ts` 与
 * `tests/team-variant-grouping.test.ts`，L1-016 同一契约向量）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class PetDisplayNameAndGroupingTest {

    // ── PetDisplayName（形态头像前置） ──

    @Test
    fun `全标签名拆出物种与形态`() {
        assertEquals("化蝶" to "奇丽花的样子", PetDisplayName.split("化蝶（奇丽花的样子）"))
        assertEquals("鸭吉吉" to "起来鸭", PetDisplayName.split("鸭吉吉（起来鸭）"))
        assertEquals("圣代甜甜" to "蓝莓抹茶口味", PetDisplayName.split("圣代甜甜（蓝莓抹茶口味）"))
    }

    @Test
    fun `裸物种名不拆分`() {
        val (name, form) = PetDisplayName.split("水灵")
        assertEquals("水灵", name)
        assertNull(form)
    }

    @Test
    fun `括号在开头或形态为空时不拆分`() {
        assertEquals("（测试）化蝶" to null, PetDisplayName.split("（测试）化蝶"))
        assertEquals("水灵（）" to null, PetDisplayName.split("水灵（）"))
    }

    @Test
    fun `首尾空白被裁剪`() {
        assertEquals("水灵" to "冰晶形态", PetDisplayName.split("  水灵（冰晶形态）  "))
    }

    // ── TeamVariantGrouping（固定部分合并分层卡） ──

    private fun fixed(
        key: String,
        identity: String = "id-$key",
        names: List<String> = listOf("水灵", "彩蝶鲨", "绒仙子"),
        usage: Int = 10,
        decided: Int = 10,
        wins: Double = 0.6,
        hasSource: Boolean = false,
    ) = TeamCompositionEntry(
        teamIdentity = identity,
        petNames = names,
        resonanceMagic = null,
        usageCount = usage,
        winCount = (wins * decided).toInt(),
        lossCount = decided - (wins * decided).toInt(),
        winRate = wins,
        winRateDecided = decided,
        winRateSufficient = true,
        compositionKey = key,
        hasPublicSource = hasSource,
    )

    private fun skeleton(
        key: String,
        fixedKey: String?,
        names: List<String> = listOf("水灵", "彩蝶鲨", "绒仙子"),
        usage: Int = 5,
        decided: Int = 5,
        wins: Double = 0.6,
        randomSlots: Int = 3,
        hasSource: Boolean = false,
    ) = LineupSkeletonEntry(
        skeletonKey = key,
        fixedPetNames = names,
        randomSlots = randomSlots,
        randomUnits = List(randomSlots) { null },
        usageCount = usage,
        winCount = (wins * decided).toInt(),
        lossCount = decided - (wins * decided).toInt(),
        winRate = wins,
        winRateDecided = decided,
        winRateSufficient = false,
        fixedCompositionKey = fixedKey,
        hasPublicSource = hasSource,
    )

    @Test
    fun `固定部分相同的随机变体合并成一张卡且 usage 求和`() {
        val groups = TeamVariantGrouping.group(
            entries = emptyList(),
            skeletons = listOf(
                skeleton(key = "k|3,5,7", fixedKey = "f1", usage = 13, hasSource = false),
                skeleton(key = "k|3,10,7", fixedKey = "f1", usage = 5, hasSource = true),
            ),
        )
        assertEquals(1, groups.size)
        assertEquals(2, groups[0].randomVariants.size)
        assertEquals(18, groups[0].usageCount)
        assertTrue("任一变体有来源即亮", groups[0].hasPublicSource)
        assertEquals(3, groups[0].randomSlotCount)
        assertEquals("变体按使用次数降序", 13, groups[0].randomVariants[0].usageCount)
    }

    @Test
    fun `全固定阵容与随机阵容键空间不同各自成卡`() {
        val groups = TeamVariantGrouping.group(
            entries = listOf(fixed(key = "u1-u2-u3-u4-u5-u6")),
            skeletons = listOf(skeleton(key = "k|3", fixedKey = "u1-u2-u3")),
        )
        assertEquals(2, groups.size)
    }

    @Test
    fun `不可分组行 null 键各自独立成卡`() {
        val groups = TeamVariantGrouping.group(
            entries = listOf(fixed(key = "ignored", identity = "a", usage = 1).copy(compositionKey = null)),
            skeletons = listOf(skeleton(key = "x|3", fixedKey = null)),
        )
        assertEquals(2, groups.size)
    }

    @Test
    fun `胜率按已判定局数加权而非算术平均`() {
        // (6/8*8 + 1/5*5) / 13 = 7/13
        val groups = TeamVariantGrouping.group(
            entries = emptyList(),
            skeletons = listOf(
                skeleton(key = "k|3", fixedKey = "f1", usage = 13, decided = 8, wins = 6.0 / 8, randomSlots = 1),
                skeleton(key = "k|5", fixedKey = "f1", usage = 5, decided = 5, wins = 0.2, randomSlots = 1),
            ),
        )
        assertEquals(1, groups.size)
        assertEquals(7.0 / 13.0, groups[0].winRate, 1e-9)
    }

    @Test
    fun `按聚合使用次数降序`() {
        val groups = TeamVariantGrouping.group(
            entries = listOf(fixed(key = "A", usage = 1)),
            skeletons = listOf(skeleton(key = "k|3", fixedKey = "B", usage = 20)),
        )
        assertEquals(20, groups[0].usageCount)
    }
}
