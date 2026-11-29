package com.loyshowdown.core.data.model

/**
 * 对位分析数据模型（对齐 Flutter lib/models/matchup.dart + MatchupAnalyzer）。
 *
 * 实际实现效果（2026-08-22 Android v1）：
 * - [MatchupMode]：理想 / 实战 双模式（对齐 Flutter MatchupMode 枚举）。
 *   实战模式 v1 暂无真实阵容数据源，计算与理想模式同源（对齐 Flutter「数据不足自动降级通用模板」），
 *   后续接入服务端常见配置后拆分。
 * - [PositionalRelationship]：Check / Counter / 均势 三组五态（subject 视角）。
 * - [MatchupResult]：单对对位结果（B 防守 A 的 Check/Counter 判定，命名沿用联攻理论视角）。
 * - [MatchupSummary]：当前精灵相对全图鉴的分组结果（劣势/优势/均势）。
 */
enum class MatchupMode(val label: String) {
    IDEAL("理想"),
    COMMON_BUILD("实战"),
}

/**
 * 带配置对位计算用的单侧配置（B4-3 实战模式，对齐 Web MatchupBuild）。
 *
 * 来源三层兜底（对齐 Web analyzeRealMatchups）：服务端 share 快照聚合 >
 * wiki 培养参考（众数性格/天分 top-3/携带率 top-4）> 服务端 template 兜底。
 */
data class MatchupBuild(
    /** null = 中性性格（服务端配置双 null / wiki 无性格提示；全修正系数 1.0）。 */
    val nature: MatchupAnalyzer.Nature? = null,
    val natureName: String? = null,
    val iv: MatchupAnalyzer.Iv,
    val skills: List<Skill> = emptyList(),
)

/**
 * 实战模式敌方配装数据源口径（对齐 Web RealMatchupEnemySource）：
 * SERVER=服务端 share 全命中；WIKI=服务端整体不可用全走 wiki；MIXED=部分形态被 wiki 顶替。
 */
enum class RealMatchupEnemySource { SERVER, WIKI, MIXED }

/**
 * 对位关系（subject = 当前精灵视角）。
 *
 * 强度排序（用于同形态去重：选关系最强的形态）：
 * counter(5) > check(4) > neutral(3) > checkedBy(2) > counteredBy(1)
 */
enum class PositionalRelationship {
    COUNTER,
    CHECK,
    NEUTRAL,
    CHECKED_BY,
    COUNTERED_BY,
}

/**
 * 单对对位结果。
 *
 * @param defender 评估方 B（当前精灵）
 * @param attacker 被评估方 A（已在场精灵）
 * @param relationship B 对 A 的关系
 * @param defenderBestSkillName B→A 最佳攻击技能名
 * @param defenderToAttackerDamage B→A 最佳伤害
 * @param defenderToAttackerDamagePercent B→A 伤害占 A 最大 HP 百分比
 * @param defenderKoHits B 击杀 A 所需回合数（null = 无攻击技能/无法击杀）
 * @param attackerBestSkillName A→B 最佳攻击技能名
 * @param attackerToDefenderDamage A→B 最佳伤害
 * @param attackerToDefenderDamagePercent A→B 伤害占 B 最大 HP 百分比
 * @param attackerKoHits A 击杀 B 所需回合数
 * @param defenderSpeed B 速度（速度判定专用配置）
 * @param attackerSpeed A 速度
 * @param defenderIsFaster B 是否先手
 * @param defenderHpAfterSwitchIn B 后手换入吃 A 一击后的剩余 HP
 * @param defenderHpPercentAfterSwitchIn 换入后剩余 HP 百分比
 */
data class MatchupResult(
    val defender: PetForm,
    val attacker: PetForm,
    val relationship: PositionalRelationship,
    val defenderBestSkillName: String,
    val defenderToAttackerDamage: Int,
    val defenderToAttackerDamagePercent: Double,
    val defenderKoHits: Int?,
    val attackerBestSkillName: String,
    val attackerToDefenderDamage: Int,
    val attackerToDefenderDamagePercent: Double,
    val attackerKoHits: Int?,
    val defenderSpeed: Int,
    val attackerSpeed: Int,
    val defenderIsFaster: Boolean,
    val defenderHpAfterSwitchIn: Int,
    val defenderHpPercentAfterSwitchIn: Double,
)

/**
 * 对位分析汇总（当前精灵 vs 全图鉴）。
 *
 * @param subject 当前精灵形态
 * @param predators 劣势列表（能 Check/Counter 当前精灵的精灵，即当前精灵的天敌）
 * @param preys 优势列表（当前精灵能 Check/Counter 的精灵，即当前精灵的猎物）
 * @param neutrals 均势列表（互相无法保证击杀）
 * @param errorMessage 计算异常信息（null = 成功）
 */
data class MatchupSummary(
    val subject: PetForm,
    val predators: List<MatchupResult>,
    val preys: List<MatchupResult>,
    val neutrals: List<MatchupResult>,
    val errorMessage: String? = null,
) {
    /** 是否为空结果（无任何分组数据）。 */
    val hasData: Boolean
        get() = predators.isNotEmpty() || preys.isNotEmpty() || neutrals.isNotEmpty()
}
