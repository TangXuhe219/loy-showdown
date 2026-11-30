package com.loyshowdown.spectate.core.harvest

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** [RankHarvestPlan] 的页面推进语义（对照主应用 RankHarvestService 的实测口径）。 */
class RankHarvestPlanTest {

    private fun plan(maxRounds: Int = 60) = RankHarvestPlan(HarvestProfiles.XIAOMI_14, maxRounds)

    /** 跑完一轮 6 格（全部成功）。 */
    private fun RankHarvestPlan.runOneRound() {
        repeat(6) {
            val cell = currentCell()
            assertNotNull("第 $it 格应有目标", cell)
            assertFalse(onCellResult(got = true))
        }
        assertEquals(RankHarvestPlan.Phase.ROUND_END, phase)
    }

    @Test
    fun `初始先点全服页签 然后进入第一轮第一格`() {
        val p = plan()
        assertEquals(RankHarvestPlan.Phase.TAB_ALL, p.phase)
        assertNull(p.currentCell())

        p.onTabAllDone()
        assertEquals(RankHarvestPlan.Phase.CELL, p.phase)
        assertEquals(1, p.currentCell()?.pos)
        // pos 1 = 第二列（位置 0 是面板加载时已采过的族系，跳过）
        assertEquals(1020 to 400, p.currentCell()?.let { it.x to it.y })
    }

    @Test
    fun `位置6映射到第二行第一列`() {
        val p = plan()
        p.onTabAllDone()
        repeat(5) { p.onCellResult(true) }
        val cell = p.currentCell()
        assertEquals(6, cell?.pos)
        assertEquals(815, cell?.x)
        assertEquals(690, cell?.y)
    }

    @Test
    fun `六格成功进入本轮快照 有新族系则继续下一轮`() {
        val p = plan()
        p.onTabAllDone()
        p.runOneRound()

        p.onRoundSnapshot(fresh = 6)
        assertEquals(1, p.round)
        assertEquals(RankHarvestPlan.Phase.CELL, p.phase)
        assertEquals(1, p.currentCell()?.pos)
    }

    @Test
    fun `本轮无新族系判定到底 补点7到11后结束`() {
        val p = plan()
        p.onTabAllDone()
        p.runOneRound()
        p.onRoundSnapshot(fresh = 0)

        assertEquals(RankHarvestPlan.Phase.TAIL, p.phase)
        assertEquals(7, p.currentCell()?.pos)
        assertEquals(1020, p.currentCell()?.x)
        assertEquals(690, p.currentCell()?.y)

        repeat(5) { p.onCellResult(got = true) }
        assertEquals(RankHarvestPlan.Phase.TAIL_END, p.phase)
        p.onTailSnapshot()
        assertEquals(RankHarvestPlan.Phase.ENDED, p.phase)
    }

    @Test
    fun `单格未回榜先补点一次 不计漏点`() {
        val p = plan()
        p.onTabAllDone()

        assertTrue(p.onCellResult(got = false)) // 补点
        assertEquals(1, p.currentCell()?.pos)
        assertTrue(p.currentCell()!!.retry)

        assertFalse(p.onCellResult(got = true)) // 补点成功
        assertEquals(2, p.currentCell()?.pos)
        assertFalse(p.currentCell()!!.retry)
    }

    @Test
    fun `连续三格最终未回榜则失败并给原因`() {
        val p = plan()
        p.onTabAllDone()

        repeat(3) {
            p.onCellResult(got = false) // 首击失败 → 补点
            p.onCellResult(got = false) // 补点也失败 → 记一次漏点
        }

        assertEquals(RankHarvestPlan.Phase.FAILED, p.phase)
        assertNotNull(p.failReason)
        assertTrue(p.failReason!!.contains("连续 3 格"))
    }

    @Test
    fun `漏点后成功会清零漏点计数`() {
        val p = plan()
        p.onTabAllDone()

        p.onCellResult(false)
        p.onCellResult(false) // 漏点 1
        p.onCellResult(true) // 成功，清零
        p.onCellResult(false)
        p.onCellResult(false) // 漏点 1 而不是 2
        p.onCellResult(true)

        assertEquals(RankHarvestPlan.Phase.CELL, p.phase)
    }

    @Test
    fun `到底后的尾部空位不回榜也不中止`() {
        val p = plan()
        p.onTabAllDone()
        p.runOneRound()
        p.onRoundSnapshot(fresh = 0)
        assertEquals(RankHarvestPlan.Phase.TAIL, p.phase)

        // 尾部 7..11 是空族系：每格两次都不回榜，也不应判 FAILED（主应用同口径）
        repeat(5) {
            p.onCellResult(got = false)
            p.onCellResult(got = false)
        }

        assertEquals(RankHarvestPlan.Phase.TAIL_END, p.phase)
        assertNull(p.failReason)
    }

    @Test
    fun `到达轮次上限以非失败原因结束`() {
        val p = plan(maxRounds = 2)
        p.onTabAllDone()
        p.runOneRound()
        p.onRoundSnapshot(fresh = 6)
        p.runOneRound()
        p.onRoundSnapshot(fresh = 6)

        assertEquals(RankHarvestPlan.Phase.ENDED, p.phase)
        assertNotNull(p.note)
        assertTrue(p.note!!.contains("轮次上限"))
        assertNull(p.failReason)
    }

    @Test
    fun `只认标定分辨率 其他一律拒绝`() {
        assertNotNull(HarvestProfiles.forScreen(2670, 1200))
        assertNotNull(HarvestProfiles.forScreen(2340, 1080))
        assertNull(HarvestProfiles.forScreen(1200, 2670))
        assertNull(HarvestProfiles.forScreen(2400, 1080))
        assertNull(HarvestProfiles.forScreen(2671, 1200))
    }
}
