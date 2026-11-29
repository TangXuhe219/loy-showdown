package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 对位胜率「并入链最高阶」合并器单元测试（2026-09-21 · 用户裁决）。
 *
 * 跨端对齐：镜像 Web `desktop/web/packages/web-app/src/core/matchupWinrate.ts`（口径逐条同义，L1-012）
 * 与其单测 `tests/matchup-winrate-merge.test.ts`。
 *
 * 覆盖：
 * 1. 低阶物种记录并入链最高阶（计数相加 + 胜率按 win/(win+loss) 重算）；
 * 2. 阈值后置（合并前各 2 场 < 阈值，合并后 4 场应展示）；
 * 3. 分支链（多终）不并，低阶名原样保留；
 * 4. 主体侧查询名改写（查看低阶物种 → 查链最高阶）；
 * 5. 拆分口径（在线 / 助手）合并行置空（率值不可相加）；
 * 6. 排序（胜率降序 → 场次降序）与展示上限。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class MatchupWinrateMergerTest {

    // ── 构造辅助 ──

    private fun makeForm(
        id: String,
        pokedexNo: Int,
        petName: String,
        formType: String = "default",
        familyId: String = "",
        evolutionStage: Int = 1,
    ): PetForm = PetForm(
        id = id,
        pokedexNo = pokedexNo,
        petName = petName,
        formName = "",
        primaryType = "normal",
        secondaryType = null,
        hp = 80,
        attack = 80,
        magicAttack = 80,
        defense = 80,
        magicDefense = 80,
        speed = 80,
        traitName = null,
        leaderTraitName = null,
        isLeaderForm = formType == "leader",
        formType = formType,
        familyId = familyId,
        evolutionStage = evolutionStage,
    )

    private fun entry(
        name: String,
        win: Int,
        loss: Int,
        total: Int = win + loss,
        onlineWinRate: Double? = null,
        uploadedWinRate: Double? = null,
    ) = MatchupWinrateMerger.Entry(
        opponentName = name,
        winCount = win,
        lossCount = loss,
        totalMatches = total,
        winRate = if (win + loss > 0) win.toDouble() / (win + loss) else 0.0,
        onlineWinRate = onlineWinRate,
        uploadedWinRate = uploadedWinRate,
    )

    /** 单终链：甲一(st1) → 甲二(st2) → 甲三(st3) */
    private val chainA = listOf(
        makeForm("a1", 20, "甲一", familyId = "family_A", evolutionStage = 1),
        makeForm("a2", 21, "甲二", familyId = "family_A", evolutionStage = 2),
        makeForm("a3", 22, "甲三", familyId = "family_A", evolutionStage = 3),
    )

    /** 分支链：丙一(st1) → 丙二(st3) / 丙三(st3) 并列最高阶 */
    private val chainB = listOf(
        makeForm("b1", 30, "丙一", familyId = "family_B", evolutionStage = 1),
        makeForm("b2", 31, "丙二", familyId = "family_B", evolutionStage = 3),
        makeForm("b3", 32, "丙三", familyId = "family_B", evolutionStage = 3),
    )

    private val allForms = chainA + chainB

    // ── 断言 ──

    @Test
    fun `低阶物种并入链最高阶——计数相加且胜率重算`() {
        val index = MatchupWinrateMerger.chainFinalNameIndex(allForms)
        val merged = MatchupWinrateMerger.merge(
            entries = listOf(entry("甲一", 2, 2), entry("甲三", 6, 2), entry("乙散", 2, 1)),
            index = index,
            minSamples = 3,
            limit = 0,
        )

        val a = merged.firstOrNull { it.opponentName == "甲三" }
        assertTrue("应产出链最高阶名「甲三」一行", a != null)
        assertEquals(8, a!!.winCount)
        assertEquals(4, a.lossCount)
        assertEquals(12, a.totalMatches)
        assertEquals("胜率按 win/(win+loss) 重算", 8.0 / 12, a.winRate, 1e-9)
        assertNull("低阶名不应残留独立行", merged.firstOrNull { it.opponentName == "甲一" })
        assertTrue("无链信息的名原样保留", merged.any { it.opponentName == "乙散" })
    }

    @Test
    fun `阈值后置——合并前各 2 场低于阈值，合并后 4 场应展示`() {
        val index = MatchupWinrateMerger.chainFinalNameIndex(allForms)
        val merged = MatchupWinrateMerger.merge(
            entries = listOf(entry("甲一", 1, 1), entry("甲三", 2, 0)),
            index = index,
            minSamples = 3,
            limit = 0,
        )
        val a = merged.firstOrNull { it.opponentName == "甲三" }
        assertTrue("按合并后总场次判定应通过 3 场阈值", a != null)
        assertEquals(4, a!!.totalMatches)

        val strict = MatchupWinrateMerger.merge(
            entries = listOf(entry("甲一", 1, 0), entry("甲三", 1, 0)),
            index = index,
            minSamples = 3,
            limit = 0,
        )
        assertEquals("合并后仅 2 场 < 3 ⇒ 过滤", 0, strict.size)
    }

    @Test
    fun `分支链（多终）不并——低阶名原样保留`() {
        val index = MatchupWinrateMerger.chainFinalNameIndex(allForms)
        assertNull("分支链低阶名不得进入索引", index["丙一"])
        val merged = MatchupWinrateMerger.merge(
            entries = listOf(entry("丙一", 3, 1), entry("丙二", 2, 2)),
            index = index,
            minSamples = 1,
            limit = 0,
        )
        assertTrue("分支链低阶名不得被归并", merged.any { it.opponentName == "丙一" })
        assertTrue(merged.any { it.opponentName == "丙二" })
    }

    @Test
    fun `主体侧查询名改写`() {
        val index = MatchupWinrateMerger.chainFinalNameIndex(allForms)
        assertEquals("甲三", MatchupWinrateMerger.queryNameFor(index, "甲一"))
        assertEquals("甲三", MatchupWinrateMerger.queryNameFor(index, "甲二"))
        assertEquals("已是最高阶 → 原样", "甲三", MatchupWinrateMerger.queryNameFor(index, "甲三"))
        assertEquals("分支链不改写", "丙一", MatchupWinrateMerger.queryNameFor(index, "丙一"))
        assertEquals("无链精灵", MatchupWinrateMerger.queryNameFor(index, "无链精灵"))
    }

    @Test
    fun `拆分口径合并行置空`() {
        val index = MatchupWinrateMerger.chainFinalNameIndex(allForms)
        val merged = MatchupWinrateMerger.merge(
            entries = listOf(
                entry("甲一", 1, 1, 2, onlineWinRate = 0.8, uploadedWinRate = 0.2),
                entry("甲三", 2, 2, 4, onlineWinRate = 0.1, uploadedWinRate = 0.9),
            ),
            index = index,
            minSamples = 1,
            limit = 0,
        )
        val a = merged.first { it.opponentName == "甲三" }
        assertNull("合并行在线口径置空（率值不可相加）", a.onlineWinRate)
        assertNull("合并行助手口径置空", a.uploadedWinRate)

        val single = MatchupWinrateMerger.merge(
            entries = listOf(entry("乙散", 1, 1, 2, onlineWinRate = 0.5)),
            index = index,
            minSamples = 1,
            limit = 0,
        )
        assertEquals(0.5, single.single().onlineWinRate!!, 1e-9)
    }

    @Test
    fun `排序与展示上限`() {
        val index = MatchupWinrateMerger.chainFinalNameIndex(allForms)
        val limited = MatchupWinrateMerger.merge(
            entries = listOf(entry("甲三", 1, 3), entry("乙低", 5, 1), entry("乙高", 5, 1, 20), entry("丙二", 4, 1)),
            index = index,
            minSamples = 1,
            limit = 2,
        )
        assertEquals("limit 生效", 2, limited.size)
        assertTrue("胜率降序", limited[0].winRate >= limited[1].winRate)

        val tie = MatchupWinrateMerger.merge(
            entries = listOf(entry("乙低", 5, 1, 6), entry("乙高", 5, 1, 20)),
            index = index,
            minSamples = 1,
            limit = 0,
        )
        assertEquals("同胜率按场次降序", "乙高", tie[0].opponentName)
    }
}
