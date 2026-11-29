package com.loyshowdown.app.service

import android.util.Log
import com.loyshowdown.core.data.model.TeamMatcher
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.feature.battleui.contract.MatchRecognizedPet
import com.loyshowdown.feature.battleui.contract.TeamMatchContract
import com.loyshowdown.feature.battleui.contract.TeamMatchResult
import com.loyshowdown.feature.battleui.contract.TeamMatchSlot
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 队伍匹配契约实现（P0a 预拆边界收口，2026-08-26）。
 *
 * 将 [com.loyshowdown.feature.battleui.LineupRecognitionViewModel.enrichWithTeamMatches]
 * 中的 `TeamRepository` / `PetRepository` / `TeamMatcher` 依赖收归 app 壳，
 * 使 feature:battle-ui 仅依赖 [TeamMatchContract] 契约。
 *
 * 实现逻辑：
 * 1. 调用 `TeamRepository.initialize()` + `loadAllTeams()` 加载所有已保存队伍
 * 2. 调用 `PetRepository.initialize()` 确保精灵数据就绪
 * 3. 将契约层 [MatchRecognizedPet] 转换为 `TeamMatcher` 所需的内部类型
 * 4. 调用 `TeamMatcher.matchTeams()` 执行匹配
 * 5. 将 `TeamMatcher.MatchResult` 映射为契约层 [TeamMatchResult] 返回
 *
 * 失败时返回空列表（降级，不阻断识别主流程）。
 *
 * ✅ 符合 L1-012（跨模块边界经契约收敛）
 */
@Singleton
class TeamMatchContractImpl @Inject constructor(
    private val teamRepository: TeamRepository,
    private val petRepository: PetRepository,
) : TeamMatchContract {

    companion object {
        private const val TAG = "TeamMatchContract"
    }

    override suspend fun matchTeams(recognizedPets: List<MatchRecognizedPet>): List<TeamMatchResult> {
        if (recognizedPets.isEmpty()) return emptyList()
        return try {
            teamRepository.initialize()
            petRepository.initialize()
            val allTeams = teamRepository.loadAllTeams()
            val petNames = recognizedPets.map { it.name }
            val matches = TeamMatcher.matchTeams(petNames, allTeams, petRepository)
            // 将 TeamMatcher.MatchResult 映射为契约层 DTO
            // 槽级输出（保长 6，下标 = 队伍槽序号）：随机/空槽以标记占位，不压缩，
            // 使面板可按槽对齐填充而不产生整体错位。
            matches.map { m ->
                TeamMatchResult(
                    teamName = m.team.name,
                    matchCount = m.matchCount,
                    totalRecognized = m.totalRecognized,
                    totalTeamSlots = m.totalTeamSlots,
                    confidence = m.confidence,
                    slots = m.slots.map { s ->
                        TeamMatchSlot(
                            index = s.index,
                            petName = s.petName,
                            formName = s.formName,
                            formId = s.formId,
                            isRandom = s.isRandom,
                            natureName = s.natureName,
                            ivs = s.ivs,
                            skillNames = s.skillNames,
                            bloodlineType = s.bloodlineType,
                            bloodlineElement = s.bloodlineElement,
                        )
                    },
                    // 共鸣魔法道具 ID（Team.resonanceMagicItemId → DTO），
                    // 供面板渲染共鸣魔法图标；null = 未携带。
                    resonanceMagicItemId = m.team.resonanceMagicItemId,
                )
            }
        } catch (e: Exception) {
            Log.w(TAG, "队伍匹配失败（降级：返回空列表）: ${e.message}")
            emptyList()
        }
    }
}
