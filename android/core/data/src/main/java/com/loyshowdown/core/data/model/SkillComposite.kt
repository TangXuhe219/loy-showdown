package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 技能综合分（ADR-462 D2/D7 · 对齐 Web `api/skillFeedback.ts::SkillCompositeFields`，
 * 8 字段同名同义，L1-012）。
 *
 * 契约（服务端 `routes/skill_feedback.rs` 下发，today 每项 / summary / submit 三处同构）：
 * - `base_score` 为 null ⇔ `defaulted=true`（缺合模分不冒充测量，L1-019）；
 * - `correction.delta` = 社区校正量（clamp ±cap），`net_weighted` = 理由加权净偏差；
 * - `composite_score` = 合模分 + 校正（UI 主数字）；
 * - `samples` = 版本内校正样本数；`score_version` / `correction_version` = 版本隔离双维；
 * - `formula_meta` = 产物元数据 + 服务端注入的 `aggregation` 聚合常数块（禁端侧硬编码，L1-018）。
 *
 * ★版本锚（D7）：`seen_version` 必须上报 [anchor]（`{score_version}:{correction_version}`），
 * 否则票只进原始净偏差 summary、不进校正样本。
 */
data class SkillCompositeFields(
    val baseScore: Double?,
    val delta: Double,
    val netWeighted: Double,
    val compositeScore: Int,
    val samples: Int,
    val defaulted: Boolean,
    val scoreVersion: String?,
    val correctionVersion: Int?,
    val formulaMeta: SkillFormulaMeta?,
) {
    /**
     * 组合版本锚（`{score_version}:{correction_version}`）；任一段缺失 → null
     * （调用方回落本地合模分 + 本地产物版本，票不进校正样本——显式降级）。
     */
    val anchor: String?
        get() {
            val sv = scoreVersion ?: return null
            val cv = correctionVersion ?: return null
            return "$sv:$cv"
        }

    companion object {
        /** 平铺 8 字段解析；`composite_score` 缺席（旧服务端）→ null（调用方走离线回退）。 */
        fun fromJsonOrNull(o: JsonObject): SkillCompositeFields? {
            val composite = o.get("composite_score")?.takeIf { !it.isJsonNull }?.asInt ?: return null
            val correction = o.get("correction")?.takeIf { it.isJsonObject && !it.isJsonNull }?.asJsonObject
            return SkillCompositeFields(
                baseScore = o.get("base_score")?.takeIf { !it.isJsonNull }?.asDouble,
                delta = correction?.get("delta")?.takeIf { !it.isJsonNull }?.asDouble ?: 0.0,
                netWeighted = correction?.get("net_weighted")?.takeIf { !it.isJsonNull }?.asDouble ?: 0.0,
                compositeScore = composite,
                samples = o.get("samples")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                defaulted = o.get("defaulted")?.takeIf { !it.isJsonNull }?.asBoolean ?: false,
                scoreVersion = o.get("score_version")?.takeIf { !it.isJsonNull }?.asString,
                correctionVersion = o.get("correction_version")?.takeIf { !it.isJsonNull }?.asInt,
                formulaMeta = o.get("formula_meta")?.takeIf { it.isJsonObject && !it.isJsonNull }
                    ?.let { SkillFormulaMeta.fromJson(it.asJsonObject) },
            )
        }
    }
}

/** 产物公式元数据（`formula_version` + `formula_meta`；服务端还会注入 aggregation 块）。 */
data class SkillFormulaMeta(
    val name: String?,
    /** 面向用户的公式名（界面优先显示；不显示内部代号）。 */
    val displayName: String?,
    val version: Int?,
    val summary: String?,
    /** 完整公式与因数解释（旧服务端缺省 → null，面板回落基础拆层）。 */
    val explain: SkillFormulaExplain?,
    /** 合模分公式常数（键名 → 数值；问号浮窗「公式常数」展示源）。 */
    val constants: Map<String, Double>,
    /** 综合分聚合口径常数（服务端注入；null = 旧服务端/缺目录）。 */
    val aggregation: SkillFormulaAggregation?,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillFormulaMeta = SkillFormulaMeta(
            name = o.get("name")?.takeIf { !it.isJsonNull }?.asString,
            displayName = o.get("display_name")?.takeIf { !it.isJsonNull }?.asString,
            version = o.get("version")?.takeIf { !it.isJsonNull }?.asInt,
            summary = o.get("summary")?.takeIf { !it.isJsonNull }?.asString,
            explain = o.get("explain")?.takeIf { it.isJsonObject && !it.isJsonNull }
                ?.let { SkillFormulaExplain.fromJson(it.asJsonObject) },
            constants = o.get("constants")?.takeIf { it.isJsonObject && !it.isJsonNull }
                ?.asJsonObject?.entrySet()
                ?.mapNotNull { (k, v) -> runCatching { v.asDouble }.getOrNull()?.let { k to it } }
                ?.toMap() ?: emptyMap(),
            aggregation = o.get("aggregation")?.takeIf { it.isJsonObject && !it.isJsonNull }
                ?.let { SkillFormulaAggregation.fromJson(it.asJsonObject) },
        )
    }
}

/** 综合分聚合常数（`skill_correction.rs` 常量单源直出；客户端只渲染，L1-018）。 */
data class SkillFormulaAggregation(
    val gain: Double,
    val cap: Double,
    val shrinkK: Double,
    val defaultBase: Double,
    val reasonWeightFullChars: Int,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillFormulaAggregation = SkillFormulaAggregation(
            gain = o.get("gain")?.takeIf { !it.isJsonNull }?.asDouble ?: 0.0,
            cap = o.get("cap")?.takeIf { !it.isJsonNull }?.asDouble ?: 0.0,
            shrinkK = o.get("shrink_k")?.takeIf { !it.isJsonNull }?.asDouble ?: 0.0,
            defaultBase = o.get("default_base")?.takeIf { !it.isJsonNull }?.asDouble ?: 0.0,
            reasonWeightFullChars = o.get("reason_weight_full_chars")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
        )
    }
}

/** 说明段（服务端 `formula_meta.explain` 的 composite/base/correction 三段）。 */
data class SkillExplainSection(
    val title: String,
    /** 可多行的公式文本（`
` 分行；客户端 pre-wrap 渲染）。 */
    val formula: String?,
    /** 逐条说明（每条一句人话）。 */
    val lines: List<String>,
    /** 公式里的「因数」逐项解释。 */
    val terms: List<SkillExplainTerm>,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillExplainSection = SkillExplainSection(
            title = o.get("title")?.takeIf { !it.isJsonNull }?.asString ?: "",
            formula = o.get("formula")?.takeIf { !it.isJsonNull }?.asString,
            lines = o.get("lines")?.takeIf { it.isJsonArray && !it.isJsonNull }
                ?.asJsonArray?.mapNotNull { e -> e.takeIf { it.isJsonPrimitive }?.asString } ?: emptyList(),
            terms = o.get("terms")?.takeIf { it.isJsonArray && !it.isJsonNull }
                ?.asJsonArray?.mapNotNull { e ->
                    e.takeIf { it.isJsonObject }?.asJsonObject?.let { t ->
                        SkillExplainTerm(
                            term = t.get("term")?.takeIf { !it.isJsonNull }?.asString ?: "",
                            detail = t.get("detail")?.takeIf { !it.isJsonNull }?.asString ?: "",
                        )
                    }
                } ?: emptyList(),
        )
    }
}

/** 因数解释（term + detail）。 */
data class SkillExplainTerm(val term: String, val detail: String)

/** 常数条目（中文名 + 数值 + 含义；服务端插值，客户端不重算）。 */
data class SkillExplainConstant(
    val key: String,
    val label: String,
    val value: Double,
    val meaning: String,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillExplainConstant = SkillExplainConstant(
            key = o.get("key")?.takeIf { !it.isJsonNull }?.asString ?: "",
            label = o.get("label")?.takeIf { !it.isJsonNull }?.asString ?: "",
            value = o.get("value")?.takeIf { !it.isJsonNull }?.asDouble ?: 0.0,
            meaning = o.get("meaning")?.takeIf { !it.isJsonNull }?.asString ?: "",
        )
    }
}

/**
 * 面向用户的完整规则说明（服务端 compose；界面上禁止显示内部代号 / ADR 编号）。
 *
 * `constants` 拆两组：校正口径常数（gain/cap/K/缺省底分/足字）+ 合模分公式常数（逐项中文含义）。
 */
data class SkillFormulaExplain(
    val composite: SkillExplainSection?,
    val base: SkillExplainSection?,
    val correction: SkillExplainSection?,
    val correctionConstants: List<SkillExplainConstant>,
    val baseConstants: List<SkillExplainConstant>,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillFormulaExplain {
            val constants = o.get("constants")?.takeIf { it.isJsonObject && !it.isJsonNull }?.asJsonObject
            fun rows(key: String): List<SkillExplainConstant> =
                constants?.get(key)?.takeIf { it.isJsonArray && !it.isJsonNull }?.asJsonArray
                    ?.mapNotNull { e -> e.takeIf { it.isJsonObject }?.let { SkillExplainConstant.fromJson(it.asJsonObject) } }
                    ?: emptyList()
            return SkillFormulaExplain(
                composite = o.get("composite")?.takeIf { it.isJsonObject && !it.isJsonNull }
                    ?.let { SkillExplainSection.fromJson(it.asJsonObject) },
                base = o.get("base")?.takeIf { it.isJsonObject && !it.isJsonNull }
                    ?.let { SkillExplainSection.fromJson(it.asJsonObject) },
                correction = o.get("correction")?.takeIf { it.isJsonObject && !it.isJsonNull }
                    ?.let { SkillExplainSection.fromJson(it.asJsonObject) },
                correctionConstants = rows("correction"),
                baseConstants = rows("base"),
            )
        }
    }
}

/**
 * 发币额度块（ADR-462 D5；today 根 / submit 响应共用；数值全服务端下发，客户端只渲染）。
 *
 * [spontaneousRemaining] = 自发入口今日剩余可发币技能数（1 → 「今天还剩 1 次奖励」，
 * 0 → 「今日奖励已满，仍可评价」）；每日题（daily）不受此上限约束。
 */
data class SkillFeedbackReward(
    val coins: Int,
    val reasonBonusCoins: Int,
    val reasonMinChars: Int,
    val spontaneousDailyLimit: Int,
    val spontaneousRemaining: Int,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillFeedbackReward = SkillFeedbackReward(
            coins = o.get("coins")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
            reasonBonusCoins = o.get("reason_bonus_coins")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
            reasonMinChars = o.get("reason_min_chars")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
            spontaneousDailyLimit = o.get("spontaneous_daily_limit")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
            spontaneousRemaining = o.get("spontaneous_remaining")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
        )
    }
}

/** 单技能 summary 响应（公开读；揭晓面/自发入口综合分数据源）。 */
data class SkillFeedbackSummaryResult(
    val summary: SkillFeedbackSummary,
    val myVerdict: String?,
    val composite: SkillCompositeFields?,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillFeedbackSummaryResult = SkillFeedbackSummaryResult(
            summary = SkillFeedbackSummary.fromJson(o.get("summary")?.asJsonObject ?: JsonObject()),
            myVerdict = o.get("my_verdict")?.takeIf { !it.isJsonNull }?.asString,
            composite = SkillCompositeFields.fromJsonOrNull(o),
        )
    }
}
