package com.loyshowdown.core.data.model

/**
 * 速度对比（速度线定位 + 两两对比）数据模型。
 *
 * 需求（2026-09-13 用户确认口径）：
 * - 搜索某精灵后，在「满速速度线」上呈现其位置（视觉呈现 + 名次 + 超速 / 被超速数量）。
 * - 定位浮窗内可调：性格三档（加速 / 中性 / 减速，默认加速）+ 速度个体（用户视角 0/7/8/9/10，默认 10，
 *   0 = 未加个体）+ 速度加成（固定值与百分比**各自独立可填、同时生效**，步进 10，允许负值，
 *   范围 -999~999，默认均为 0），改动实时反映到速度线上的实际位置，并自动滚动定位到该速度段。
 * - 两两对比：两只精灵各自配置性格 + 个体 + 加成，判定谁更快、差多少。
 *
 * 跨端对齐：字段与语义对齐 Web `src/core/speedCompareCore.ts`（同一需求的三端实现）。
 * 移植差异：Web 侧以「家族 PetFamily + 形态 PetFormEntry」二元结构表达，Android 无家族概念，
 * 形态 [PetForm] 即唯一载体（家族语义由 `familyId` 字段承载，见 SpeedRankingViewModel.chainKey）。
 *
 * 速度加成口径：**用户自填的推演参数**（推演增 / 减益后的速度线位置），**不是游戏规则值** ——
 * 故以数据层纯函数实现、**不经 Rust Core 引擎**，属 L1-018 的有意例外（2026-09-13 用户确认）；
 * 叠加顺序为「先算配置速度（性格 + 个体），再**先固定值、后百分比**」，满速参照轴恒不含加成。
 *
 * ✅ 符合 L1-001（纯数据层，无 UI / 平台依赖）、L1-012（跨端契约字段同名同义）
 */

/**
 * 速度对比的性格档位（三档，2026-09-13 用户确认）。
 *
 * 语义对齐 Rust damage-core `parse_nature_modifier` 的「仅速度项」修正：
 * 加速 = 速度 +20%；中性 = 速度无修正；减速 = 速度 -10%。
 * 档位 → 性格名的映射见 [SpeedCompareAnalyzer.natureName]（复用 GameConstants.NATURE_OPTIONS 条目）。
 */
enum class SpeedNatureLevel {
    /** 加速（速度 +20%）。 */
    Up,

    /** 中性（速度无修正）。 */
    Neutral,

    /** 减速（速度 -10%）。 */
    Down,
}

/** 默认性格档位：加速（2026-09-13 用户确认）。 */
val DEFAULT_SPEED_NATURE_LEVEL: SpeedNatureLevel = SpeedNatureLevel.Up

/** 默认速度个体（用户视角 10 = 满个体，2026-09-13 用户确认）。 */
const val DEFAULT_SPEED_IV: Int = 10

/**
 * 速度线专用个体档位（用户视角；内部存储 ×6）。
 *
 * 含 `0`（未加个体，内部值 0）—— 速度线语境下「不加个体」是常见推演场景（2026-09-13 用户需求）。
 * ⚠️ 与 [com.loyshowdown.core.data.constants.GameConstants.IV_USER_OPTIONS]（阵容编辑 / 伤害计算器用，
 * 7/8/9/10）**不同**，勿混用；速度线 UI 一律消费本常量。
 */
val SPEED_IV_USER_OPTIONS: List<Int> = listOf(0, 7, 8, 9, 10)

/**
 * 速度加成输入（用户推演参数：**固定值与百分比相互独立、可同时生效**；允许负值，用于推演减益场景）。
 *
 * @param flat 固定值加成（直接加到配置速度上）
 * @param percent 百分比数值（以「先加固定值后的速度」为基准，`10` 表示 +10%）
 */
data class SpeedBonus(
    val flat: Int = 0,
    val percent: Int = 0,
)

/** 速度加成步进（用户确认：10 为一个单位，+/- 按钮每次进退 10）。 */
const val SPEED_BONUS_STEP: Int = 10

/** 速度加成合法下界（允许负值）。 */
const val SPEED_BONUS_MIN: Int = -999

/** 速度加成合法上界。 */
const val SPEED_BONUS_MAX: Int = 999

/** 默认速度加成：固定值 0 且百分比 0（无加成）。 */
val DEFAULT_SPEED_BONUS: SpeedBonus = SpeedBonus()

/**
 * 满速参照轴上的单个形态点位（速度降序排列）。
 *
 * @param form 参与参照的形态
 * @param fullSpeed 满速基准值（性格加速 + 速度个体 60），与速度线排行口径一致
 */
data class SpeedReferencePoint(
    val form: PetForm,
    val fullSpeed: Int,
)

/**
 * 速度线定位结果（被定位精灵相对满速参照轴的位置）。
 *
 * @param speed 被定位精灵的配置速度
 * @param total 参照轴形态总数
 * @param outspeedCount 被我方超速（速度严格低于我方）的形态数
 * @param outspeededByCount 超速我方（速度严格高于我方）的形态数
 * @param sameSpeedCount 与我方同速的形态数
 * @param rank 速度降序名次（并列同速取并列首名 = outspeededByCount + 1）
 * @param percentile 超越百分比（0-100，越高越快）
 * @param scaleMin 速度轴标尺下界（含两端留白）
 * @param scaleMax 速度轴标尺上界（含两端留白）
 * @param justFaster 最接近且快于我方的形态（被其超速；从近到远，最多 [SpeedCompareAnalyzer.NEIGHBOR_LIMIT] 条）
 * @param justSlower 最接近且慢于我方的形态（被我方超速；从近到远，最多 [SpeedCompareAnalyzer.NEIGHBOR_LIMIT] 条）
 */
data class SpeedLocation(
    val speed: Int,
    val total: Int,
    val outspeedCount: Int,
    val outspeededByCount: Int,
    val sameSpeedCount: Int,
    val rank: Int,
    val percentile: Int,
    val scaleMin: Int,
    val scaleMax: Int,
    val justFaster: List<SpeedReferencePoint> = emptyList(),
    val justSlower: List<SpeedReferencePoint> = emptyList(),
)

/**
 * 定位标记在分级列表中的落位（页面「全量速度线 + 定位标记」用）。
 *
 * 跨端对齐 Web `speedCompareCore.ts` 的 `SpeedMarkerSlot`。
 *
 * @param tierIndex 目标区间下标（`tiers` 数组下标，顺序 = [SpeedTierLevel] 由高到低）
 * @param groupIndex 该区间 `groups` 数组中的插入下标（= 区间分组数表示追加到区间末尾）
 */
data class SpeedMarkerSlot(
    val tierIndex: Int,
    val groupIndex: Int,
)

/** 对比任意一侧的输入（形态 + 性格档位 + 速度个体 + 速度加成）。 */
data class SpeedSideInput(
    val form: PetForm,
    val natureLevel: SpeedNatureLevel,
    val ivUserView: Int,
    /** 速度加成（用户推演参数，默认 [DEFAULT_SPEED_BONUS]）。 */
    val bonus: SpeedBonus = DEFAULT_SPEED_BONUS,
)

/** 对比任意一侧的解析结果（含算得的速度值）。 */
data class SpeedSideResult(
    val form: PetForm,
    val natureLevel: SpeedNatureLevel,
    val ivUserView: Int,
    /** 配置速度（性格 + 个体）叠加加成后的推演最终速度。 */
    val speed: Int,
    /** 速度加成（用户推演参数，默认 [DEFAULT_SPEED_BONUS]）。 */
    val bonus: SpeedBonus = DEFAULT_SPEED_BONUS,
)

/** 两两对比的更快方（同速为 [Tie]）。 */
enum class SpeedCompareWinner {
    /** A 侧更快。 */
    A,

    /** B 侧更快。 */
    B,

    /** 同速。 */
    Tie,
}

/**
 * 两两对比结果。
 *
 * @param diff 双方速度差的绝对值
 * @param faster 更快的一方
 */
data class SpeedCompareResult(
    val a: SpeedSideResult,
    val b: SpeedSideResult,
    val diff: Int,
    val faster: SpeedCompareWinner,
)
