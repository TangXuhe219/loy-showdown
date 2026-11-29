package com.loyshowdown.core.data.model

import org.json.JSONArray

// ═════════════════════════════════════════════════════════════════════
//  结构化效果（技能效果 / 特性效果）
//
//  背景（2026-08-25 P0 数据源闭环）：对齐 Flutter v51 skill_effects /
//  trait_effects 结构化效果表。seed_rust.db 新增两表并迁移全量数据
//  （skill_effects 18 行 / trait_effects 32 行），经 Rust FFI
//  `querySkillEffects(skillUid)` / `queryTraitEffects(traitUid)` 拉取。
//
//  效果条目结构（skill_uid / trait_uid → effect_index/label/text/types）：
//  - effectIndex：同技能/特性内效果序号（从 0 递增）
//  - effectLabel：效果标签（如"光系"、"应对"、"普通球"）
//  - effectText：效果文本（如"光系：30%魔攻"）
//  - effectTypes：效果类型列表（buff / debuff / mark / control / heal…）
//
//  消费：技能详情 / 特性详情按条目展示（对齐 Flutter SkillDetailPopup 效果条目）。
// ═════════════════════════════════════════════════════════════════════

/**
 * 技能效果条目。
 */
data class SkillEffect(
    val effectIndex: Int,
    val effectLabel: String,
    val effectText: String,
    val effectTypes: List<String> = emptyList(),
) {
    companion object {
        /** 从 UniFFI SkillEffectRow 转换（effect_types 为 JSON 数组字符串）。 */
        fun fromSkillEffectRow(row: uniffi.loy_showdown_ffi.SkillEffectRow): SkillEffect =
            SkillEffect(
                effectIndex = row.effectIndex,
                effectLabel = row.effectLabel,
                effectText = row.effectText,
                effectTypes = parseEffectTypes(row.effectTypes),
            )
    }
}

/**
 * 特性效果条目。
 */
data class TraitEffect(
    val effectIndex: Int,
    val effectLabel: String,
    val effectText: String,
    val effectTypes: List<String> = emptyList(),
) {
    companion object {
        /** 从 UniFFI TraitEffectRow 转换（effect_types 为 JSON 数组字符串）。 */
        fun fromTraitEffectRow(row: uniffi.loy_showdown_ffi.TraitEffectRow): TraitEffect =
            TraitEffect(
                effectIndex = row.effectIndex,
                effectLabel = row.effectLabel,
                effectText = row.effectText,
                effectTypes = parseEffectTypes(row.effectTypes),
            )
    }
}

/** 解析 effect_types JSON 数组字符串（如 `["buff"]` → [buff]；解析失败返回空列表）。 */
private fun parseEffectTypes(json: String): List<String> = try {
    val arr = JSONArray(json)
    (0 until arr.length()).map { arr.getString(it) }
} catch (_: Exception) {
    emptyList()
}
