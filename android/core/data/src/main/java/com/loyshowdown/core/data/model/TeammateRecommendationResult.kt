package com.loyshowdown.core.data.model

// ═════════════════════════════════════════════════════════════════════
//  队友推荐结果值对象（纯数据，不可变）
//
//  对齐 Flutter lib/models/teammate_recommendation_result.dart。
//
//  两层结果：
//  - RecommendedPet：纯函数推荐引擎 recommendOne 的输出，只描述"推荐哪只
//    精灵形态 + 为何推荐"，不含已解析的精灵配置（配置需经 DB/网络异步解析）。
//  - TeammateRecommendationResult：UI 最终消费对象，已把推荐宠物解析为可直接
//    入槽的 PetBuild（含性格/个体值/技能），并标注技能是否来自模板兜底。
//
//  Android 端说明：Flutter 端 RecommendedPet.pet（Pet）/form（PetForm）在
//  Android 侧以单个 PetForm 承载（精灵与形态合一，Android 无独立 Pet 类），
//  build 复用 com.loyshowdown.core.data.model.PetBuild（可直接写入空槽的配置）。
// ═════════════════════════════════════════════════════════════════════

/**
 * 推荐引擎输出的候选精灵（未含已解析配置）。
 *
 * 由 recommendOne 产出，承载推荐结论与可解释信息。
 */
data class RecommendedPet(
    /** 推荐的精灵形态（Android 端精灵与形态合一，含种族值/属性/特性名）。 */
    val petForm: PetForm,
    /** 命中的缺口标签（如 ["拦截", "火抗"]），供卡片展示。 */
    val gapTags: List<String>,
    /** 推荐理由（自然语言，如"补齐拦截位，补足火属性抗性缺口"）。 */
    val reason: String,
    /** 强度梯度综合评分（0-1，越高越强）。无梯度数据时为 null。 */
    val compositeScore: Double?,
    /** 有效种族值总和（梯度缺失时的兜底排序依据）。 */
    val effectiveStats: Int,
)

/** UI 最终消费的推荐结果（已含可入槽配置）。 */
data class TeammateRecommendationResult(
    /** 可直接写入空槽的精灵配置（含性格/个体值/血脉/技能）。 */
    val build: PetBuild,
    /** 推荐理由。 */
    val reason: String,
    /** 命中的缺口标签。 */
    val gapTags: List<String>,
    /** 技能是否来自通用模板兜底（无对战/分享数据）。 */
    val skillsAreDefault: Boolean,
)
