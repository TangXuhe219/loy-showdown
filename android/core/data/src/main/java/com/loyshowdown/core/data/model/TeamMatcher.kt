package com.loyshowdown.core.data.model

import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.service.NameNormalizer

/**
 * 队伍匹配器 — 将识别结果与所有已保存队伍做置信度匹配。
 *
 * 匹配逻辑：
 * 1. 遍历每支队伍的 6 个槽位，解析出槽级真实配装（[TeamSlotConfig]）
 * 2. 与识别结果中的我方精灵名做集合交集，计算命中率
 * 3. 按置信度降序返回匹配结果列表
 *
 * 匹配维度：
 * - 主键：petName（精灵名，同名即匹配）
 * - 位置无关：队伍第 1 只精灵可能在识别结果的第 3 位
 * - 容错：识别可能漏掉个别精灵，matchCount / max(recognized, teamSlots) 作为置信度
 *
 * 槽级输出契约（2026-09-10）：
 * - [MatchResult.slots] **保长 6**、下标 = 队伍槽序号（0~5）；
 *   空槽与随机槽以 [_isBlank]/[TeamSlotConfig.isRandom] 标记占位，**不再压缩丢弃**。
 * - 历史缺陷：旧 `petNames` 为「跳过随机槽/空槽后的压缩列表」，面板按下标 `getOrElse(i)`
 *   填充 → 有随机槽时其后所有槽位整体错位，且随机槽被强制置为非随机。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台单测）、L1-016（隔离变化点，收敛不变量）、
 *   L2-011（槽级配装解析单一真相源，与已保存出战队伍回退路径共用）
 */
object TeamMatcher {

    /** 首发面板槽位数（队伍固定 6 槽；槽级输出保长 6）。 */
    const val SLOT_COUNT = 6

    /**
     * 队伍单个槽位的真实配装（槽级契约，保长 6 输出的元素）。
     *
     * 语义：
     * - 常规槽：petName/formName/formId 非空，携带性格/个体值/技能名/血脉语义；
     * - 随机槽：isRandom=true 且 petName/formId 为空（随机槽不绑定精灵）；
     * - 空槽：isRandom=false 且 petName 为空（无数据/反查失败）。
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
    data class TeamSlotConfig(
        val index: Int,
        val petName: String = "",
        val formName: String = "",
        val formId: String = "",
        val isRandom: Boolean = false,
        val natureName: String = "",
        val ivs: List<Int> = List(6) { 0 },
        val skillNames: List<String> = emptyList(),
        val bloodlineType: String? = null,
        val bloodlineElement: String? = null,
    ) {
        /** 空槽（既无精灵绑定也非随机占位）。 */
        val isBlank: Boolean
            get() = petName.isBlank() && !isRandom
    }

    /**
     * 匹配结果。
     *
     * @param team 匹配的队伍
     * @param matchCount 命中的精灵数量
     * @param totalRecognized 识别出的精灵总数（分母）
     * @param totalTeamSlots 队伍中非空槽位数（参考分母）
     * @param confidence 置信度（0.0~1.0），= matchCount / max(totalRecognized, totalTeamSlots)
     * @param slots 队伍 6 槽的槽级真实配装（保长 6，下标 = 面板槽序号）
     */
    data class MatchResult(
        val team: Team,
        val matchCount: Int,
        val totalRecognized: Int,
        val totalTeamSlots: Int,
        val confidence: Double,
        val slots: List<TeamSlotConfig> = emptyList(),
    ) {
        /** 置信度百分比显示（如 "83%"）。 */
        val confidenceDisplay: String
            get() = "${(confidence * 100).toInt()}%"
    }

    /**
     * 将识别结果与所有已保存队伍匹配，按置信度降序返回。
     *
     * @param recognizedPetNames 识别出的我方精灵名列表（来自 RecognitionResult.myTeam.map { it.name }）
     * @param allTeams 所有已保存的队伍（来自 TeamRepository.loadAllTeams）
     * @param petRepository 精灵仓库（用于 petFormId → PetForm / skillId → 技能名 解析）
     * @return 按置信度降序排列的匹配结果（仅包含 matchCount > 0 的队伍）
     */
    suspend fun matchTeams(
        recognizedPetNames: List<String>,
        allTeams: List<Team>,
        petRepository: PetRepository,
    ): List<MatchResult> {
        // 识别出的精灵名集合（去重，位置无关）。
        // 2026-09-17：识别侧与本侧均做繁→简折叠后再建键（[NameNormalizer]，单一真相源在 Rust Core），
        // 防 OCR 出繁体（如「無敵戰神」）而队伍内为简体时集合交集为空、置信度静默归零。
        // 折叠**只作用于比较键**，[MatchResult.slots] 的 petName 保持原文（展示/落库口径不变）。
        val recognizedNames = recognizedPetNames
            .map { NameNormalizer.tradToSimp(it.trim()) }
            .filter { it.isNotEmpty() }
            .toSet()

        if (recognizedNames.isEmpty()) return emptyList()

        return allTeams.map { team -> team to resolveSlots(team, petRepository) }
            .map { (team, slots) ->
                val matchCount = slots.count {
                    it.petName.isNotBlank() && NameNormalizer.tradToSimp(it.petName) in recognizedNames
                }
                val totalRecognized = recognizedNames.size
                val totalTeamSlots = slots.count { it.petName.isNotBlank() }
                val denominator = maxOf(totalRecognized, totalTeamSlots).coerceAtLeast(1)
                val confidence = matchCount.toDouble() / denominator

                MatchResult(
                    team = team,
                    matchCount = matchCount,
                    totalRecognized = totalRecognized,
                    totalTeamSlots = totalTeamSlots,
                    confidence = confidence,
                    slots = slots,
                )
            }
            .filter { it.matchCount > 0 }
            .sortedByDescending { it.confidence }
    }

    /**
     * 解析队伍 6 槽的槽级真实配装（**保长 6**，下标 = 队伍槽序号）。
     *
     * 单一真相源（L2-011）：首发面板的队伍匹配（[matchTeams]）与「已保存出战队伍」
     * 回退路径（MainActivity.resolveSavedMyTeam）共用本方法，避免各写一份
     * petFormId→名字/技能名/血脉语义 的映射（此前血脉映射在 app 层重复实现）。
     *
     * 实现效果：
     * - 槽位数不足 6 时以空槽补齐（防上游数据缺槽导致下标错位）；
     * - `slotType == "random"` → isRandom=true（petName/formId 留空）；
     * - 反查失败（petFormId 无效/仓库异常）→ 该槽按空槽输出，**不丢弃**（保位）。
     *
     * @param team 队伍
     * @param petRepository 精灵仓库
     * @return 保长 [SLOT_COUNT] 的槽级配装列表
     */
    suspend fun resolveSlots(
        team: Team,
        petRepository: PetRepository,
    ): List<TeamSlotConfig> = (0 until SLOT_COUNT).map { index ->
        val slot = team.slots.getOrNull(index)
        if (slot == null) {
            TeamSlotConfig(index = index)
        } else {
            val formId = slot.petFormId.orEmpty()
            val form = if (formId.isEmpty()) {
                null
            } else {
                try {
                    petRepository.getPetById(formId)
                } catch (e: Exception) {
                    null
                }
            }
            val skillNames = slot.skills.filter { it > 0 }.mapNotNull { skillId ->
                try {
                    petRepository.getSkillById(skillId)?.name
                } catch (e: Exception) {
                    null
                }
            }
            val (bloodType, bloodElement) = BloodlineSemantics.resolve(slot.bloodline)
            TeamSlotConfig(
                index = index,
                petName = form?.petName.orEmpty(),
                formName = form?.formName.orEmpty(),
                formId = form?.id.orEmpty(),
                isRandom = slot.slotType == "random",
                natureName = slot.nature.orEmpty(),
                ivs = listOf(
                    slot.ivHp, slot.ivAttack, slot.ivMagicAttack,
                    slot.ivDefense, slot.ivMagicDefense, slot.ivSpeed,
                ),
                skillNames = skillNames,
                bloodlineType = bloodType,
                bloodlineElement = bloodElement,
            )
        }
    }
}
