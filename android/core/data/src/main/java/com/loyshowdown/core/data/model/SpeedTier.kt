package com.loyshowdown.core.data.model

/**
 * 速度区间分级模型。
 *
 * 对齐 Flutter lib/models/speed_tier.dart。
 * 速度线排行按形态数等分为 5 个区间（高速/中高速/中速/中低速/低速），
 * 每个区间包含若干速度分组（[SpeedGroup]）。
 *
 * 分箱规则（用户确认 2026-07-26）：
 * - 按形态数等分（总形态数 / 5 = 每区间目标形态数）
 * - 同速度分组不可拆分（同一 [SpeedGroup] 的所有形态必须在同一区间）
 * - 分组按速度降序排列，从高速区间开始填充
 * - 最后一区间可能略少（因同速度不可拆分导致前区间超出目标）
 */

/**
 * 速度区间等级（5 级，从高到低）。
 *
 * 对齐 Flutter lib/models/speed_tier.dart 的 `SpeedTierLevel`。
 *
 * @param label UI 显示名称
 * @param order 区间排序序号（0 = 最快，4 = 最慢）；使用 order 而非 ordinal，避免与枚举声明顺序耦合
 */
enum class SpeedTierLevel(val label: String, val order: Int) {
    /** 高速（最快的一档）。 */
    high("高速", 0),

    /** 中高速。 */
    midHigh("中高速", 1),

    /** 中速。 */
    mid("中速", 2),

    /** 中低速。 */
    midLow("中低速", 3),

    /** 低速（最慢的一档）。 */
    low("低速", 4);

    companion object {
        /** 区间总数。 */
        const val COUNT = 5
    }
}

/**
 * 速度区间（包含若干速度分组）。
 *
 * 对齐 Flutter lib/models/speed_tier.dart 的 `SpeedTier`。
 *
 * @param level 区间等级
 * @param groups 该区间包含的速度分组列表（按速度降序）
 * @param speedRange 该区间的速度范围（最小值 ~ 最大值）
 * @param formCount 该区间包含的形态总数
 */
data class SpeedTier(
    val level: SpeedTierLevel,
    val groups: List<SpeedGroup> = emptyList(),
    val speedRange: SpeedTierRange = SpeedTierRange(),
    val formCount: Int = 0,
)

/**
 * 速度范围（最小值 ~ 最大值）。
 *
 * 对齐 Flutter lib/models/speed_tier.dart 的 `SpeedRange`。
 *
 * 移植说明：speed_line.dart 中存在同名 `SpeedRange`（敌方精灵理论速度区间，字段不同），
 * Kotlin 端为避免同名冲突，本类更名为 [SpeedTierRange]。
 *
 * @param min 最低速度值
 * @param max 最高速度值
 */
data class SpeedTierRange(
    val min: Int = 0,
    val max: Int = 0,
) {
    /** 速度范围是否为空（无形态）。 */
    val isEmpty: Boolean
        get() = min == 0 && max == 0

    override fun toString(): String = "$min~$max"
}
