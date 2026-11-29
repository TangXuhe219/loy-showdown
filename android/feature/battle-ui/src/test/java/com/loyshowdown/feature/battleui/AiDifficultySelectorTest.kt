package com.loyshowdown.feature.battleui

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * AiDifficultySelector 单测（P0-5 · L2-004 纯逻辑脱离平台单测）。
 * 用例对齐 Flutter LocalAiDifficultySelector 语义（device_tier_mapping + 胜率升降档）。
 */
class AiDifficultySelectorTest {

    // ── 设备分级（核数代理）──

    @Test
    fun `deviceBaseGrade maps cores to tiers`() {
        assertEquals("Free", AiDifficultySelector.deviceBaseGrade(1))
        assertEquals("Free", AiDifficultySelector.deviceBaseGrade(3))
        assertEquals("Standard", AiDifficultySelector.deviceBaseGrade(4))
        assertEquals("Standard", AiDifficultySelector.deviceBaseGrade(7))
        assertEquals("Elite", AiDifficultySelector.deviceBaseGrade(8))
        assertEquals("Elite", AiDifficultySelector.deviceBaseGrade(16))
    }

    // ── 样本不足保持基准 ──

    @Test
    fun `insufficient sample keeps device grade`() {
        // 4 场 < minSample 5：即便全败也不降档
        assertEquals("Standard", AiDifficultySelector.selectGrade("Standard", 4, 0))
        // 0 场（全新玩家）
        assertEquals("Standard", AiDifficultySelector.selectGrade("Standard", 0, 0))
        assertEquals("Free", AiDifficultySelector.selectGrade("Free", 3, 3))
    }

    // ── 降档（胜率 < 0.55）──

    @Test
    fun `low win rate downgrades`() {
        // 10 场 4 胜 = 0.40 < 0.55 → Standard 降 Free
        assertEquals("Free", AiDifficultySelector.selectGrade("Standard", 10, 4))
        // 5 场 2 胜 = 0.40 → Free 保持 Free（下限）
        assertEquals("Free", AiDifficultySelector.selectGrade("Free", 5, 2))
        // 恰好 0.55（5.5 场 11 胜 20 场=0.55）不降（< 0.55 才降）
        assertEquals("Standard", AiDifficultySelector.selectGrade("Standard", 20, 11))
    }

    // ── 升档（胜率 > 0.70）──

    @Test
    fun `high win rate upgrades`() {
        // 10 场 8 胜 = 0.80 > 0.70 → Free 升 Standard
        assertEquals("Standard", AiDifficultySelector.selectGrade("Free", 10, 8))
        // Standard 不升 Elite（master 档不参与动态）
        assertEquals("Standard", AiDifficultySelector.selectGrade("Standard", 10, 9))
        // 恰好 0.70（10 场 7 胜）不升（> 0.70 才升）
        assertEquals("Free", AiDifficultySelector.selectGrade("Free", 10, 7))
    }

    // ── 区间内保持基准 ──

    @Test
    fun `mid win rate keeps device grade`() {
        // 0.6 ∈ [0.55, 0.70]
        assertEquals("Standard", AiDifficultySelector.selectGrade("Standard", 10, 6))
    }

    // ── Elite 不参与动态调整 ──

    @Test
    fun `elite never auto adjusts`() {
        assertEquals("Elite", AiDifficultySelector.selectGrade("Elite", 10, 2))
        assertEquals("Elite", AiDifficultySelector.selectGrade("Elite", 10, 9))
        assertEquals("Elite", AiDifficultySelector.selectGrade("Elite", 0, 0))
    }
}
