package com.loyshowdown.core.data.model

/**
 * 性格个体值推断数据模型。
 *
 * 对齐 Flutter lib/models/nature_iv_inference.dart。
 * 描述战斗助手对敌方精灵性格/IV 的推断结果。
 * 敌方配置未知（仅选形态），通过理论极值区间反推可能的性格方向和 IV 范围。
 *
 * 推断逻辑参考：规范文档 §5.5 性格个体分析展示规则。
 * - 速度区间下限 → IV=0 + 性格减速度（0.9）
 * - 速度区间上限 → IV=60 + 性格加速度（1.2）
 * - 中间值 → 多种性格/IV 组合可能
 *
 * Phase 3 扩展：对局中观察到先手关系后可收窄区间并推断性格方向。
 *
 * @param petName 精灵名称
 * @param formName 形态名称（空字符串表示默认形态）
 * @param formUid 形态 UID
 * @param speedRange 速度理论区间（来自 speed_line.dart 的敌方版 [SpeedRange]）
 * @param possibleNatures 可能的性格候选列表（Phase 1 展示全部三种方向，Phase 3 可根据先手观察收窄）
 * @param possibleIvRange 可能的 IV 范围（0-60 内部值）
 */
data class NatureIvInference(
    val petName: String,
    val formName: String = "",
    val formUid: String = "",
    val speedRange: SpeedRange,
    val possibleNatures: List<NatureCandidate> = emptyList(),
    val possibleIvRange: IvRange = IvRange(),
)

/**
 * 性格候选。
 *
 * 对齐 Flutter lib/models/nature_iv_inference.dart 的 `NatureCandidate`。
 * 描述一种性格方向对速度的影响。
 *
 * 速度修正值对应性格系统：
 * - 0.9 = 性格减速度（-10%）
 * - 1.0 = 中性性格（无修正）
 * - 1.2 = 性格加速度（+20%）
 *
 * @param natureName 性格方向名称（如「加速度」「中性」「减速度」）
 * @param speedModifier 速度修正系数（0.9 / 1.0 / 1.2）
 * @param label 展示标签（「性格-」「中性」「性格+」）
 */
data class NatureCandidate(
    val natureName: String,
    val speedModifier: Double,
    val label: String = "",
)

/**
 * IV 范围（内部值 0-60）。
 *
 * 对齐 Flutter lib/models/nature_iv_inference.dart 的 `IvRange`。
 *
 * 洛克王国个体值系统：
 * - 玩家视角：每项属性基础加点 7-10，最多选 3 项加点
 * - 内部计算：基础加点 × 6（即 42-60）
 * - 用户视角换算：内部值 ÷ 6
 *
 * @param min IV 下限（内部值，0-60）
 * @param max IV 上限（内部值，0-60）
 */
data class IvRange(
    val min: Int = 0,
    val max: Int = 0,
) {
    /** 转为用户视角的下限（内部值 ÷ 6）。 */
    val displayMin: String
        get() = (min / 6).toString()

    /** 转为用户视角的上限（内部值 ÷ 6）。 */
    val displayMax: String
        get() = (max / 6).toString()

    /** 格式化用户视角范围文本（如 "0-10"）。 */
    val displayRange: String
        get() = "$displayMin-$displayMax"
}
