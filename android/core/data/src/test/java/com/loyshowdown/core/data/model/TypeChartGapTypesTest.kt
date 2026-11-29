package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 打击缺口排序纯函数单测（2026-10-06 根修 · 配队军师保底候选池 gap_types 契约）。
 *
 * 与 Web tests/advisor-gap-types.test.ts 四用例镜像（同名同义契约 L1-012；
 * Web 走数值倍率 ≥2.0 口径，Android 走三色 WEAK 口径，语义等价）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
class TypeChartGapTypesTest {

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

    @Test
    fun `全覆盖返回空列表`() {
        val chart = chartWith(emptyList())
        // 全 NORMAL 表：任一攻击属性即覆盖全部 18 防守属性（非 RESIST 即覆盖）
        val gaps = TypeChartAnalyzer.rankCoverageGapTypes(chart, listOf("normal"), 3)
        assertEquals(emptyList<String>(), gaps)
    }

    @Test
    fun `评分降序且零分不入列`() {
        // normal 被 bug 抵抗（缺口）；fire 克制 bug、grass 打 bug 仅 NORMAL、electric 无克制目标。
        val chart = chartWith(
            listOf(
                Triple("normal", "bug", TypeChartAnalyzer.Relation.RESIST),
                Triple("fire", "bug", TypeChartAnalyzer.Relation.WEAK),
            ),
        )
        val gaps = TypeChartAnalyzer.rankCoverageGapTypes(chart, listOf("normal"), 3)
        assertEquals(listOf("fire"), gaps)
    }

    @Test
    fun `被抵抗算缺口且并列按枚举序稳定`() {
        // normal 对 water 被抵抗（缺口）；fire 与 ice 均克制 water（1 分并列 → fire 靠前）。
        val chart = chartWith(
            listOf(
                Triple("normal", "water", TypeChartAnalyzer.Relation.RESIST),
                Triple("fire", "water", TypeChartAnalyzer.Relation.WEAK),
                Triple("ice", "water", TypeChartAnalyzer.Relation.WEAK),
            ),
        )
        val gaps = TypeChartAnalyzer.rankCoverageGapTypes(chart, listOf("normal"), 3)
        assertEquals(listOf("fire", "ice"), gaps)
    }

    @Test
    fun `topN 截断与产出为引擎属性键`() {
        // 三缺口 bug/ghost/dark：fire 三杀居首，ice 与 dragon 各 1 分并列。
        val chart = chartWith(
            listOf(
                Triple("normal", "bug", TypeChartAnalyzer.Relation.RESIST),
                Triple("normal", "ghost", TypeChartAnalyzer.Relation.RESIST),
                Triple("normal", "dark", TypeChartAnalyzer.Relation.RESIST),
                Triple("fire", "bug", TypeChartAnalyzer.Relation.WEAK),
                Triple("fire", "ghost", TypeChartAnalyzer.Relation.WEAK),
                Triple("fire", "dark", TypeChartAnalyzer.Relation.WEAK),
                Triple("ice", "bug", TypeChartAnalyzer.Relation.WEAK),
                Triple("dragon", "dark", TypeChartAnalyzer.Relation.WEAK),
            ),
        )
        assertEquals(listOf("fire", "ice"), TypeChartAnalyzer.rankCoverageGapTypes(chart, listOf("normal"), 2))
        assertEquals(
            listOf("fire", "ice", "dragon"),
            TypeChartAnalyzer.rankCoverageGapTypes(chart, listOf("normal"), 99),
        )
    }
}
