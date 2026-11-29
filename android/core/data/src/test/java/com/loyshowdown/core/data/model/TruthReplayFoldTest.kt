package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 真值回放折叠单测（ADR-333 B8a）——**与 Web `tests/truth-replay.test.ts` 同向量**。
 *
 * 两端各一份语言实现，但规则必须逐条一致（L1-016）；任一侧改了规则，另一侧应同步变红。
 */
class TruthReplayFoldTest {

    private val myNames = listOf("迪莫", "溯源钟", null, null, null, null)
    private val oppNames = listOf("水灵", "彩蝶鲨", "罗隐", null, null, null)

    private fun turn(
        turn: Int,
        myOnField: Int? = null,
        enemyOnField: Int? = null,
        hp: List<TruthReplayFold.HpChange> = emptyList(),
        deaths: List<TruthReplayFold.DeathChange> = emptyList(),
    ) = TruthReplayFold.TurnFact(turn, myOnField, enemyOnField, hp, deaths)

    @Test
    fun `增量折叠：HP 变化只影响本回合出现的槽位`() {
        val frames = TruthReplayFold.fold(
            listOf(
                turn(1, 0, 0, listOf(TruthReplayFold.HpChange(0, 0, 300), TruthReplayFold.HpChange(1, 0, 255))),
                turn(2, 0, 1, listOf(TruthReplayFold.HpChange(1, 0, 210))),
            ),
            myNames,
            oppNames,
        )
        assertEquals(2, frames.size)
        assertEquals(300, frames[1].my[0].hp)
        assertEquals(210, frames[1].enemy[0].hp)
        assertEquals(1, frames[1].enemyOnField)
        assertEquals("迪莫", frames[1].my[0].name)
    }

    @Test
    fun `阵亡：标 dead 且未给 HP 时补 0`() {
        val frames = TruthReplayFold.fold(
            listOf(turn(3, deaths = listOf(TruthReplayFold.DeathChange(1, 1)))),
            myNames,
            oppNames,
        )
        assertTrue(frames[0].enemy[1].dead)
        assertEquals(0, frames[0].enemy[1].hp)
        assertEquals(listOf(1), frames[0].newDeathsEnemy)
        assertEquals(false, frames[0].my[1].dead)
    }

    @Test
    fun `不猜：从未观测的槽位 HP 与在场位保持 null`() {
        val frames = TruthReplayFold.fold(listOf(turn(1)), myNames, oppNames)
        assertNull(frames[0].my[0].hp)
        assertNull(frames[0].myOnField)
        assertNull(frames[0].enemyOnField)
    }

    @Test
    fun `非法槽位与侧别被忽略且不污染其他槽位`() {
        val frames = TruthReplayFold.fold(
            listOf(
                turn(
                    1,
                    hp = listOf(
                        TruthReplayFold.HpChange(0, 9, 100),
                        TruthReplayFold.HpChange(7, 0, 100),
                        TruthReplayFold.HpChange(1, 2, 180),
                    ),
                ),
            ),
            myNames,
            oppNames,
        )
        assertEquals(180, frames[0].enemy[2].hp)
        assertTrue(frames[0].my.all { it.hp == null })
    }

    @Test
    fun `回合跳号如实保留`() {
        val frames = TruthReplayFold.fold(listOf(turn(1), turn(3), turn(7)), myNames, oppNames)
        assertEquals(listOf(1, 3, 7), frames.map { it.turn })
    }

    @Test
    fun `空载荷 - 空列表 - fold 返回空`() {
        assertTrue(TruthReplayFold.fold(null, myNames, oppNames).isEmpty())
        assertTrue(TruthReplayFold.fold(emptyList(), myNames, oppNames).isEmpty())
    }

    @Test
    fun `名字缺失时槽位名保持 null`() {
        val frames = TruthReplayFold.fold(listOf(turn(1)), myNames, oppNames)
        assertNull(frames[0].my[2].name)
    }
}
