package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 技能公式分众包校验模型（ADR-115 · 对齐 Web api/skillFeedback.ts 同名同义）。
 *
 * 契约：verdict ∈ "low"（低了）| "ok"（准）| "high"（高了）；文案唯一真相源 =
 * 服务端 verdict_labels 下发（本模块零文案映射）；净偏差 net = (high−low)*100/total
 * （−100..100 整数，total=0 为 null）。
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

/** GET today 技能题条目（题面服务端直出；公式分由客户端从本地 skill_scores.json 拼）。 */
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
        )
    }
}

/** GET today 响应。 */
data class SkillFeedbackToday(
    val quizDate: String,
    val items: List<SkillFeedbackItem>,
    val verdictLabels: List<SkillVerdictLabel>,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillFeedbackToday = SkillFeedbackToday(
            quizDate = o.get("quiz_date")?.asString ?: "",
            items = o.get("items")?.takeIf { it.isJsonArray }?.asArrayOrNull()
                ?.map { SkillFeedbackItem.fromJson(it.asJsonObject) } ?: emptyList(),
            verdictLabels = o.get("verdict_labels")?.takeIf { it.isJsonArray }?.asArrayOrNull()
                ?.map { SkillVerdictLabel.fromJson(it.asJsonObject) } ?: emptyList(),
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

/** POST submit 响应（揭晓面消费）。 */
data class SkillFeedbackSubmitResult(
    val skillId: Long,
    val myVerdict: String,
    val summary: SkillFeedbackSummary,
    val verdictLabels: List<SkillVerdictLabel>,
) {
    companion object {
        fun fromJson(o: JsonObject): SkillFeedbackSubmitResult = SkillFeedbackSubmitResult(
            skillId = o.get("skill_id")?.asLong ?: 0L,
            myVerdict = o.get("my_verdict")?.asString ?: "",
            summary = SkillFeedbackSummary.fromJson(o.get("summary")?.asJsonObject ?: JsonObject()),
            verdictLabels = o.get("verdict_labels")?.takeIf { it.isJsonArray }?.asArrayOrNull()
                ?.map { SkillVerdictLabel.fromJson(it.asJsonObject) } ?: emptyList(),
        )

        private fun com.google.gson.JsonElement.asArrayOrNull() = asJsonArray
    }
}
