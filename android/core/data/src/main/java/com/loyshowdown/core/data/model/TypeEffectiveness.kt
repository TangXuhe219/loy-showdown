package com.loyshowdown.core.data.model

/**
 * 属性克制倍率合成（B50-4：对齐 `boundary-common::type_multiplier` 单点语义）。
 *
 * 语义 = 官方 / Dart 参考端 `TypeChart.multiplierAgainst`（用户 2026-09-25 拍板）：
 * - 克制**加法**叠加：1 + 1.0 × weak 数（双属性双克制 = 3.0 上限）；
 * - 抵抗**乘法**叠加：× 0.5 ^ resist 数（双抗 = 0.25 下限）；
 * - 一克一抗 = (1+1) × 0.5 = 1.0（自然抵消）。
 *
 * 历史 Bug：伤害计算器 `buildContext` 曾用 `maxOf(主, 副)`——双属性一克一抗时
 * 差 2×（2026-11-08 ADR-315 §7.3 收敛项）。测试向量对齐 Web
 * `damage-parity.test.ts` 的 `calculateTypeModifier` 断言。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
object TypeEffectiveness {

    /**
     * 把「攻击属性对防守方每个属性的单点倍率」（2.0 克制 / 0.5 抵抗 / 1.0 普通）
     * 合成为最终克制倍率。空列表（防守方属性未知/为空）= 1.0，对齐 Rust 语义。
     */
    fun combine(vararg singleMultipliers: Double): Double {
        var weak = 0
        var resist = 0
        for (m in singleMultipliers) {
            if (m > 1.0) weak++ else if (m < 1.0) resist++
        }
        return (1.0 + weak) * Math.pow(0.5, resist.toDouble())
    }
}
