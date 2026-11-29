package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 队伍弱点/抵抗计数的双属性复合口径单测（CORR-LINEUP-008 · DBT-ENGINE-011 收敛）。
 *
 * 口径：复合倍率 = 克制加法叠加 `1+weak` × 抵抗乘法叠加 `0.5^resist`，一克一抗 = 1.0
 * 自然抵消——**不计**伪弱点/伪抵抗（旧「任一被克/被抵抗即计」已废弃）。
 *
 * 与 Web tests/team-weakness-semantics.test.ts 七用例镜像（同名同义契约 L1-012）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
class PetPositionAnalyzerWeaknessTest {

    /** 最小克制表：全部 NORMAL 基线 + 指定 (atk, def) 覆写 */
    private fun chartWith(overrides: List<Triple<String, String, TypeChartAnalyzer.Relation>>): Map<String, Map<String, TypeChartAnalyzer.Relation>> {
        val chart = mutableMapOf<String, Map<String, TypeChartAnalyzer.Relation>>()
        for (atk in TypeChartAnalyzer.ALL_TYPES) {
            val row = mutableMapOf<String, TypeChartAnalyzer.Relation>()
            for (def in TypeChartAnalyzer.ALL_TYPES) row[def] = TypeChartAnalyzer.Relation.NORMAL
            chart[atk] = row
        }
        for ((atk, def, rel) in overrides) {
            (chart[atk] as MutableMap<String, TypeChartAnalyzer.Relation>)[def] = rel
        }
        return chart
    }

    private fun member(name: String, types: List<String>) = PositionAnalysisInput(
        petName = name,
        baseStats = PetBaseStats(hp = 100, attack = 100, magicAttack = 100, defense = 100, magicDefense = 100, speed = 100),
        types = types,
    )

    @Test
    fun `一克一抗抵消不计伪弱点也不计伪抵抗`() {
        // grass 克 water(2x) 且被 fire 抵抗(0.5x) → 复合 2.0×0.5 = 1.0 中性（实机：熔岩布丁 水/火）。
        val chart = chartWith(
            listOf(
                Triple("grass", "water", TypeChartAnalyzer.Relation.WEAK),
                Triple("grass", "fire", TypeChartAnalyzer.Relation.RESIST),
            ),
        )
        val members = listOf(member("熔岩布丁", listOf("water", "fire")))
        assertFalse(PetPositionAnalyzer.teamWeaknessCounts(chart, members).containsKey("grass"))
        assertFalse(PetPositionAnalyzer.teamResistanceCounts(chart, members).containsKey("grass"))
    }

    @Test
    fun `一克一抗反向同样抵消`() {
        // ice 克 grass(2x) 被 fire 抵抗(0.5x) → 1.0（实机：炮米花 草/火）。
        val chart = chartWith(
            listOf(
                Triple("ice", "grass", TypeChartAnalyzer.Relation.WEAK),
                Triple("ice", "fire", TypeChartAnalyzer.Relation.RESIST),
            ),
        )
        val members = listOf(member("炮米花", listOf("grass", "fire")))
        assertFalse(PetPositionAnalyzer.teamWeaknessCounts(chart, members).containsKey("ice"))
        assertFalse(PetPositionAnalyzer.teamResistanceCounts(chart, members).containsKey("ice"))
    }

    @Test
    fun `单克 2x 计弱`() {
        val chart = chartWith(listOf(Triple("grass", "water", TypeChartAnalyzer.Relation.WEAK)))
        val counts = PetPositionAnalyzer.teamWeaknessCounts(chart, listOf(member("水系", listOf("water"))))
        assertEquals(1, counts["grass"])
    }

    @Test
    fun `双克 3x 同样计弱`() {
        val chart = chartWith(
            listOf(
                Triple("fire", "grass", TypeChartAnalyzer.Relation.WEAK),
                Triple("fire", "bug", TypeChartAnalyzer.Relation.WEAK),
            ),
        )
        val counts = PetPositionAnalyzer.teamWeaknessCounts(chart, listOf(member("草虫", listOf("grass", "bug"))))
        assertEquals(1, counts["fire"])
    }

    @Test
    fun `单抗零点五计抗`() {
        val chart = chartWith(listOf(Triple("grass", "fire", TypeChartAnalyzer.Relation.RESIST)))
        val counts = PetPositionAnalyzer.teamResistanceCounts(chart, listOf(member("火系", listOf("fire"))))
        assertEquals(1, counts["grass"])
    }

    @Test
    fun `双抗零点二五同样计抗`() {
        val chart = chartWith(
            listOf(
                Triple("grass", "fire", TypeChartAnalyzer.Relation.RESIST),
                Triple("grass", "flying", TypeChartAnalyzer.Relation.RESIST),
            ),
        )
        val counts = PetPositionAnalyzer.teamResistanceCounts(chart, listOf(member("火翼", listOf("fire", "flying"))))
        assertEquals(1, counts["grass"])
    }

    @Test
    fun `实机回归钉_测试队伍1_草系零弱点冰系三只`() {
        // 实机反馈回归（CORR-LINEUP-008）：测试队伍 1（魔力猫草 / 寂灭骨龙龙幽 / 熔岩布丁水火 /
        // 春花兔草 / 炮米花草火）——旧口径草=1（熔岩布丁伪弱点）冰=4（炮米花伪弱点）；
        // 复合口径草=0、冰=3（魔力猫/寂灭骨龙/春花兔）、火=3（魔力猫/春花兔/炮米花）。
        val chart = chartWith(
            listOf(
                // 草行（对齐 damage-core full_type_chart）
                Triple("grass", "water", TypeChartAnalyzer.Relation.WEAK),
                Triple("grass", "fire", TypeChartAnalyzer.Relation.RESIST),
                Triple("grass", "dragon", TypeChartAnalyzer.Relation.RESIST),
                // 冰行
                Triple("ice", "grass", TypeChartAnalyzer.Relation.WEAK),
                Triple("ice", "dragon", TypeChartAnalyzer.Relation.WEAK),
                Triple("ice", "fire", TypeChartAnalyzer.Relation.RESIST),
                // 火行
                Triple("fire", "grass", TypeChartAnalyzer.Relation.WEAK),
                Triple("fire", "water", TypeChartAnalyzer.Relation.RESIST),
                Triple("fire", "dragon", TypeChartAnalyzer.Relation.RESIST),
            ),
        )
        val members = listOf(
            member("魔力猫", listOf("grass")),
            member("寂灭骨龙", listOf("dragon", "ghost")),
            member("熔岩布丁", listOf("water", "fire")),
            member("春花兔", listOf("grass")),
            member("炮米花", listOf("grass", "fire")),
        )
        val weakness = PetPositionAnalyzer.teamWeaknessCounts(chart, members)
        assertEquals(0, weakness["grass"] ?: 0)
        assertEquals(3, weakness["ice"])
        assertEquals(3, weakness["fire"])
    }

    @Test
    fun `petResistedTypes_一克一抗不算抵抗`() {
        val chart = chartWith(
            listOf(
                Triple("grass", "water", TypeChartAnalyzer.Relation.WEAK),
                Triple("grass", "fire", TypeChartAnalyzer.Relation.RESIST),
            ),
        )
        val resisted = PetPositionAnalyzer.petResistedTypes(chart, member("熔岩布丁", listOf("water", "fire")))
        assertFalse(resisted.contains("grass"))
        // 双抗仍算抵抗
        val chart2 = chartWith(
            listOf(
                Triple("grass", "fire", TypeChartAnalyzer.Relation.RESIST),
                Triple("grass", "flying", TypeChartAnalyzer.Relation.RESIST),
            ),
        )
        assertTrue(PetPositionAnalyzer.petResistedTypes(chart2, member("火翼", listOf("fire", "flying"))).contains("grass"))
    }
}
