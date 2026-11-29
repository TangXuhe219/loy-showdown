package com.loyshowdown.core.data.model

/**
 * 性格 IV 推断器 —— 纯 Kotlin 移植（对齐 Flutter lib/application/nature_iv_inferencer.dart）。
 *
 * 无状态纯逻辑类，由 ViewModel 层调用。
 * 基于敌方速度理论区间，反推可能的性格方向和 IV 范围。
 *
 * 实际实现效果（对齐 Flutter）：
 * - Phase 1：敌方配置完全未知，展示全部三种性格方向（加速/中性/减速），IV 范围 0-60
 * - 速度修正系数：0.9 = 减速度 / 1.0 = 中性 / 1.2 = 加速度
 *
 * ✅ 纯计算，无 IO/UI 依赖（模型层合规）
 */
object NatureIvInferencer {

    /** 三种性格候选（Phase 1 全展示）。 */
    private val possibleNatures = listOf(
        NatureCandidate(natureName = "加速度", speedModifier = 1.2, label = "性格+"),
        NatureCandidate(natureName = "中性", speedModifier = 1.0, label = "中性"),
        NatureCandidate(natureName = "减速度", speedModifier = 0.9, label = "性格-"),
    )

    /** 推断单只敌方精灵的性格和 IV 范围。 */
    fun infer(form: PetForm, speedRange: SpeedRange): NatureIvInference = NatureIvInference(
        petName = form.petName,
        formName = form.formName ?: "",
        formUid = form.id,
        speedRange = speedRange,
        possibleNatures = possibleNatures,
        possibleIvRange = IvRange(min = 0, max = 60),
    )

    /** 批量推断敌方阵容的性格 IV（[enemyForms] 与 [speedRanges] 按索引一一对应）。 */
    fun inferAll(enemyForms: List<PetForm>, speedRanges: List<SpeedRange>): List<NatureIvInference> =
        enemyForms.mapIndexedNotNull { i, form ->
            val range = speedRanges.getOrNull(i) ?: return@mapIndexedNotNull null
            infer(form, range)
        }
}
