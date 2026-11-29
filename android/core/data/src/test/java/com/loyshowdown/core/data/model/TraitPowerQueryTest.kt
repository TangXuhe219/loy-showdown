package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 特性威力三通道合成 + 克制倍率合成 单元测试（B50 · ADR-315 / B50-4）。
 *
 * 跨端对齐：
 * - `merge` 镜像 Web `DamageCalculatorPage.resolveTraitDeltas`（手填非 0 优先、
 *   `determinate` 才可用、手填与自动同通道相加、`determinate=false` 三通道恒 0）；
 * - `combine` 向量对齐 Web `tests/damage-parity.test.ts::calculateTypeModifier`
 *   （一克一抗 = 1 / 双克 = 3 / 双抗 = 0.25 / 空 = 1）与
 *   `boundary-common::type_multiplier` 官方口径。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测；FFI 封装层不在 JVM 单测覆盖范围）
 */
class TraitPowerQueryTest {

    private fun result(
        determinate: Boolean,
        powerPercent: Double = 0.0,
        powerPercentDelta: Double = 0.0,
        fixedPower: Int = 0,
    ) = TraitPowerQuery.Result(
        known = true,
        determinate = determinate,
        missing = emptyList(),
        powerPercent = powerPercent,
        powerPercentDelta = powerPercentDelta,
        fixedPower = fixedPower,
    )

    // ── merge：手填优先（非 0 即覆盖，不与自动值叠加）──

    @Test
    fun manualOverrideWinsOverAuto() {
        val merged = TraitPowerQuery.merge(
            manualTraitPercent = 100,
            manualSkillPercent = 10,
            manualFixedPower = 5,
            result = result(determinate = true, powerPercent = 0.5, powerPercentDelta = 0.25, fixedPower = 15),
        )
        // 手填 100 完全覆盖引擎 +50%（不是 150）；另两通道手填与自动相加
        assertEquals(100.0, merged.traitPercent, 1e-9)
        assertEquals(35.0, merged.powerPercentDelta, 1e-9)
        assertEquals(20, merged.fixedPowerDelta)
    }

    @Test
    fun manualNegativeAlsoWins() {
        val merged = TraitPowerQuery.merge(
            manualTraitPercent = -50,
            manualSkillPercent = 0,
            manualFixedPower = 0,
            result = result(determinate = true, powerPercent = 1.0),
        )
        assertEquals(-50.0, merged.traitPercent, 1e-9)
    }

    // ── merge：引擎自动（determinate 才可用；分数 → 百分比）──

    @Test
    fun determinateAutoChannelsApply() {
        val merged = TraitPowerQuery.merge(
            manualTraitPercent = 0,
            manualSkillPercent = 0,
            manualFixedPower = 0,
            result = result(determinate = true, powerPercent = 1.0, powerPercentDelta = 0.25, fixedPower = 30),
        )
        // ADR-315 样本：热成像 powerPercent=1.0 → +100%
        assertEquals(100.0, merged.traitPercent, 1e-9)
        assertEquals(25.0, merged.powerPercentDelta, 1e-9)
        assertEquals(30, merged.fixedPowerDelta)
    }

    @Test
    fun determinateAutoZeroMeansZero() {
        val merged = TraitPowerQuery.merge(
            manualTraitPercent = 0,
            manualSkillPercent = 0,
            manualFixedPower = 0,
            result = result(determinate = true),
        )
        assertEquals(0.0, merged.traitPercent, 1e-9)
        assertEquals(0.0, merged.powerPercentDelta, 1e-9)
        assertEquals(0, merged.fixedPowerDelta)
    }

    // ── merge：不可判定（determinate=false）三通道恒 0，禁止当「不生效」消费 ──

    @Test
    fun indeterminateForcesZeroAndKeepsManualOnly() {
        val merged = TraitPowerQuery.merge(
            manualTraitPercent = 0,
            manualSkillPercent = 20,
            manualFixedPower = 10,
            result = result(determinate = false, powerPercent = 1.0, powerPercentDelta = 0.25, fixedPower = 30),
        )
        assertEquals(0.0, merged.traitPercent, 1e-9)
        assertEquals(20.0, merged.powerPercentDelta, 1e-9)
        assertEquals(10, merged.fixedPowerDelta)
    }

    @Test
    fun nullResultKeepsManualOnly() {
        val merged = TraitPowerQuery.merge(
            manualTraitPercent = 30,
            manualSkillPercent = 10,
            manualFixedPower = 5,
            result = null,
        )
        assertEquals(30.0, merged.traitPercent, 1e-9)
        assertEquals(10.0, merged.powerPercentDelta, 1e-9)
        assertEquals(5, merged.fixedPowerDelta)
    }

    // ── combine：克制加法 / 抵抗乘法（对齐 Web damage-parity 向量）──

    @Test
    fun combineAlignedWithWebParityVectors() {
        // weak + resist = (1+1) × 0.5 = 1.0（自然抵消）
        assertEquals(1.0, TypeEffectiveness.combine(2.0, 0.5), 1e-9)
        // weak + weak = 1 + 2 = 3.0（克制加法上限）
        assertEquals(3.0, TypeEffectiveness.combine(2.0, 2.0), 1e-9)
        // resist + resist = 0.5 × 0.5 = 0.25（抵抗乘法下限）
        assertEquals(0.25, TypeEffectiveness.combine(0.5, 0.5), 1e-9)
        // 单属性：克 / 抗 / 普通
        assertEquals(2.0, TypeEffectiveness.combine(2.0), 1e-9)
        assertEquals(0.5, TypeEffectiveness.combine(0.5), 1e-9)
        assertEquals(1.0, TypeEffectiveness.combine(1.0, 1.0), 1e-9)
        // 空（防守方属性未知/为空）= 1.0，对齐 boundary-common 语义
        assertEquals(1.0, TypeEffectiveness.combine(), 1e-9)
    }
}
