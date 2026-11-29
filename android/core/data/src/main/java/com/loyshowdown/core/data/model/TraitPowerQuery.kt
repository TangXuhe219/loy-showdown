package com.loyshowdown.core.data.model

import org.json.JSONObject
import uniffi.loy_showdown_ffi.traitPowerPreview

/**
 * 特性威力查询（ADR-315：引擎单点，禁止本端另建静态表——历史形态 =
 * 已删除的 `TraitPowerResolver.kt` 双源）。
 *
 * 本层只组 JSON 入参 + 解析出参（L1-003 / L1-018）：
 * - 请求 = Rust `TraitPowerQuery` 的 camelCase JSON（`traitName` 必填，其余按调用方
 *   **确实知道**的上下文补齐；`Option` 字段省略 = 未知，依赖它的特性判为不可判定，
 *   不猜，L1-019）；
 * - 响应 = `TraitPowerResult`：三通道分离（`powerPercent` 特性威力% /
 *   `powerPercentDelta` 技能威力% / `fixedPower` 固定威力），`determinate=false` 时
 *   三通道恒 0，**禁止**当作「特性不生效」。
 *
 * 消费方：DamageCalcViewModel（计算器逐技能查询）、MatchupAnalyzer（对位分析，
 * 2026-11-08 用户拍板同批收敛）。
 */
object TraitPowerQuery {

    /** 引擎返回的判定态 + 三通道（与 Rust `TraitPowerResult` 契约一致）。 */
    data class Result(
        /** 特性是否在引擎注册表中（false = 未收录，不代表「无加成」）。 */
        val known: Boolean,
        /** 上下文是否足以判定；false 时三通道恒 0。 */
        val determinate: Boolean,
        /** 缺失的上下文字段（camelCase，或 "unsupported"；供 UI 引导补条件）。 */
        val missing: List<String>,
        /** 特性威力% 通道（`Trait::get_power_modifier`；1.0 = +100%）。 */
        val powerPercent: Double,
        /** 技能威力% 通道（`Trait::get_power_percent_delta`；0.25 = +25%）。 */
        val powerPercentDelta: Double,
        /** 固定威力通道（`Trait::get_fixed_power_modifier`）。 */
        val fixedPower: Int,
    )

    /**
     * 三通道合成：手填优先（非 0 即覆盖）→ 引擎自动（`determinate` 才可用）→ 0。
     *
     * 手动覆盖的语义是「我知道这一手实际加多少」，恒生效且**不**与自动值叠加
     * （对齐 Web `resolveTraitDeltas`，跨端同向量）。
     *
     * @param manualTraitPercent 手填特性威力%（0 = 未手填）
     * @param manualSkillPercent 手填技能威力%（与自动 `powerPercentDelta` 同通道相加）
     * @param manualFixedPower 手填固定威力（与自动 `fixedPower` 同通道相加）
     */
    data class Merged(
        /** 特性威力实际计入（百分比单位，如 100.0 = +100%）。 */
        val traitPercent: Double,
        /** 技能威力通道合计（百分比单位，含手填 + 自动）。 */
        val powerPercentDelta: Double,
        /** 固定威力通道合计（含手填 + 自动）。 */
        val fixedPowerDelta: Int,
    )

    /** 三通道合成（纯函数，可单测）。 */
    fun merge(
        manualTraitPercent: Int,
        manualSkillPercent: Int,
        manualFixedPower: Int,
        result: Result?,
    ): Merged {
        val autoUsable = result != null && result.determinate
        val traitPercent = if (manualTraitPercent != 0) {
            manualTraitPercent.toDouble()
        } else if (autoUsable) {
            result!!.powerPercent * 100.0
        } else {
            0.0
        }
        return Merged(
            traitPercent = traitPercent,
            powerPercentDelta = manualSkillPercent + (if (autoUsable) result!!.powerPercentDelta * 100.0 else 0.0),
            fixedPowerDelta = manualFixedPower + (if (autoUsable) result!!.fixedPower else 0),
        )
    }

    /**
     * 调 FFI `trait_power_preview`（JSON in / JSON out）。
     *
     * **无 Kotlin 兜底**：特性条件是多分支规则，本端再实现一份必然与引擎漂移。
     * 引擎错误 / 解析异常一律返回 `null`，由调用方转「手动填写」——这是
     * L1-018 / L1-019 要求的有声降级。
     */
    fun query(requestJson: String): Result? = try {
        val out = JSONObject(traitPowerPreview(requestJson))
        if (out.has("error")) {
            null
        } else {
            Result(
                known = out.getBoolean("known"),
                determinate = out.getBoolean("determinate"),
                missing = out.optJSONArray("missing")?.let { arr ->
                    (0 until arr.length()).map { arr.getString(it) }
                } ?: emptyList(),
                powerPercent = out.getDouble("powerPercent"),
                powerPercentDelta = out.getDouble("powerPercentDelta"),
                fixedPower = out.getInt("fixedPower"),
            )
        }
    } catch (e: Exception) {
        null
    }
}
