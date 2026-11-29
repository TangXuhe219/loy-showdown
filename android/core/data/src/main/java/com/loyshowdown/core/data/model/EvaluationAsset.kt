package com.loyshowdown.core.data.model

import com.google.gson.JsonArray
import com.google.gson.JsonObject

/**
 * 精灵综合评价数据（对齐 Flutter PetEvaluation，只读展示核心字段）。
 *
 * 数据源：APK 内置 `assets/data/evaluation_results.json`（Android assets.srcDir 已打包整个
 * 项目 assets 目录 → 运行时路径 "data/evaluation_results.json"）。
 * 文件格式：JSON 数组，每项为 PetEvaluation.toJson() 输出（含五维评分，P3 起统一归一化 0-100）。
 *
 * 实际实现效果：
 * - 2026-08-21：仅解析展示所需字段（五维 score/value + 基本信息），turns/path 过程数据跳过
 * - 2026-10-11（ADR-096 Q1 接线）：补齐四路操作路径（物攻/魔攻 × Solo/有队友）的
 *   turns/path 过程数据、最优性格、队友结果与收益备注——Android 评价详情页自此与
 *   Web 同口径展示逐回合操作（此前 EvaluationPathView 组件已移植但数据层丢弃 turns，
 *   功能从未接通）。契约对齐 Web `RawEvalDetail`（snake_case：turn/max_damage/
 *   killed_count/path[]/skill_name/kills_after/state_note/best_nature/with_teammate/
 *   teammate_pet_name/teammate_note）；skill_name/damage 在 v2 真实对战数据缺省 → null
 *   （UI 由 state_note 承载事件文本，与 Web 同口径）。
 * - 五维：物攻/魔攻 = normalized_score（0-100）；物防/魔防 = score（0-100）；速度 = score（0-100）
 */
data class EvaluationAsset(
    val petName: String,
    val formName: String,
    val pokedexNo: Int,
    val isHighestStage: Boolean,
    val speedValue: Int,
    val speedScore: Double,
    val physicalAttackScore: Double,
    val magicAttackScore: Double,
    val physicalDurabilityScore: Double,
    val magicDurabilityScore: Double,
    val physicalAttack: EvaluationAttackDimension = EvaluationAttackDimension.EMPTY,
    val magicAttack: EvaluationAttackDimension = EvaluationAttackDimension.EMPTY,
    /** 物攻组队收益备注（如「组队收益不高于 Solo，未展示队友数据」；无则 null） */
    val physicalTeammateNote: String? = null,
    /** 魔攻组队收益备注 */
    val magicTeammateNote: String? = null,
) {
    /** 五维综合评分（均分 0-100，用于 Tier 分组）。 */
    val overallScore: Double
        get() = (physicalAttackScore + magicAttackScore + physicalDurabilityScore +
            magicDurabilityScore + speedScore) / 5.0

    /** Tier 分组（对齐 Flutter 评价排名：80/65/50/30 百分位）。 */
    val tier: String
        get() = when {
            overallScore >= 80 -> "T0"
            overallScore >= 65 -> "T1"
            overallScore >= 50 -> "T2"
            else -> "T3"
        }

    /**
     * 列表行唯一键（形态身份，2026-10-31 闪退修复）。
     *
     * **禁止用 [pokedexNo] 作列表键**：`pokedex_no` 是图鉴编号而非形态主键，同一编号下
     * 可有多条形态（实测 dex 236「圣代甜甜」9 条口味形态、dex 1「迪莫/圣光迪莫/…」5 条）。
     * 重复 key 会让 LazyColumn 在 SubcomposeLayout 抛「Key … was already used」→ 闪退。
     * 本键与 [EvaluationAssetRepository] 去重键、Web 行 key 同源（petName|formName）。
     */
    val listKey: String
        get() = "$petName|$formName"

    companion object {
        fun fromJson(json: JsonObject): EvaluationAsset = EvaluationAsset(
            petName = json.getStringOrEmpty("pet_name"),
            formName = json.getStringOrEmpty("form_name"),
            pokedexNo = json.getIntOr("pokedex_no", 0),
            isHighestStage = json.getBooleanOr("is_highest_stage", false),
            speedValue = json.getAsJsonObjectOrNull("speed")?.getIntOr("value", 0) ?: 0,
            speedScore = json.getAsJsonObjectOrNull("speed")?.getDoubleOr("score", 0.0) ?: 0.0,
            physicalAttackScore = json.getAsJsonObjectOrNull("physical_attack")
                ?.getAsJsonObjectOrNull("solo")?.getDoubleOr("normalized_score", 0.0) ?: 0.0,
            magicAttackScore = json.getAsJsonObjectOrNull("magic_attack")
                ?.getAsJsonObjectOrNull("solo")?.getDoubleOr("normalized_score", 0.0) ?: 0.0,
            physicalDurabilityScore = json.getAsJsonObjectOrNull("physical_durability")
                ?.getDoubleOr("score", 0.0) ?: 0.0,
            magicDurabilityScore = json.getAsJsonObjectOrNull("magic_durability")
                ?.getDoubleOr("score", 0.0) ?: 0.0,
            physicalAttack = parseAttackDimension(json.getAsJsonObjectOrNull("physical_attack")),
            magicAttack = parseAttackDimension(json.getAsJsonObjectOrNull("magic_attack")),
            physicalTeammateNote = json.getAsJsonObjectOrNull("physical_attack")
                ?.getStringOrNull("teammate_note")?.ifBlank { null },
            magicTeammateNote = json.getAsJsonObjectOrNull("magic_attack")
                ?.getStringOrNull("teammate_note")?.ifBlank { null },
        )

        /** 攻击维度解析（solo 得分/逐回合路径 + 可选队友结果 + 最优性格）。 */
        private fun parseAttackDimension(dim: JsonObject?): EvaluationAttackDimension {
            if (dim == null) return EvaluationAttackDimension.EMPTY
            val solo = dim.getAsJsonObjectOrNull("solo")
            val withTeammate = dim.getAsJsonObjectOrNull("with_teammate")?.let { wt ->
                EvaluationTeammateResult(
                    teammatePetName = wt.getStringOrEmpty("teammate_pet_name"),
                    finalScore = wt.getDoubleOr("final_score", 0.0),
                    turns = parseTurns(wt.getAsJsonArrayOrNull("turns")),
                )
            }
            return EvaluationAttackDimension(
                soloFinalScore = solo?.getDoubleOr("final_score", 0.0) ?: 0.0,
                soloTurns = parseTurns(solo?.getAsJsonArrayOrNull("turns")),
                bestNature = dim.getStringOrNull("best_nature")?.takeIf { it.isNotBlank() },
                withTeammate = withTeammate,
            )
        }

        /** 逐回合数组解析（缺省字段回退空口径，对齐 Web toTurnRecords）。 */
        private fun parseTurns(arr: JsonArray?): List<EvaluationTurnRecord> {
            if (arr == null) return emptyList()
            return arr.map { el ->
                val t = el.asJsonObject
                val path = t.getAsJsonArrayOrNull("path")?.map { p ->
                    val s = p.asJsonObject
                    EvaluationPathStep(
                        turn = s.getIntOr("turn", 0),
                        actor = s.getStringOrEmpty("actor"),
                        action = s.getStringOrEmpty("action"),
                        skillName = s.getStringOrNull("skill_name")?.ifBlank { null },
                        damage = s.getIntOrNull("damage"),
                        killsAfter = s.getIntOrNull("kills_after"),
                        stateNote = s.getStringOrNull("state_note")?.ifBlank { null },
                    )
                } ?: emptyList()
                EvaluationTurnRecord(
                    turn = t.getIntOr("turn", 0),
                    maxDamage = t.getIntOr("max_damage", 0),
                    killedCount = t.getIntOr("killed_count", 0),
                    path = path,
                )
            }
        }
    }
}

/** 可空整数字段（缺失/null/非原始值 → null）。 */
private fun JsonObject.getIntOrNull(key: String): Int? {
    if (!has(key) || get(key).isJsonNull || !get(key).isJsonPrimitive) return null
    return try {
        get(key).asJsonPrimitive.asInt
    } catch (_: NumberFormatException) {
        null
    }
}

/** 操作路径单步（snake_case 解析模型；actor/action 为原始字符串键，UI 层映射枚举）。 */
data class EvaluationPathStep(
    val turn: Int,
    /** 执行者键：attacker / teammate1 / teammate2 / enemy */
    val actor: String,
    /** 动作键：useSkill / switchOut / idle */
    val action: String,
    val skillName: String? = null,
    val damage: Int? = null,
    val killsAfter: Int? = null,
    val stateNote: String? = null,
)

/** 单回合累计记录（path 为累计序列，仅本回合新增步骤参与渲染）。 */
data class EvaluationTurnRecord(
    val turn: Int,
    val maxDamage: Int,
    val killedCount: Int,
    val path: List<EvaluationPathStep> = emptyList(),
)

/** 队友维度结果（teammate_pet_name + 得分 + 逐回合路径）。 */
data class EvaluationTeammateResult(
    val teammatePetName: String,
    val finalScore: Double,
    val turns: List<EvaluationTurnRecord>,
)

/** 攻击维度（物攻/魔攻通用：Solo 得分与路径 + 最优性格 + 可选队友结果）。 */
data class EvaluationAttackDimension(
    val soloFinalScore: Double = 0.0,
    val soloTurns: List<EvaluationTurnRecord> = emptyList(),
    val bestNature: String? = null,
    val withTeammate: EvaluationTeammateResult? = null,
) {
    companion object {
        val EMPTY = EvaluationAttackDimension()
    }
}
