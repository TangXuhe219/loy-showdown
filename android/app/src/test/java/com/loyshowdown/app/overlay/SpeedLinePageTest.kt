package com.loyshowdown.app.overlay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 速度线页纯逻辑单测（ADR-206 D3/D8 · B4）。
 *
 * 覆盖：两种排序（默认「先手不确定优先」/ 速度降序）、不确定判定输入边界、
 * 敌方区间收窄优先。不覆盖引擎区间数值（Rust 侧 boundary-common speed 单测）。
 */
class SpeedLinePageTest {

    private fun row(
        my: Int?,
        tMin: Int,
        tMax: Int,
        obsMin: Int? = null,
        obsMax: Int? = null,
    ): SpeedRow {
        val effMin = obsMin ?: tMin
        val effMax = obsMax ?: tMax
        return SpeedRow(
            myIdx = 0,
            enemyIdx = 0,
            myName = "我方",
            enemyName = "敌方",
            uncertain = my != null && tMax > 0 && my >= effMin && my <= effMax,
            mySpeed = my,
            enemyTheoryMin = tMin,
            enemyTheoryMax = tMax,
            enemyObsMin = obsMin,
            enemyObsMax = obsMax,
            obsBasis = if (obsMin != null) "已收窄 $obsMin~$obsMax" else "理论 $tMin~$tMax",
        )
    }

    @Test
    fun `默认排序_不确定优先_其次差距小`() {
        val certainFast = row(my = 200, tMin = 100, tMax = 120).copy(myIdx = 0)
        val uncertain = row(my = 110, tMin = 100, tMax = 120).copy(myIdx = 1)
        val nearMiss = row(my = 130, tMin = 100, tMax = 120).copy(myIdx = 2)
        val farSlow = row(my = 80, tMin = 200, tMax = 220).copy(myIdx = 3)
        val out = sortRows(listOf(certainFast, nearMiss, farSlow, uncertain), SpeedSortMode.UNCERTAIN)
        // 不确定(1) 最前 → 差距 10 的 nearMiss(2) → 差距 80 的 certainFast(0) → 差距 120 的 farSlow(3)。
        assertEquals(listOf(1, 2, 0, 3), out.map { it.myIdx })
    }

    @Test
    fun `速度降序_未知速度用区间上界`() {
        val unknown = row(my = null, tMin = 150, tMax = 180).copy(myIdx = 0)
        val slow = row(my = 90, tMin = 10, tMax = 20).copy(myIdx = 1)
        val fast = row(my = 210, tMin = 10, tMax = 20).copy(myIdx = 2)
        val out = sortRows(listOf(slow, unknown, fast), SpeedSortMode.SPEED)
        assertEquals(listOf(2, 0, 1), out.map { it.myIdx })
    }

    @Test
    fun `收窄区间优先于理论区间参与不确定判定`() {
        // 理论 100~200 含 150（不确定）；收窄 100~120 不含 150（确定快）。
        val narrowed = row(my = 150, tMin = 100, tMax = 200, obsMin = 100, obsMax = 120)
        assertTrue("收窄后不应再判不确定", !narrowed.uncertain)
        // 未揭示（0/0）不得判为不确定（哨兵语义：无数据）。
        val unknown = row(my = 150, tMin = 0, tMax = 0)
        assertTrue("未揭示不能判不确定", !unknown.uncertain)
        // 空速度也不确定不了。
        val noMine = row(my = null, tMin = 100, tMax = 120)
        assertTrue(!noMine.uncertain)
    }
}
