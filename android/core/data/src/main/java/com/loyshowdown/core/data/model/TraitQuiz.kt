package com.loyshowdown.core.data.model

import com.google.gson.JsonObject
import com.google.gson.annotations.SerializedName

/**
 * 特性评级共创「每日一问」模型（ADR-075）。
 *
 * 契约（对齐 Web `web-app/src/api/traitQuiz.ts`，字段 snake_case 与服务端 routes/trait_quiz.rs 同名同义）：
 * - 档位契约 = 整数 tier 5~1（5=夯 4=顶级 3=人上人 2=NPC 1=拉完了）；
 * - **展示文案单一真相源 = 服务端 tier_labels 下发**，本文件不做任何档位文案映射（L1-012）；
 * - [TraitRepPet.formName] 可为空串（展示时只出 pet_name）；
 * - [TraitQuizToday.trait.description] 可能含 `<desc_id=N>名词</>` 术语标记（UI 用 TermRichText 渲染）。
 *
 * ✅ 符合 L1-012（跨语言契约 record 同名同义）、L1-016（文案单点下发）
 */

/** 服务端 tier_labels 行（tier + 玩家文案 + 排序 hint，全部服务端下发）。 */
data class TraitTierLabel(
    val tier: Int,
    val label: String,
    val hint: String,
) {
    companion object {
        fun fromJson(obj: JsonObject): TraitTierLabel = TraitTierLabel(
            tier = obj.getIntOr("tier", 0),
            label = obj.getStringOrEmpty("label"),
            hint = obj.getStringOrEmpty("hint"),
        )
    }
}

/** 代表精灵（服务端只回 pokedex_no/pet_name/form_name；头像由本地 PetHeadImage 映射链解析）。 */
data class TraitRepPet(
    val pokedexNo: Int,
    val petName: String,
    /** 形态名可为空串（空 = 展示只出 pet_name，遵循 CORR-RECOG-004 同图形态留空口径）。 */
    val formName: String,
) {
    companion object {
        fun fromJson(obj: JsonObject): TraitRepPet = TraitRepPet(
            pokedexNo = obj.getIntOr("pokedex_no", 0),
            petName = obj.getStringOrEmpty("pet_name"),
            formName = obj.getStringOrEmpty("form_name"),
        )
    }
}

/** GET /social/trait-quiz/today 响应。 */
data class TraitQuizToday(
    val quizDate: String,
    /** 当日题目（null = 服务端无可用题，如题库为空；不弹窗）。 */
    val trait: TraitQuizTodayTrait?,
    val tierLabels: List<TraitTierLabel>,
    /** 当日是否已答（唯一「已完成」依据，客户端不写本地已答标记）。 */
    val answered: Boolean,
    val myTier: Int?,
    val rewardCoins: Int,
) {
    data class TraitQuizTodayTrait(
        val name: String,
        val description: String,
        val totalVotes: Int,
        val representativePet: TraitRepPet?,
    )

    companion object {
        fun fromJson(obj: JsonObject): TraitQuizToday = TraitQuizToday(
            quizDate = obj.getStringOrEmpty("quiz_date"),
            trait = obj.getAsJsonObjectOrNull("trait")?.let { parseTrait(it) },
            tierLabels = obj.getAsJsonArrayOrNull("tier_labels")
                ?.mapNotNull { if (it.isJsonObject) TraitTierLabel.fromJson(it.asJsonObject) else null }
                ?: emptyList(),
            answered = obj.getBooleanOr("answered", false),
            myTier = obj.getIntOrNull("my_tier"),
            rewardCoins = obj.getIntOr("reward_coins", 0),
        )

        private fun parseTrait(obj: JsonObject): TraitQuizTodayTrait = TraitQuizTodayTrait(
            name = obj.getStringOrEmpty("name"),
            description = obj.getStringOrEmpty("description"),
            totalVotes = obj.getIntOr("total_votes", 0),
            representativePet = obj.getAsJsonObjectOrNull("representative_pet")?.let { TraitRepPet.fromJson(it) },
        )
    }
}

/** 五档分布（tier(1..5) → 票数；JSON 对象键为字符串）。 */
fun JsonObject.parseTierDistribution(): Map<Int, Int> {
    val result = mutableMapOf<Int, Int>()
    for ((key, value) in entrySet()) {
        val tier = key.toIntOrNull() ?: continue
        val count = runCatching { value.asInt }.getOrDefault(0)
        result[tier] = count
    }
    return result
}

/** 可空整数安全读取（SharedLineup.kt 公共 helper 未提供可空 int 档，本文件内私有补充）。 */
private fun JsonObject.getIntOrNull(key: String): Int? =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asInt }.getOrNull() else null

/** GET /social/trait-ratings 行。 */
data class TraitRatingRow(
    val traitName: String,
    val description: String,
    val representativePet: TraitRepPet?,
    /** 盲评揭晓（AD-16）：未投票/票待复评时服务端不下发分布与主流档（防锚定干扰选项）。 */
    val resultsHidden: Boolean,
    /** tier → 票数（缺档视为 0，消费方用 getValueOrZero；揭晓前为空表）。 */
    val distribution: Map<Int, Int>,
    val totalVotes: Int,
    /** 主流档（无票为 null，UI 不渲染徽标；揭晓前恒 null）。 */
    val consensusTier: Int?,
    /** 聚合 v2 百分制共识分（ADR-111；**不门控**，列表排序/图鉴雷达消费面；无票/旧服务端为 null）。 */
    val consensusScore: Int?,
    /** 聚合 v2 置信度（low/medium/high；无票为 null）。 */
    val confidence: String?,
    /** 我的评级（登录态服务端自动回填；匿名恒 null）。 */
    val myTier: Int?,
    /** 爆料特性（B4-4 契约补齐：瓦片「爆」角标；无字段=非爆料）。 */
    val isSpoiler: Boolean,
    /** 爆料特性服务端图标链（null = 走本地 TraitAssetMap 链）。 */
    val spoilerIconUrl: String?,
    /** 最近改评时间（复评 pending 语义用）。 */
    val changedAt: String?,
    /** 复评待定（服务端投票过期边缘票；true 时结果保持隐藏待复评）。 */
    val needsRecheck: Boolean,
) {
    /** 取某档票数（缺档回 0）。 */
    fun votesOf(tier: Int): Int = distribution[tier] ?: 0

    companion object {
        fun fromJson(obj: JsonObject): TraitRatingRow = TraitRatingRow(
            traitName = obj.getStringOrEmpty("trait_name"),
            description = obj.getStringOrEmpty("description"),
            representativePet = obj.getAsJsonObjectOrNull("representative_pet")?.let { TraitRepPet.fromJson(it) },
            resultsHidden = obj.getBooleanOr("results_hidden", false),
            distribution = obj.getAsJsonObjectOrNull("distribution")?.parseTierDistribution() ?: emptyMap(),
            totalVotes = obj.getIntOr("total_votes", 0),
            consensusTier = obj.getIntOrNull("consensus_tier"),
            consensusScore = obj.getIntOrNull("consensus_score"),
            confidence = obj.getStringOrNull("confidence"),
            myTier = obj.getIntOrNull("my_tier"),
            isSpoiler = obj.getBooleanOr("is_spoiler", false),
            spoilerIconUrl = obj.getStringOrNull("spoiler_icon_url"),
            changedAt = obj.getStringOrNull("changed_at"),
            needsRecheck = obj.getBooleanOr("needs_recheck", false),
        )
    }
}

/** GET /social/trait-ratings 响应（tier_labels + 全量行）。 */
data class TraitRatingsList(
    val tierLabels: List<TraitTierLabel>,
    val ratings: List<TraitRatingRow>,
) {
    companion object {
        fun fromJson(obj: JsonObject): TraitRatingsList = TraitRatingsList(
            tierLabels = obj.getAsJsonArrayOrNull("tier_labels")
                ?.mapNotNull { if (it.isJsonObject) TraitTierLabel.fromJson(it.asJsonObject) else null }
                ?: emptyList(),
            ratings = obj.getAsJsonArrayOrNull("ratings")
                ?.mapNotNull { if (it.isJsonObject) TraitRatingRow.fromJson(it.asJsonObject) else null }
                ?: emptyList(),
        )
    }
}

/**
 * GET /social/trait-ratings/{traitName} 详情（图鉴特性行评级引导消费面，ADR-408 AD-2）。
 *
 * 与 [TraitDimScore]（仅共识分三字段）的区别：这里同时承载**当前用户的评级**与
 * 服务端档位文案，供图鉴详情「我的评级：X / 给这个特性评级」三分支渲染。
 * 字段口径：
 * - [score]：聚合 v2 共识分（不门控；无票 / 旧服务端为 null）——直接沿用 [TraitDimScore]；
 * - [myTier]：登录态服务端回填的我的评级（匿名 / 未评 null）；
 * - [tierLabels]：档位展示文案（服务端 `tier_labels` 下发，**客户端禁自造**，L1-012）。
 */
data class TraitRatingDetail(
    val score: TraitDimScore?,
    val myTier: Int?,
    val tierLabels: List<TraitTierLabel>,
)

/** POST answer / PUT rating 共享返回（改票时 awarded 缺省 = 不发币）。 */
data class TraitRateResult(
    /** 首答发币数（0/缺省 = 改票或复评，不发币）。 */
    @SerializedName("awarded") val awarded: Int,
    val balance: Int?,
    val traitName: String,
    val myTier: Int,
    /** 盲评揭晓（AD-16）：PUT 刚投完即揭晓；边缘过期票仍 true。 */
    val resultsHidden: Boolean,
    val distribution: Map<Int, Int>,
    val totalVotes: Int,
    val consensusTier: Int?,
    /** B4-4 契约补齐：改票后就地刷新共识分/置信度（服务端 put_rating 已下发，此前漏解析）。 */
    val consensusScore: Int? = null,
    val confidence: String? = null,
) {
    companion object {
        fun fromJson(obj: JsonObject): TraitRateResult = TraitRateResult(
            awarded = obj.getIntOr("awarded", 0),
            balance = obj.getIntOrNull("balance"),
            traitName = obj.getStringOrEmpty("trait_name"),
            myTier = obj.getIntOr("my_tier", 0),
            resultsHidden = obj.getBooleanOr("results_hidden", false),
            distribution = obj.getAsJsonObjectOrNull("distribution")?.parseTierDistribution() ?: emptyMap(),
            totalVotes = obj.getIntOr("total_votes", 0),
            consensusTier = obj.getIntOrNull("consensus_tier"),
            consensusScore = obj.getIntOrNull("consensus_score"),
            confidence = obj.getStringOrNull("confidence"),
        )
    }
}
