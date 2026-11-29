package com.loyshowdown.core.data.model

import com.google.gson.JsonElement
import com.google.gson.JsonObject

/**
 * 精灵六维评级数据模型（ADR-111 §2 契约消费端，与 Web data/petDimensionScores.ts 同名同义）。
 *
 * 数据源：APK assets `seed_data/pet_dimension_scores.json` + `seed_data/skill_scores.json`
 * （Rust Core pet_rating_gen 生成产物；公式五维本地离线，特性维走服务端聚合不在本模型内）。
 *
 * 契约要点：
 * - 五维百分制 0-100（全形态百分位自校准）；
 * - 形态主键 = form_uid（与 Web 一致）；
 * - 技能评分主键 = skills.json id。
 */
data class PetDimensionScores(
    val formUid: String,
    val petName: String,
    val formName: String,
    val output: Int,
    val durability: Int,
    val speed: Int,
    val typeScore: Int,
    val skill: Int,
    val skillCoverage: Int,
    /** 综合总分（公式五维加权归一，特性维缺席；ADR-111 §4.4。-1 = 旧产物缺字段）。 */
    val composite: Double,
) {
    companion object {
        /** 宽松解析（蛇形键 → 驼峰；缺字段兜底 0，与 Web fromRaw 同语义）。 */
        fun fromJson(o: JsonObject): PetDimensionScores? {
            val formUid = o.get("form_uid")?.takeIf { !it.isJsonNull }?.asString ?: return null
            val dims = o.getAsJsonObject("dims") ?: JsonObject()
            val detail = o.getAsJsonObject("detail") ?: JsonObject()
            return PetDimensionScores(
                formUid = formUid,
                petName = o.get("pet_name")?.takeIf { !it.isJsonNull }?.asString ?: "",
                formName = o.get("form_name")?.takeIf { !it.isJsonNull }?.asString ?: "",
                output = dims.get("output")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                durability = dims.get("durability")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                speed = dims.get("speed")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                typeScore = dims.get("type")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                skill = dims.get("skill")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                skillCoverage = detail.get("skill_coverage")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                composite = dims.get("composite")?.takeIf { !it.isJsonNull }?.asDouble ?: -1.0,
            )
        }
    }
}

/**
 * 综合总分权重（产物根 `composite_weights`；Rust pet_rating 常数表单源直出，
 * 目标端禁止硬编码 L1-018。null = 产物缺字段 → 综合排序回落五维 composite）。
 */
data class CompositeWeights(
    val output: Double,
    val durability: Double,
    val speed: Double,
    val type: Double,
    val skill: Double,
    val trait: Double,
) {
    companion object {
        /** 六键齐全才返回（缺任一键 = 旧产物，返回 null 走兜底）。 */
        fun fromJson(o: JsonObject?): CompositeWeights? {
            if (o == null) return null
            fun key(k: String): Double? = o.get(k)?.takeIf { !it.isJsonNull }?.asDouble
            return CompositeWeights(
                output = key("output") ?: return null,
                durability = key("durability") ?: return null,
                speed = key("speed") ?: return null,
                type = key("type") ?: return null,
                skill = key("skill") ?: return null,
                trait = key("trait") ?: return null,
            )
        }
    }
}

/**
 * 六维综合总分（ADR-111 §4.4；Rust `pet_rating::composite_score` / Web
 * `compositeScoreOf` 镜像，L1-016 三端同语义）：
 * 百分位加权、权重按非空维归一——特性分缺席（无票/置信度 low）→ 五维归一，
 * 禁止以 0 补位（与雷达灰态同一逻辑）。返回一位小数。
 */
object CompositeScore {
    fun of(dims: PetDimensionScores, traitScore: Int?, w: CompositeWeights): Double {
        var sum = w.output * dims.output +
            w.durability * dims.durability +
            w.speed * dims.speed +
            w.type * dims.typeScore +
            w.skill * dims.skill
        var weight = w.output + w.durability + w.speed + w.type + w.skill
        if (traitScore != null) {
            sum += w.trait * traitScore
            weight += w.trait
        }
        return kotlin.math.round(sum / weight * 10.0) / 10.0
    }

    /** 综合档位（锚点 78/60/40/22，对齐 Web compositeTierOf / 社区评级 scoreToTier）。 */
    fun tier(score: Double): String = when {
        score >= 78.0 -> "S"
        score >= 60.0 -> "A"
        score >= 40.0 -> "B"
        score >= 22.0 -> "C"
        else -> "D"
    }
}

/** 技能分支分（应对成功/失败、明/暗；2026-10-25 用户拍板双分展示）。 */
data class SkillScoreVariant(
    val utility: Double,
    val score: Int,
    /** 同能耗白板锚合模比（1.00 = 标准模型）。 */
    val templateRatio: Double?,
)

data class SkillScoreVariants(
    val counterFail: SkillScoreVariant? = null,
    val counterSuccess: SkillScoreVariant? = null,
    val light: SkillScoreVariant? = null,
    val dark: SkillScoreVariant? = null,
)

/** 全技能评分行（技能 Tab 角标；ADR-111 技能原子化评分体系可见面）。 */
data class SkillScore(
    val id: Long,
    val name: String,
    val score: Int,
    /** 合模比 = 效用 ÷ 同能耗真白板锚（1.00 = 标准模型；null = 无锚）。 */
    val templateRatio: Double? = null,
    val anchorUtility: Double? = null,
    val variants: SkillScoreVariants = SkillScoreVariants(),
) {
    companion object {
        private fun parseVariant(el: JsonElement?): SkillScoreVariant? {
            val o = el?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
            val score = o.get("score")?.takeIf { !it.isJsonNull }?.asInt ?: return null
            val utility = o.get("utility")?.takeIf { !it.isJsonNull }?.asDouble ?: return null
            return SkillScoreVariant(
                utility = utility,
                score = score,
                templateRatio = o.get("template_ratio")?.takeIf { !it.isJsonNull }?.asDouble,
            )
        }

        fun fromJson(o: JsonObject): SkillScore? {
            val id = o.get("id")?.takeIf { !it.isJsonNull }?.asLong ?: return null
            val variants = o.get("variants")?.takeIf { it.isJsonObject }?.asJsonObject
            return SkillScore(
                id = id,
                name = o.get("name")?.takeIf { !it.isJsonNull }?.asString ?: "",
                score = o.get("score")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                templateRatio = o.get("template_ratio")?.takeIf { !it.isJsonNull }?.asDouble,
                anchorUtility = o.get("anchor_utility")?.takeIf { !it.isJsonNull }?.asDouble,
                variants = SkillScoreVariants(
                    counterFail = parseVariant(variants?.get("counter_fail")),
                    counterSuccess = parseVariant(variants?.get("counter_success")),
                    light = parseVariant(variants?.get("light")),
                    dark = parseVariant(variants?.get("dark")),
                ),
            )
        }
    }
}

/** 特性社区聚合分（服务端 GET /social/trait-ratings/{name} 子集；consensusScore null = 灰态）。 */
data class TraitDimScore(
    val consensusScore: Int,
    val votes: Int,
    val confidence: String?,
)

/** 评级分档（≥75 强势 / 45~74 中位 / <45 短板；与 Web ratingTierOf 同语义）。 */
enum class RatingTier {
    STRONG,
    MID,
    WEAK;

    companion object {
        fun of(score: Int): RatingTier = when {
            score >= 75 -> STRONG
            score >= 45 -> MID
            else -> WEAK
        }
    }
}
