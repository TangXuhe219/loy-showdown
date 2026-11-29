package com.loyshowdown.feature.battleui.contract

/**
 * 队伍匹配契约（P0a 预拆边界收口，2026-08-26）。
 *
 * 将 [com.loyshowdown.feature.battleui.LineupRecognitionViewModel] 中对
 * `TeamRepository` / `PetRepository` / `TeamMatcher` 的直接依赖抽象为契约，
 * 使识别管线不反向依赖 core:data repository/model 层。
 *
 * app 壳实现侧：经 `TeamRepository.loadAllTeams()` + `PetRepository.getPetById()` +
 * `TeamMatcher.matchTeams()` 完成匹配，结果以契约 DTO 返回。
 *
 * ✅ 符合 L1-012（跨模块边界经契约收敛）、L1-016（隔离变化点）
 */

/**
 * 用于队伍匹配的精灵信息（契约层 DTO，独立于 ViewModel 内部类型）。
 *
 * @param name 精灵名（来自识别结果，用于与队伍槽位的 petName 比对）
 */
data class MatchRecognizedPet(
    val name: String,
)

/**
 * 队伍单个槽位的真实配装（契约层 DTO，不含 core:data 类型引用）。
 *
 * 槽级输出契约（2026-09-10）：**保长 6**、下标 = 队伍槽序号（0~5）；
 * 随机槽与空槽以标记占位，**不再压缩丢弃**。
 * 历史缺陷：旧 `petNames` 为「跳过随机槽/空槽后的压缩列表」，面板按下标填充时
 * 有随机槽则其后所有槽位整体错位，且随机槽被强制置为非随机。
 *
 * @param index 槽位下标（0~5）
 * @param petName 精灵名（空 = 无绑定）
 * @param formName 形态名（空 = 默认形态/无绑定）
 * @param formId 形态 UID（空 = 无绑定）
 * @param isRandom 是否随机精灵槽（`slotType == "random"`）
 * @param natureName 性格名（空 = 未配置）
 * @param ivs 6 维个体值，顺序 hp/attack/magic_attack/defense/magic_defense/speed
 * @param skillNames 技能名列表（空位已过滤；未配置 = 空列表）
 * @param bloodlineType 血脉语义：`leader` / `type`（null = 无血脉）
 * @param bloodlineElement 血脉元素英文枚举名（仅 bloodlineType == `type` 时非空）
 */
data class TeamMatchSlot(
    val index: Int,
    val petName: String = "",
    val formName: String = "",
    val formId: String = "",
    val isRandom: Boolean = false,
    val natureName: String = "",
    val ivs: List<Int> = List(IV_DIMENSION) { 0 },
    val skillNames: List<String> = emptyList(),
    val bloodlineType: String? = null,
    val bloodlineElement: String? = null,
) {
    /** 空槽（既无精灵绑定也非随机占位）。 */
    val isBlank: Boolean
        get() = petName.isBlank() && !isRandom

    companion object {
        /** 个体值维度数（hp/attack/magic_attack/defense/magic_defense/speed）。 */
        const val IV_DIMENSION = 6
    }
}

/**
 * 队伍匹配结果（契约层 DTO，不含 `Team` 等 core:data 类型引用）。
 *
 * 语义与 `TeamMatcher.MatchResult` 对齐，但以基本类型暴露，
 * 使 battle-ui 模块不依赖 core:data.model.Team。
 *
 * @param teamName 匹配的队伍名称
 * @param matchCount 命中的精灵数量
 * @param totalRecognized 识别出的精灵总数
 * @param totalTeamSlots 队伍中非空槽位数
 * @param confidence 置信度（0.0~1.0）
 * @param slots 队伍 6 槽的槽级真实配装（保长 6，下标 = 面板槽序号）
 * @param resonanceMagicItemId 共鸣魔法道具 ID（BAG_ITEM_CONF.id；null = 未携带，供面板渲染共鸣魔法图标）
 */
data class TeamMatchResult(
    val teamName: String,
    val matchCount: Int,
    val totalRecognized: Int,
    val totalTeamSlots: Int,
    val confidence: Double,
    val slots: List<TeamMatchSlot> = emptyList(),
    val resonanceMagicItemId: Int? = null,
) {
    /** 置信度百分比显示（如 "83%"）。 */
    val confidenceDisplay: String
        get() = "${(confidence * 100).toInt()}%"
}

/**
 * 队伍匹配契约接口。
 *
 * 实现侧负责调用 `TeamRepository.loadAllTeams()` 加载所有队伍、
 * `PetRepository.getPetById()` 解析精灵名、`TeamMatcher.matchTeams()` 执行匹配，
 * 并将 `TeamMatcher.MatchResult` 映射为 [TeamMatchResult] 返回。
 *
 * 失败时应返回空列表（降级，不阻断识别主流程）。
 */
interface TeamMatchContract {

    /**
     * 将识别出的我方精灵与所有已保存队伍做置信度匹配。
     *
     * @param recognizedPets 识别出的我方精灵列表（名称用于匹配）
     * @return 按置信度降序排列的匹配结果（仅含 matchCount > 0 的队伍），失败时返回空列表
     */
    suspend fun matchTeams(recognizedPets: List<MatchRecognizedPet>): List<TeamMatchResult>
}
