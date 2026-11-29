package com.loyshowdown.app.overlay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * 2026-10-31（眩晕回合合法动作 · Wait）：合法动作分组序列单测。
 *
 * 锁定三条口径：
 * 1. `wait`（引擎 `BattleAction::Wait`）独立成「等待」组——旧实现三个 `contains`
 *    判定全不命中会落到空分组标签「」；
 * 2. `wait` **不得并入技能组**（等待无技能、0 能耗空过）；
 * 3. 既有序列（共鸣 → 换人 → 技能）顺序与组合形态不回归。
 */
class LegalActionSequenceTest {
    private val waitLabel = "等待"
    private val resonanceLabel = "共鸣魔法"
    private val switchLabel = "换人"
    private val skillLabel = "技能"

    private fun seq(action: String) =
        legalActionSequenceOf(action, waitLabel, resonanceLabel, switchLabel, skillLabel)

    @Test
    fun waitIsItsOwnSingleGroup() {
        assertEquals("等待", seq("wait"))
    }

    @Test
    fun waitNeverMergedIntoSkillGroup() {
        val label = seq("wait")
        assertFalse("等待组不得含「技能」标签：$label", label.contains("技能"))
        assertFalse("等待是单一动作，不得成为组合组：$label", label.contains(" + "))
    }

    @Test
    fun existingSequencesUnchanged() {
        assertEquals("共鸣魔法", seq("resonance_only"))
        assertEquals("换人", seq("switch_pet:1"))
        assertEquals("技能", seq("use_skill:0"))
        assertEquals("共鸣魔法 + 换人", seq("switch_pet:1+resonance"))
        assertEquals("共鸣魔法 + 技能", seq("use_skill:2+resonance"))
    }
}
