package com.loyshowdown.core.data.model

import java.util.Locale

/**
 * 评分规则公式提案（ADR-462 D6 · 后端 `POST /data-proposals/formula` 的客户端侧纯函数）。
 *
 * 职责：
 * - 提案类型常量（与服务端 `FORMULA_PROPOSAL_TYPES` 同名同义）；
 * - 目标常数候选 = **服务端下发键集合**（`formula_meta.constants` / `formula_meta.aggregation`），
 *   客户端禁止自造键（L1-018）；当前值文本也由服务端数值格式化而来；
 * - 提交前置校验（锚 / 目标 / 建议值 / 理由 / 证据均非空）——与服务端必填口径一致。
 *
 * 纯函数无 IO / 无 Android 依赖，可 JVM 直测（L2-004）。
 */
data class SkillProposalTarget(
    /** 目标常数键（skill_formula ← 产物 constants 键；aggregation_formula ← 聚合口径键）。 */
    val key: String,
    /** 当前值文本（服务端下发数值格式化；只读展示与上报 current_value）。 */
    val currentValue: String,
)

object SkillFormulaProposal {

    /** 合模分公式常数提案（服务端 target_type）。 */
    const val TYPE_SKILL = "skill_formula"

    /** 综合分聚合口径提案（服务端 target_type）。 */
    const val TYPE_AGGREGATION = "aggregation_formula"

    /** 聚合口径键（与 `skills_correction::aggregation_json` 同名同序）。 */
    val AGGREGATION_KEYS: List<String> =
        listOf("gain", "cap", "shrink_k", "default_base", "reason_weight_full_chars")

    /**
     * 目标常数候选（按服务端下发键集合构造；无对应 meta → 空列表 = 不可提交，
     * 调用方应隐藏入口——不凭空造键）。
     */
    fun targets(composite: SkillCompositeFields, type: String): List<SkillProposalTarget> {
        val meta = composite.formulaMeta ?: return emptyList()
        return when (type) {
            TYPE_SKILL -> meta.constants.entries
                .sortedBy { it.key }
                .map { SkillProposalTarget(it.key, formatScoreValue(it.value)) }

            TYPE_AGGREGATION -> {
                val agg = meta.aggregation ?: return emptyList()
                AGGREGATION_KEYS.mapNotNull { key ->
                    val value = when (key) {
                        "gain" -> agg.gain
                        "cap" -> agg.cap
                        "shrink_k" -> agg.shrinkK
                        "default_base" -> agg.defaultBase
                        "reason_weight_full_chars" -> agg.reasonWeightFullChars.toDouble()
                        else -> return@mapNotNull null
                    }
                    SkillProposalTarget(key, formatScoreValue(value))
                }
            }

            else -> emptyList()
        }
    }

    /** 提交前置校验（与服务端必填五元组一致；anchor = 组合锚）。 */
    fun canSubmit(
        anchor: String?,
        target: String,
        proposedValue: String,
        reason: String,
        evidence: String,
    ): Boolean = anchor != null &&
        target.isNotBlank() &&
        proposedValue.isNotBlank() &&
        reason.isNotBlank() &&
        evidence.isNotBlank()

    /** 提案请求体（Map 形态供 Retrofit `JsonObject` 组装；键名 = 服务端契约）。 */
    fun payload(
        type: String,
        anchor: String,
        target: String,
        currentValue: String,
        proposedValue: String,
        reason: String,
        evidence: String,
    ): Map<String, String> = mapOf(
        "proposal_type" to type,
        "anchor" to anchor,
        "target" to target,
        "current_value" to currentValue,
        "proposed_value" to proposedValue,
        "reason" to reason,
        "evidence" to evidence,
    )
}

/** 数值展示：整数不带小数，浮点保留两位去尾零（0.15 / 8 / 20）。 */
fun formatScoreValue(v: Double): String =
    if (v == v.toLong().toDouble()) {
        v.toLong().toString()
    } else {
        String.format(Locale.US, "%.2f", v).trimEnd('0').trimEnd('.')
    }

/** 带符号校正量（+1.5 / -0.8 / 0）。 */
fun formatScoreDelta(v: Double): String {
    val rounded = Math.round(v * 100.0) / 100.0
    return if (rounded > 0) "+${formatScoreValue(rounded)}" else formatScoreValue(rounded)
}
