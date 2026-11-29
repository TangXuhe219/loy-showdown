package com.loyshowdown.core.data.model

// ═════════════════════════════════════════════════════════════════════
//  洛克王国技能传动机制模型 — 纯数据模型，无副作用
//
//  对齐 Flutter lib/models/transmission.dart。
//
//  传动是洛克王国 PVP 中的核心机制之一：
//  - 带有「传动X」的技能在回合开始前向下移动 X 个位置
//  - 相邻的传动技能视为一个整体块进行移动
//  - 传动块只能与传动值为 0 的技能交换位置
//  - 传动值是技能的固有属性，**每回合重置为初始值**；
//    位置跨回合滚动继承（与 battle_core TransmissionCalculator 语义一致）
//  - 精灵特性可能给特定位置的技能额外增加传动次数
//
//  参考：https://rocopvp.tzrain.wiki/transmission
// ═════════════════════════════════════════════════════════════════════

/** 传动模拟中的单个技能槽位。 */
data class TransmissionSlot(
    /** 技能名称（空字符串表示空槽位）。 */
    val skillName: String,
    /** 传动值（0 = 无传动，1/2/3 = 传动次数）。 */
    val transmission: Int,
) {
    /** 是否有传动效果。 */
    val hasTransmission: Boolean get() = transmission > 0

    fun copyWith(skillName: String? = null, transmission: Int? = null): TransmissionSlot =
        TransmissionSlot(
            skillName = skillName ?: this.skillName,
            transmission = transmission ?: this.transmission,
        )

    /** 传动值减 1 后的新槽位（传动值已为 0 时保持 0）。 */
    val decremented: TransmissionSlot
        get() = TransmissionSlot(
            skillName = skillName,
            transmission = if (transmission > 0) transmission - 1 else 0,
        )
}

/** 某一时刻的传动状态（4 个技能槽位的快照）。 */
data class TransmissionState(
    /** 4 个技能槽位（索引 0 = 1 号位，索引 3 = 4 号位）。 */
    val slots: List<TransmissionSlot>,
    /** 状态描述（如"初始状态"、"第1轮传动后"）。 */
    val description: String = "",
) {
    /** 是否所有传动值都为 0（传动结束）。 */
    val isComplete: Boolean get() = slots.all { it.transmission == 0 }

    /** 获取所有传动值列表。 */
    val transmissionValues: List<Int> get() = slots.map { it.transmission }

    /** 获取所有技能名列表。 */
    val skillNames: List<String> get() = slots.map { it.skillName }

    fun copyWith(slots: List<TransmissionSlot>? = null, description: String? = null): TransmissionState =
        TransmissionState(
            slots = slots ?: this.slots,
            description = description ?: this.description,
        )
}

/**
 * 完整传动模拟结果（按自然回合组织）。
 *
 * 回合语义（与战斗引擎 TransmissionCalculator 一致）：
 * 每个自然回合开始时传动值重置为初始值，然后完整执行一次传动
 * （传动块反复下移直到所有值消耗完毕）；位置滚动继承上一回合结果。
 */
data class TransmissionResult(
    /** 初始状态（第 1 回合传动前，传动值为技能初始值）。 */
    val initialState: TransmissionState,
    /** 每个自然回合传动完成后的状态（索引 0 = 第 1 回合）。 */
    val roundStates: List<TransmissionState>,
    /** 最后一次发生位置变化的回合编号（从 1 开始；0 = 所有回合位置均未变化）。 */
    val lastChangedRound: Int,
)
