package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 系别反查纯函数单测（配队阵容分析点击轻提示 · ADR-312，2026-11-07）。
 *
 * 与 Web `tests/team-type-hints.test.ts` 同判据镜像（同名同义契约 L1-012）：
 * - `defenseCounteredBy`（打击面 chip = 防守属性）→ 只列 WEAK 的攻击属性，ALL_TYPES 顺序；
 * - `attackResistedBy`（抵抗面 chip = 攻击属性）→ 只列 RESIST 的防守属性，ALL_TYPES 顺序；
 * - 方向不可互换；空表 → 空快照（UI 不挂点击）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
class TypeChartTypeHintsTest {

    /** 最小克制表：全部 NORMAL 基线 + 指定 (atk, def) 覆写 */
    private fun chartWith(
        overrides: List<Triple<String, String, TypeChartAnalyzer.Relation>>,
    ): Map<String, Map<String, TypeChartAnalyzer.Relation>> {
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

    /** 火系 fixture（与 Web 同源方向样本）：水/地面 克制火；火 打 水/地面/龙 被抵抗。 */
    private val fireChart = chartWith(
        listOf(
            Triple("water", "fire", TypeChartAnalyzer.Relation.WEAK),
            Triple("ground", "fire", TypeChartAnalyzer.Relation.WEAK),
            Triple("fire", "water", TypeChartAnalyzer.Relation.RESIST),
            Triple("fire", "ground", TypeChartAnalyzer.Relation.RESIST),
            Triple("fire", "dragon", TypeChartAnalyzer.Relation.RESIST),
        ),
    )

    @Test
    fun `defenseCounteredBy 只列克制该防守属性的攻击属性`() {
        // ALL_TYPES 顺序：water 在 ground 之前
        assertEquals(listOf("water", "ground"), TypeChartAnalyzer.defenseCounteredBy(fireChart, "fire"))
        assertFalse(TypeChartAnalyzer.defenseCounteredBy(fireChart, "fire").contains("fire"))
    }

    @Test
    fun `attackResistedBy 只列抵抗该攻击属性的防守属性`() {
        assertEquals(
            listOf("water", "ground", "dragon"),
            TypeChartAnalyzer.attackResistedBy(fireChart, "fire"),
        )
    }

    @Test
    fun `两个方向互不替代`() {
        // 「克制火的属性」= 水/地面；「水被谁抵抗」在 fixture 里无（除火打水 0.5x 的方向不在本查询）
        assertEquals(listOf("water", "ground"), TypeChartAnalyzer.defenseCounteredBy(fireChart, "fire"))
        assertEquals(emptyList<String>(), TypeChartAnalyzer.attackResistedBy(fireChart, "water"))
        assertEquals(emptyList<String>(), TypeChartAnalyzer.defenseCounteredBy(fireChart, "grass"))
    }

    @Test
    fun `空表生成空快照 非空表覆盖全部 18 系`() {
        assertTrue(TypeChartAnalyzer.matchupHints(emptyMap()).isEmpty)

        val hints = TypeChartAnalyzer.matchupHints(fireChart)
        assertFalse(hints.isEmpty)
        assertEquals(TypeChartAnalyzer.ALL_TYPES.toSet(), hints.counteredBy.keys)
        assertEquals(TypeChartAnalyzer.ALL_TYPES.toSet(), hints.resistedBy.keys)
        assertEquals(listOf("water", "ground"), hints.counteredBy["fire"])
        assertEquals(listOf("water", "ground", "dragon"), hints.resistedBy["fire"])
    }
}
