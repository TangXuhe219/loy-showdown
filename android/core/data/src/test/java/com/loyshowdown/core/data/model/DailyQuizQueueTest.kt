package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 每日评价队列阶段机单测（ADR-462 D3 · 与 Web `tests/skill-composite-help.test.ts`
 * 同锚点，L1-016 三端同语义回归锚）：
 * 1. 两类都无题 → null（整窗不出现）；
 * 2. 仅特性 / 仅技能 / 两类都有 → 阶段判定；
 * 3. 旧 3 槽分配日按 N 条通用推进不越界。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class DailyQuizQueueTest {

    @Test
    fun initialNullWhenNoQuestion() {
        assertNull(DailyQuizQueue.initial(traitPending = false, skillCount = 0))
    }

    @Test
    fun initialTraitFirst() {
        assertEquals(DailyQuizPhase.Trait, DailyQuizQueue.initial(traitPending = true, skillCount = 0))
        assertEquals(DailyQuizPhase.Trait, DailyQuizQueue.initial(traitPending = true, skillCount = 2))
    }

    @Test
    fun initialSkillWhenOnlySkills() {
        // ADR-462 D3：撤销 ADR-413「无特性题 → 整窗不出现」——仅技能有题也弹。
        assertEquals(DailyQuizPhase.Skill(0), DailyQuizQueue.initial(traitPending = false, skillCount = 2))
    }

    @Test
    fun afterTraitGoesToFirstSkillOrDone() {
        assertEquals(DailyQuizPhase.Skill(0), DailyQuizQueue.afterTrait(2))
        assertEquals(DailyQuizPhase.Done, DailyQuizQueue.afterTrait(0))
    }

    @Test
    fun afterRevealAdvancesOrFinishes() {
        assertEquals(DailyQuizPhase.Skill(1), DailyQuizQueue.afterReveal(0, 2))
        assertEquals(DailyQuizPhase.Done, DailyQuizQueue.afterReveal(1, 2))
    }

    @Test
    fun legacyThreeSlotsAdvanceWithoutOverflow() {
        assertEquals(DailyQuizPhase.Skill(1), DailyQuizQueue.afterReveal(0, 3))
        assertEquals(DailyQuizPhase.Skill(2), DailyQuizQueue.afterReveal(1, 3))
        assertEquals(DailyQuizPhase.Done, DailyQuizQueue.afterReveal(2, 3))
    }

    @Test
    fun afterSkillSubmitMovesToRevealWithSameIndex() {
        val result = SkillFeedbackSubmitResult(
            skillId = 1,
            myVerdict = "ok",
            summary = SkillFeedbackSummary(0, 1, 0, 1, 0, "low"),
            verdictLabels = emptyList(),
        )
        val phase = DailyQuizQueue.afterSkillSubmit(1, result)
        assertEquals(1, (phase as DailyQuizPhase.Reveal).index)
    }
}
