package com.loyshowdown.core.data.model

/**
 * 对局记录数据模型（对齐 Flutter lib/models/battle_record.dart）。
 *
 * [SpeedCalibration]：对局中观察到先手关系后，收窄敌方精灵的速度区间，
 * 供 BattleRecordEngineController 记录速度校准历史使用。
 *
 * 历史说明：旧「手动记录模式」的 BattleRecordAction / RecordedBattleTurn
 * 已随 Flutter BattleRecordController 一并移除（页面已重构为引擎集成模式）。
 * Flutter 源模型无 JSON 解析，故本模型亦无 fromJson。
 *
 * 纯数据模型，不依赖 battle_core / Drift / Riverpod / UI。
 */
data class SpeedCalibration(
    /** 敌方精灵形态索引（0-5）。 */
    val enemyFormIdx: Int,
    /** 校准后的速度下限。 */
    val minSpeed: Int,
    /** 校准后的速度上限。 */
    val maxSpeed: Int,
    /** 校准原因（如"我方先手→敌方速度≤120"）。 */
    val reason: String,
)
