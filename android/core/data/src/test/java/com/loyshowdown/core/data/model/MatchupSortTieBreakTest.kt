package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 对位排序 tie-break 单元测试（ADR-096 ③，2026-10-11 用户语义裁定）。
 *
 * 跨端对齐：镜像 Web `desktop/web/packages/web-app/src/core/matchupAnalyzer.ts` 的
 * sortPreys/sortPredators（及单测 tests/matchup-adr096.test.ts），口径逐条同义（L1-012）。
 *
 * 用户裁定原语义：
 * - 「换入被造成超过 100% 伤害的不应被当作 counter」——判定层守卫（理想模式已有）；
 * - 「同样能确1对面时，受伤越少越好」——击杀发数档位内对敌伤害无区分度
 *   （200% 与 100% 等价），按承受伤害% 升序 tie-break。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class MatchupSortTieBreakTest {

    // ── 构造辅助 ──

    private fun makeForm(id: String, pokedexNo: Int, petName: String): PetForm = PetForm(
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
    )

    /** 对位行工厂（数值字段显式给定；defender = subject 主体占位）。 */
    private fun makeRow(
        pokedexNo: Int,
        relationship: PositionalRelationship,
        defenderKoHits: Int?,
        attackerKoHits: Int? = 4,
        attackerToDefenderDamagePercent: Double = 30.0,
    ): MatchupResult = MatchupResult(
        defender = makeForm("subject", 1, "主体"),
        attacker = makeForm("enemy$pokedexNo", pokedexNo, "对手$pokedexNo"),
        relationship = relationship,
        defenderBestSkillName = "我方技",
        defenderToAttackerDamage = 100,
        defenderToAttackerDamagePercent = 100.0,
        defenderKoHits = defenderKoHits,
        attackerBestSkillName = "敌方技",
        attackerToDefenderDamage = 30,
        attackerToDefenderDamagePercent = attackerToDefenderDamagePercent,
        attackerKoHits = attackerKoHits,
        defenderSpeed = 200,
        attackerSpeed = 100,
        defenderIsFaster = true,
        defenderHpAfterSwitchIn = 70,
        defenderHpPercentAfterSwitchIn = 70.0,
    )

    private fun sortedPreys(rows: List<MatchupResult>): List<Int> =
        rows.sortedWith { a, b -> compareMatchupRows(a, b, isPredatorList = false) }
            .map { it.attacker.pokedexNo }

    private fun sortedPredators(rows: List<MatchupResult>): List<Int> =
        rows.sortedWith { a, b -> compareMatchupRows(a, b, isPredatorList = true) }
            .map { it.attacker.pokedexNo }

    // ── 断言 ──

    @Test
    fun `确1档内按承受伤害升序`() {
        val rows = listOf(
            makeRow(11, PositionalRelationship.COUNTER, defenderKoHits = 1, attackerToDefenderDamagePercent = 50.0),
            makeRow(12, PositionalRelationship.COUNTER, defenderKoHits = 1, attackerToDefenderDamagePercent = 30.0),
            makeRow(13, PositionalRelationship.COUNTER, defenderKoHits = 1, attackerToDefenderDamagePercent = 40.0),
        )
        assertEquals(listOf(12, 13, 11), sortedPreys(rows.shuffled()))
    }

    @Test
    fun `击杀发数档位优先于承伤（确1先于确2）`() {
        val rows = listOf(
            makeRow(21, PositionalRelationship.COUNTER, defenderKoHits = 2, attackerToDefenderDamagePercent = 5.0),
            makeRow(22, PositionalRelationship.COUNTER, defenderKoHits = 1, attackerToDefenderDamagePercent = 90.0),
        )
        assertEquals(listOf(22, 21), sortedPreys(rows.shuffled()))
    }

    @Test
    fun `counter 档优先于 check 档（先于比发数）`() {
        val rows = listOf(
            makeRow(31, PositionalRelationship.CHECK, defenderKoHits = 1),
            makeRow(32, PositionalRelationship.COUNTER, defenderKoHits = 3),
        )
        assertEquals(listOf(32, 31), sortedPreys(rows.shuffled()))
    }

    @Test
    fun `劣势列表 counteredBy 档优先且同分按图鉴号确定性排序`() {
        val rows = listOf(
            makeRow(41, PositionalRelationship.CHECKED_BY, defenderKoHits = 1, attackerKoHits = 1),
            makeRow(42, PositionalRelationship.COUNTERED_BY, defenderKoHits = 1, attackerKoHits = 3),
            makeRow(43, PositionalRelationship.COUNTERED_BY, defenderKoHits = 1, attackerKoHits = 3),
        )
        // counteredBy 档内按 attackerKoHits 升序（杀我越快威胁越大），同分 pokedexNo 升序
        assertEquals(listOf(42, 43, 41), sortedPredators(rows.shuffled()))
    }

    @Test
    fun `完全同分时排序稳定（比较器返回0）`() {
        val a = makeRow(51, PositionalRelationship.COUNTER, defenderKoHits = 1, attackerKoHits = 4, attackerToDefenderDamagePercent = 30.0)
        val b = makeRow(51, PositionalRelationship.COUNTER, defenderKoHits = 1, attackerKoHits = 4, attackerToDefenderDamagePercent = 30.0)
        assertTrue(compareMatchupRows(a, b, isPredatorList = false) == 0)
    }
}
