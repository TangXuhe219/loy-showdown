package com.loyshowdown.core.data.model

// ═════════════════════════════════════════════════════════════════════
//  精灵定位标签体系（4 类独立标签）— 纯数据模型，无副作用
//
//  对齐 Flutter lib/models/pet_position.dart。
//
//  依据《洛克王国世界中的精灵定位.md》术语权威文档（用户确认 2026-07-29）
//  标签分为 4 类相互独立的体系，一只精灵可同时携带多类标签：
//  - 第一类「主定位」：PetPosition（5 个，加权打分取 top 2）
//  - 第二类「联攻联防」：TeamRole（2 个，精灵级标签，需队伍上下文判定）
//  - 第三类「扩展标签」：ExtensionTag（控场/收割/慢强化手等）
//  - 第四类「倾泻」：独立标签（PetPositionResult.hasMarkClear，清印记功能）
//
//  命名隔离：既有 strategic_profile 的 PetRole（AI 战略画像 4 角色）与
//  本文件 PetPosition（客户端实时定位）语义不同、粒度不同，禁止混用。
// ═════════════════════════════════════════════════════════════════════

/** 精灵主定位标签（第一类，5 个，加权打分取 top 2 展示，分数 < 0.3 不展示）。 */
enum class PetPosition(val label: String) {
    /** 起点（首发位）：抢节奏，上印记/开天气/上 buff。 */
    Starter("起点"),

    /** 终端（收尾位/主 C）：把优势转化为击杀的输出核心。 */
    Carry("终端"),

    /** 拦截：阻止对面主 C 推队，消耗对手技能/能量。 */
    Interceptor("拦截"),

    /** 中转：换人保节奏 + 保主 C 状态（脱离/迅捷/掩护）。 */
    Transit("中转"),

    /** 辅助：增益队友、控场把控战场走向。 */
    Support("辅助"),
}

/** 联攻/联防标签（第二类，精灵级标签，需队伍上下文判定）。 */
enum class TeamRole(val label: String) {
    /** 精灵作为主 C（或终端）的补充，主要作用为补充打击面或克制面。 */
    JointOffense("联攻"),

    /** 精灵作为拦截的补充，主要作用为补充抵抗面。 */
    JointDefense("联防"),
}

/** 扩展概念标签（第三类，不参与主定位打分，作为附加标签独立展示）。 */
enum class ExtensionTag(val label: String) {
    /** 控场：异常状态（中毒/灼烧/寄生/冻结/眩晕）/减速/抓核心/撒钉/负面印记/控能。 */
    Control("控场"),

    /** 收割：高速度种族值 + 高威力先手技能（priority>0 且 power≥60）。 */
    Sweeper("收割"),

    /** 慢强化手：携带慢强化技能（山火/过曝/光能聚集/水波术）。 */
    SlowSetup("慢强化手"),

    /** 撒钉：携带棘刺印记/荆棘印记。 */
    Spiker("撒钉"),

    /** 赖场：携带加固/鼓劲 + 高耐久种族值。 */
    Staller("赖场"),

    /** 捕获：携带石锁/流沙（抓核心）。 */
    Trapper("捕获"),

    /** 打断：携带 isInterrupt==true 的打断技能。 */
    Interrupter("打断"),
}

/** 精灵攻向（用于攻向分布统计）。 */
enum class AttackDirection(val label: String) {
    /** 仅有物攻技能。 */
    Physical("物攻"),

    /** 仅有魔攻技能。 */
    Magical("魔攻"),

    /** 同时有物攻和魔攻技能。 */
    Mixed("双修"),

    /** 无攻击技能（全状态/防御）。 */
    None("无攻向"),
}

/** 单只精灵定位分析结果（不可变值对象，由 PetPositionAnalyzer.analyzePetPosition 产出）。 */
data class PetPositionResult(
    /** 主定位 top 2（分数 < 0.3 阈值的不进入，可能为 0~2 个）。 */
    val topPositions: List<PetPosition>,
    /** 联攻或联防（精灵级标签，可空；未传入队伍上下文时为 null）。 */
    val teamRole: TeamRole?,
    /** 扩展标签集合。 */
    val extensions: Set<ExtensionTag>,
    /** 倾泻独立标签：是否携带清印记技能（倾泻/焚烧烙印/食腐/翅刃/焚尽/焚毁/特殊清洁）。 */
    val hasMarkClear: Boolean,
    /** 攻向。 */
    val attackDirection: AttackDirection,
    /** 主定位打分明细（key = 主定位，value = 分数 0.0~1.0，供调试/日志/人工校验）。 */
    val scoreDetails: Map<PetPosition, Double>,
)

/** 队伍级定位聚合（不可变值对象，由 PetPositionAnalyzer.analyzeTeamPositions 产出）。 */
data class TeamPositionSummary(
    /** 主定位 → 携带该主定位（top2 内）的精灵数。 */
    val positionCounts: Map<PetPosition, Int>,
    /** 联攻/联防 → 携带该标签的精灵数。 */
    val teamRoleCounts: Map<TeamRole, Int>,
    /** 扩展标签 → 携带该标签的精灵数。 */
    val extensionCounts: Map<ExtensionTag, Int>,
    /** 携带「倾泻」独立标签的精灵数。 */
    val markClearCount: Int,
    /** 攻向 → 该攻向的精灵数（None 也计入，UI 决定是否展示）。 */
    val attackDirectionCounts: Map<AttackDirection, Int>,
)

/**
 * 定位标签判定规则说明（不可变值对象，由 PetPositionAnalyzer 的 explain* 系列函数产出）。
 *
 * 字段按标签类别差异化填充：
 * - **主定位**：actualScore + threshold + scoreBreakdown + matchedConditions + triggeringSkills
 * - **联攻联防**：matchedConditions（命中的判定分支）+ triggeringSkills
 * - **倾泻**：matchedConditions（命中的关键词）+ triggeringSkills
 * - **扩展标签**：matchedConditions + triggeringSkills
 * - **队伍级聚合**：teamMembers（拥有该标签的精灵名列表）
 */
data class PositionRuleExplanation(
    /** 标签显示名（如"起点"/"联攻"/"倾泻"）。 */
    val label: String,
    /** 标签类别（"主定位"/"联攻联防"/"倾泻"/"扩展标签"）。 */
    val category: String,
    /** 标签含义描述（一句话说明该标签的战术定位）。 */
    val description: String,
    /** 实际分数（仅主定位有值，0.0~1.0）。 */
    val actualScore: Double? = null,
    /** 展示阈值（仅主定位有值，低于此值的主定位不进入 top2）。 */
    val threshold: Double? = null,
    /** 打分公式命中项（仅主定位有值，仅包含贡献分 > 0 的项）。 */
    val scoreBreakdown: List<ScoreBreakdownItem> = emptyList(),
    /** 命中的判定条件列表（含义因标签类别而异）。 */
    val matchedConditions: List<String> = emptyList(),
    /** 触发该标签的技能/特性名列表（去重，特性名以"特性: xxx"前缀标注）。 */
    val triggeringSkills: List<String> = emptyList(),
    /** 拥有该标签的精灵名列表（仅队伍级聚合标签有值，格式"精灵名 · 形态名"）。 */
    val teamMembers: List<String> = emptyList(),
) {
    /** 是否有打分明细（主定位判定用）。 */
    val hasScoreBreakdown: Boolean get() = scoreBreakdown.isNotEmpty()
}

/** 打分公式命中项（不可变值对象，仅包含贡献分 > 0 的项）。 */
data class ScoreBreakdownItem(
    /** 项目名（如"强化消除"/"防御技能"/"耐久种族值 (HP+物防+魔防)"）。 */
    val name: String,
    /** 权重（如 0.4）。 */
    val weight: Double,
    /** 原始值（连续值项为归一化分数，布尔信号项命中时为 1.0）。 */
    val rawValue: Double,
    /** 贡献分 = weight × rawValue。 */
    val contribution: Double,
)
