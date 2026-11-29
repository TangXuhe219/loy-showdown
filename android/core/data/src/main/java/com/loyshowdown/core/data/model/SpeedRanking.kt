package com.loyshowdown.core.data.model

/**
 * 速度线排行相关数据模型。
 *
 * 对齐 Flutter lib/models/speed_ranking.dart。
 * 从 speed_ranking_page 迁移至 models 层，使 Provider 层可返回这些类型而不反向依赖 Page 层（保持分层架构）。
 *
 * 移植说明：Flutter 端 `SpeedEntry` 持有 `Pet` 对象，Android 端无 Pet 类，以 [petName] 字符串替代；
 * 形态引用使用同包 [PetForm]。`SpeedFilterConfig` 为 Dart record typedef（依赖 ElementType / PetFeatureFilter，
 * 未在本批移植范围内），故不移植。
 */

/**
 * 速度线查看模式（用户确认 2026-07-26）。
 *
 * 对齐 Flutter lib/models/speed_ranking.dart 的 `SpeedViewMode`。
 *
 * @param label UI 显示名称
 */
enum class SpeedViewMode(val label: String) {
    /** 基础速度（性格+IV 计算值，不含特性加成）。 */
    basic("基础速度"),

    /** 含特性加成（基础速度 + 特性速度加成，展示最大理论值）。 */
    withTraitBonus("含特性加成"),
}

/**
 * 一条速度线排行记录（精灵 + 形态 + 计算后的速度数值）。
 *
 * 对齐 Flutter lib/models/speed_ranking.dart 的 `SpeedEntry`。
 *
 * 2026-07-26 扩展：支持特性速度加成展示。
 * - [speed]：最终展示用速度值（基础速度 or 基础+特性加成，取决于查看模式）
 * - [baseSpeed]：基础速度（性格+IV 计算值，不含特性加成）
 * - [traitBonusSpeed]：特性速度加成值（null = 无特性加成）
 * - [traitBonusDescription]：特性加成描述（如「电血脉+100」）
 *
 * @param petName 所属精灵名称（用于名称、图鉴号、导航跳转）
 * @param form 参与排行的具体形态（不同形态速度种族值可能不同）
 * @param speed 计算后的速度数值（展示用，取决于查看模式）
 * @param baseSpeed 基础速度（性格+IV 计算值，不含特性加成）；basic 模式下等于 [speed]，可为 null（向后兼容）
 * @param traitBonusSpeed 特性速度加成值（null = 无特性加成）
 * @param traitBonusDescription 特性加成描述（如「电血脉+100」「特性+50×2」），无特性加成时为空字符串
 */
data class SpeedEntry(
    val petName: String,
    val form: PetForm,
    val speed: Int,
    val baseSpeed: Int? = null,
    val traitBonusSpeed: Int? = null,
    val traitBonusDescription: String = "",
    /**
     * 该形态拥有的「清印记」标记方向集合（可为多个叠加，见 [MarkClearType]）。
     * 由 ViewModel 依据 [MarkClearCatalog]（形态→技能/特性命中）预计算注入，UI 仅渲染。
     * 空集合 = 该形态无清印记能力，不显示标记。
     */
    val markClearTypes: Set<MarkClearType> = emptySet(),
) {
    /** 是否有特性加成。 */
    val hasTraitBonus: Boolean
        get() = traitBonusSpeed != null && traitBonusSpeed > 0
}

/**
 * 速度分组：相同速度值的形态集合。
 *
 * 对齐 Flutter lib/models/speed_ranking.dart 的 `SpeedGroup`。
 *
 * @param speed 该分组的速度数值
 * @param entries 该速度下的所有形态条目
 * @param startRank 该分组在全局排行中的起始排名（从 1 开始）
 */
data class SpeedGroup(
    val speed: Int,
    val entries: List<SpeedEntry> = emptyList(),
    val startRank: Int = 1,
)
