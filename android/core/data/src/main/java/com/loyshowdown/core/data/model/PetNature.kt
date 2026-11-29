package com.loyshowdown.core.data.model

/**
 * 属性类型枚举。
 *
 * 对齐 Flutter damage_core 的 `StatType`（属性无增项时对应「中性性格」）。
 */
enum class StatType {
    /** 生命。 */
    hp,

    /** 物理攻击。 */
    attack,

    /** 魔法攻击。 */
    magicAttack,

    /** 物理防御。 */
    defense,

    /** 魔法防御。 */
    magicDefense,

    /** 速度。 */
    speed,
}

/**
 * 性格修正：提升一项属性 20%，降低一项属性 10%。
 *
 * 对齐 Flutter damage_core 的 `NatureModifier`。
 * 两端同时为 null 表示中性性格（无修正）。
 *
 * @param increasedStat 提升的属性（null = 无）
 * @param decreasedStat 降低的属性（null = 无）
 */
data class NatureModifier(
    val increasedStat: StatType? = null,
    val decreasedStat: StatType? = null,
)

/**
 * 一个可选性格：显示名 + 对应的属性修正。
 *
 * 对齐 Flutter lib/models/pet_nature.dart 的 `NatureOption`。
 *
 * @param name 显示名（如「胆小 速度+ 物攻-」，与 damage-core `parse_nature_modifier` 格式一致）
 * @param modifier 属性修正
 */
data class NatureOption(
    val name: String,
    val modifier: NatureModifier,
)

/**
 * 全部性格目录，下拉框按这个顺序展示。
 *
 * 对齐 Flutter lib/models/pet_nature.dart 顶层常量 `natureOptions`。
 * 与 Android `GameConstants.NATURE_OPTIONS`（30 个名字字符串）顺序完全一致。
 *
 * 业务规则：不存在「无性格」的精灵，所有性格均带增减项。
 */
val natureOptions: List<NatureOption> = listOf(
    NatureOption("聪明 魔攻+ 物攻-", NatureModifier(StatType.magicAttack, StatType.attack)),
    NatureOption("专注 魔攻+ 物防-", NatureModifier(StatType.magicAttack, StatType.defense)),
    NatureOption("偏执 魔攻+ 魔防-", NatureModifier(StatType.magicAttack, StatType.magicDefense)),
    NatureOption("冷静 魔攻+ 速度-", NatureModifier(StatType.magicAttack, StatType.speed)),
    NatureOption("理性 魔攻+ 生命-", NatureModifier(StatType.magicAttack, StatType.hp)),
    NatureOption("固执 物攻+ 魔攻-", NatureModifier(StatType.attack, StatType.magicAttack)),
    NatureOption("大胆 物攻+ 物防-", NatureModifier(StatType.attack, StatType.defense)),
    NatureOption("调皮 物攻+ 魔防-", NatureModifier(StatType.attack, StatType.magicDefense)),
    NatureOption("勇敢 物攻+ 速度-", NatureModifier(StatType.attack, StatType.speed)),
    NatureOption("逞强 物攻+ 生命-", NatureModifier(StatType.attack, StatType.hp)),
    NatureOption("警惕 魔防+ 物攻-", NatureModifier(StatType.magicDefense, StatType.attack)),
    NatureOption("害羞 魔防+ 魔攻-", NatureModifier(StatType.magicDefense, StatType.magicAttack)),
    NatureOption("温顺 魔防+ 物防-", NatureModifier(StatType.magicDefense, StatType.defense)),
    NatureOption("慎重 魔防+ 速度-", NatureModifier(StatType.magicDefense, StatType.speed)),
    NatureOption("焦虑 魔防+ 生命-", NatureModifier(StatType.magicDefense, StatType.hp)),
    NatureOption("稳重 物防+ 物攻-", NatureModifier(StatType.defense, StatType.attack)),
    NatureOption("天真 物防+ 魔攻-", NatureModifier(StatType.defense, StatType.magicAttack)),
    NatureOption("悠闲 物防+ 速度-", NatureModifier(StatType.defense, StatType.speed)),
    NatureOption("懒散 物防+ 魔防-", NatureModifier(StatType.defense, StatType.magicDefense)),
    NatureOption("坦率 物防+ 生命-", NatureModifier(StatType.defense, StatType.hp)),
    NatureOption("胆小 速度+ 物攻-", NatureModifier(StatType.speed, StatType.attack)),
    NatureOption("开朗 速度+ 魔攻-", NatureModifier(StatType.speed, StatType.magicAttack)),
    NatureOption("急躁 速度+ 物防-", NatureModifier(StatType.speed, StatType.defense)),
    NatureOption("莽撞 速度+ 魔防-", NatureModifier(StatType.speed, StatType.magicDefense)),
    NatureOption("热情 速度+ 生命-", NatureModifier(StatType.speed, StatType.hp)),
    NatureOption("沉默 生命+ 物攻-", NatureModifier(StatType.hp, StatType.attack)),
    NatureOption("平和 生命+ 魔攻-", NatureModifier(StatType.hp, StatType.magicAttack)),
    NatureOption("忧郁 生命+ 物防-", NatureModifier(StatType.hp, StatType.defense)),
    NatureOption("粗心 生命+ 魔防-", NatureModifier(StatType.hp, StatType.magicDefense)),
    NatureOption("踏实 生命+ 速度-", NatureModifier(StatType.hp, StatType.speed)),
)
