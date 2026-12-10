package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 技能综合分众包校验模型（ADR-115 + ADR-462 D4/D5/D7 · 对齐 Web api/skillFeedback.ts
 * 同名同义，L1-012）。
 *
 * 契约：verdict ∈ "low"（低了）| "ok"（准）| "high"（高了）；文案唯一真相源 =
 * 服务端 verdict_labels 下发（本模块零文案映射）；净偏差 net = (high−low)*100/total
 * （−100..100 整数，total=0 为 null）。
 *
 * ADR-462 增量：每项/summary/submit 平铺综合分 8 字段（[SkillCompositeFields]）；
 * today 根带发币额度块（[SkillFeedbackReward]）；提交回发币结果与自发剩余额度。
 * ★评价对象 = 技能综合分（合模分 + 社区校正），`seen_score` 上报 compositeScore。
 */
object SkillFeedbackVerdict {
    const val LOW = "low"
    const val OK = "ok"
    const val HIGH = "high"

    fun isValid(v: String): Boolean = v == LOW || v == OK || v == HIGH
}

/** 服务端 verdict_labels 行。 */
data class SkillVerdictLabel(
    val verdict: String,
    val label: String,
    val hint: String,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillVerdictLabel = SkillVerdictLabel(
            verdict = o.get("verdict")?.asString ?: "",
            label = o.get("label")?.asString ?: "",
            hint = o.get("hint")?.asString ?: "",
        )
    }
}

/**
 * GET today 技能题条目（题面服务端直出 + 综合分 8 字段并入，ADR-462 D7）。
 *
 * [composite] = 服务端平铺的 8 字段（复合卡片主数字 / 问号浮窗 / 组合锚上报源）；
 * null = 旧服务端未下发（客户端回退本地合模分，票不进校正样本——显式降级）。
 */
data class SkillFeedbackItem(
    val slot: Int,
    val skillId: Long,
    val name: String,
    val type: String,
    val category: String,
    val power: Long?,
    val cost: Long?,
    val description: String,
    val answered: Boolean,
    val myVerdict: String?,
    val composite: SkillCompositeFields? = null,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillFeedbackItem = SkillFeedbackItem(
            slot = o.get("slot")?.asInt ?: 0,
            skillId = o.get("skill_id")?.asLong ?: 0L,
            name = o.get("name")?.asString ?: "",
            type = o.get("type")?.asString ?: "",
            category = o.get("category")?.asString ?: "",
            power = o.get("power")?.takeIf { !it.isJsonNull }?.asLong,
            cost = o.get("cost")?.takeIf { !it.isJsonNull }?.asLong,
            description = o.get("description")?.asString ?: "",
            answered = o.get("answered")?.asBoolean ?: false,
            myVerdict = o.get("my_verdict")?.takeIf { !it.isJsonNull }?.asString,
            composite = SkillCompositeFields.fromJsonOrNull(o),
        )
    }
}

/** GET today 响应（ADR-462 D3：每日 = 1 特性 + 2 技能；旧 3 槽分配日服务端原样下发 N 条）。 */
data class SkillFeedbackToday(
    val quizDate: String,
    val items: List<SkillFeedbackItem>,
    val verdictLabels: List<SkillVerdictLabel>,
    /** 发币额度块（单价 / 理由奖励 / 自发剩余额度；数值服务端下发，禁端侧硬编码）。 */
    val reward: SkillFeedbackReward? = null,
) {
    /** 待答技能题（!answered ∧ 无 my_verdict；改票重进不重复打扰）。 */
    val pendingItems: List<SkillFeedbackItem>
        get() = items.filter { !it.answered && it.myVerdict == null }

    companion object {
        fun fromJson(o: JsonObject): SkillFeedbackToday = SkillFeedbackToday(
            quizDate = o.get("quiz_date")?.asString ?: "",
            items = o.get("items")?.takeIf { it.isJsonArray }?.asArrayOrNull()
                ?.map { SkillFeedbackItem.fromJson(it.asJsonObject) } ?: emptyList(),
            verdictLabels = o.get("verdict_labels")?.takeIf { it.isJsonArray }?.asArrayOrNull()
                ?.map { SkillVerdictLabel.fromJson(it.asJsonObject) } ?: emptyList(),
            reward = o.get("reward")?.takeIf { it.isJsonObject && !it.isJsonNull }
                ?.let { SkillFeedbackReward.fromJson(it.asJsonObject) },
        )

        private fun com.google.gson.JsonElement.asArrayOrNull() = asJsonArray
    }
}

/** 三态聚合（净偏差百分整数；total=0 时 net/confidence 为 null）。 */
data class SkillFeedbackSummary(
    val low: Int,
    val ok: Int,
    val high: Int,
    val total: Int,
    val net: Int?,
    val confidence: String?,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillFeedbackSummary = SkillFeedbackSummary(
            low = o.get("low")?.asInt ?: 0,
            ok = o.get("ok")?.asInt ?: 0,
            high = o.get("high")?.asInt ?: 0,
            total = o.get("total")?.asInt ?: 0,
            net = o.get("net")?.takeIf { !it.isJsonNull }?.asInt,
            confidence = o.get("confidence")?.takeIf { !it.isJsonNull }?.asString,
        )
    }
}

/**
 * POST submit 响应（揭晓面 + 发币结果 + 综合分，ADR-462 D5/D7）。
 *
 * 发币口径：首评 `awarded`=5；首次出现 ≥[SkillFeedbackReward.reasonMinChars] 字理由
 * `reasonBonusAwarded`=5（合计 10）；改票/复评两值均 0（不重发）。
 */
data class SkillFeedbackSubmitResult(
    val skillId: Long,
    val myVerdict: String,
    val summary: SkillFeedbackSummary,
    val verdictLabels: List<SkillVerdictLabel>,
    val awarded: Int = 0,
    val reasonBonusAwarded: Int = 0,
    val balance: Long? = null,
    val firstRating: Boolean = false,
    /** 自发入口今日剩余可发币技能数（提交后刷新；每日题不消费该额度）。 */
    val spontaneousRemaining: Int? = null,
    val composite: SkillCompositeFields? = null,
) {
    /** 本次合计发币（toast 展示量：5 / 10；0 = 改票不弹币 toast）。 */
    val totalCoins: Int
        get() = awarded + reasonBonusAwarded

    companion object {
        fun fromJson(o: JsonObject): SkillFeedbackSubmitResult = SkillFeedbackSubmitResult(
            skillId = o.get("skill_id")?.asLong ?: 0L,
            myVerdict = o.get("my_verdict")?.asString ?: "",
            summary = SkillFeedbackSummary.fromJson(o.get("summary")?.asJsonObject ?: JsonObject()),
            verdictLabels = o.get("verdict_labels")?.takeIf { it.isJsonArray }?.asArrayOrNull()
                ?.map { SkillVerdictLabel.fromJson(it.asJsonObject) } ?: emptyList(),
            awarded = o.get("awarded")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
            reasonBonusAwarded = o.get("reason_bonus_awarded")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
            balance = o.get("balance")?.takeIf { !it.isJsonNull }?.asLong,
            firstRating = o.get("first_rating")?.takeIf { !it.isJsonNull }?.asBoolean ?: false,
            spontaneousRemaining = o.get("spontaneous_remaining")?.takeIf { !it.isJsonNull }?.asInt,
            composite = SkillCompositeFields.fromJsonOrNull(o),
        )

        private fun com.google.gson.JsonElement.asArrayOrNull() = asJsonArray
    }
}
