package com.loyshowdown.feature.battleui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.ChainFinalForms
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.repository.AiOpponentRepository
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.PetRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * AI 匹配 ViewModel —— 匹配期间生成 AI 对手队伍 + 计算难度自适应档位
 * （对齐 Flutter ai_battle_matchmaking_page + LocalAiDifficultySelector）。
 *
 * 生成规则（对齐 Flutter 随机队伍语义）：从可用精灵池随机挑 6 只作为 AI 对手
 * （Flutter `generateRandomTeam` 默认 `teamSize = 6`，2026-08-23 审计修正 3→6）；
 * **链级家族唯一**（ADR-113 §2.5 修复前置发现：distinctBy familyId，与玩家侧口径对齐，
 * 采样逻辑见 [AiRandomTeamSampler]）。
 * 生成的 formUid 列表经路由参数传给 BattleScreen，保证「匹配到的对手 = 实际对手」。
 *
 * P0-5 难度自适应（2026-09-02，对齐 Flutter LocalAiDifficultySelector + 设备分级）：
 * 匹配成功后按「设备 CPU 核数基准档 + 本地 pvp_ai 近期胜率升降档」选出本局
 * aiGrade（Free/Standard/Elite），替代此前硬编码 "Standard"（AC-01）。
 * 设备核数经 [Runtime.availableProcessors]（主线程安全）采样；胜率统计
 * 走 BattleHistoryRepository.recentPvpAiWinStats（对齐 Flutter recentAiBattleWinStats）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-013（数据访问收敛在 Repository 层）
 */
@HiltViewModel
class AiMatchmakingViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val battleHistoryRepository: BattleHistoryRepository,
    private val aiOpponentRepository: AiOpponentRepository,
) : ViewModel() {

    /** UI 状态。 */
    data class UiState(
        /** 已生成的 AI 队伍 formUid 列表（null = 尚未生成/生成失败）。 */
        val aiTeamUids: List<String>? = null,
        /** 本局 AI 档位（设备基准 + 胜率自适应；生成队伍后确定，默认 Standard 兜底）。 */
        val aiGrade: String = "Standard",
        /**
         * 资格门未过时的错误码（B4-1 五态对齐 Web）：login_required / session_expired /
         * denied / check_failed / network；null = 门已过。check_failed 详情随附 [permissionDetail]。
         */
        val permissionErrorCode: String? = null,
        val permissionDetail: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /**
     * 生成 AI 对手队伍 + 计算难度自适应档位。失败返回空列表（由对战页随机兜底）。
     *
     * B4-1 资格门（对齐 Web AiBattleMatchmakingPage 步骤 0）：先调
     * POST /feature/ai-opponent/permission，未过门不生成队伍、不进匹配（auto-jump 因
     * aiTeamUids 恒 null 自然停摆），错误码由屏渲染五态文案 + 重试。
     */
    fun generateAiTeam() {
        viewModelScope.launch {
            // ── 资格门 ──
            val gate = aiOpponentRepository.checkPermission()
            if (gate !is AiOpponentRepository.PermissionResult.Granted) {
                _uiState.value = _uiState.value.copy(
                    permissionErrorCode = when (gate) {
                        is AiOpponentRepository.PermissionResult.Denied -> "denied"
                        is AiOpponentRepository.PermissionResult.LoginRequired -> "login_required"
                        is AiOpponentRepository.PermissionResult.SessionExpired -> "session_expired"
                        is AiOpponentRepository.PermissionResult.NetworkError -> "network"
                        is AiOpponentRepository.PermissionResult.CheckFailed -> "check_failed"
                        is AiOpponentRepository.PermissionResult.Granted -> null
                    },
                    permissionDetail = (gate as? AiOpponentRepository.PermissionResult.CheckFailed)?.detail,
                )
                return@launch
            }
            _uiState.value = _uiState.value.copy(permissionErrorCode = null, permissionDetail = null)

            val grade = withContext(Dispatchers.Default) { resolveAdaptiveGrade() }
            try {
                petRepository.initialize()
                // ADR-113 §2.5（2026-10-14 修复前置三端检查发现）：AI 随机组队补链级
                // 家族唯一（distinctBy familyId，与玩家侧 TeamEditViewModel 口径对齐），
                // 采样逻辑收敛到 [AiRandomTeamSampler] 纯函数（可单测）。
                val uids = AiRandomTeamSampler.sample(petRepository.getAllPets())
                    .mapNotNull { it.id }
                _uiState.value = _uiState.value.copy(aiTeamUids = uids, aiGrade = grade)
            } catch (e: Exception) {
                // 生成失败不阻塞匹配流程：对战页以空列表走本地随机兜底。
                _uiState.value = _uiState.value.copy(aiTeamUids = emptyList(), aiGrade = grade)
            }
        }
    }

    /**
     * 计算本局自适应档位（设备基准 + 胜率升降，对齐 Flutter `_selectAdaptiveConfig`）。
     * 胜率统计查询失败时回退设备基准档位（不阻断匹配流程）。
     */
    private suspend fun resolveAdaptiveGrade(): String {
        val processorCount = Runtime.getRuntime().availableProcessors()
        val deviceGrade = AiDifficultySelector.deviceBaseGrade(processorCount)
        return try {
            val (totalGames, wins) = battleHistoryRepository.recentPvpAiWinStats(
                limit = AiDifficultySelector.SAMPLE_SIZE,
            )
            AiDifficultySelector.selectGrade(deviceGrade, totalGames, wins)
        } catch (e: Exception) {
            deviceGrade
        }
    }
}

/**
 * AI 随机组队采样器（ADR-113 §2.5 · 2026-10-14 自 ViewModel 抽出为纯函数）。
 *
 * 实际实现效果（2026-10-15 形态口径修复）：先链级收敛（[ChainFinalForms.of]：
 * 每链只留常驻最高阶、排除首领形态），再随机取 [size] 只。
 * 修复前 `distinctBy` 保链内首条（目录序 = 基础形态恒入队），即用户反馈
 * 「AI 选精灵总是非最高阶的精灵」的 Android 侧根因；链级家族唯一口径不变
 * （与玩家侧 TeamEditViewModel「无法上阵同家族精灵」对齐）。
 *
 * familyId 缺失（空串，数据缺口）时退化为按形态自身 id 隔离（不误并不同家族，
 * 与 Web chainKeyOf 的 `familyId || entry:${id}` 兜底同口径）。
 *
 * 纯逻辑无平台依赖，可脱离 Android 单测（L2-004 / F12）。
 */
object AiRandomTeamSampler {

    /** AI 随机队默认规模（对齐 Flutter generateRandomTeam teamSize=6）。 */
    const val DEFAULT_TEAM_SIZE = 6

    /** 家族键：familyId 优先，空串（数据缺口）退化到形态 id 隔离（委托 [ChainFinalForms]）。 */
    internal fun familyKeyOf(pet: PetForm): String =
        ChainFinalForms.chainKeyOf(pet)

    /** 链级收敛（每链最高阶、排除首领）后随机采样 [size] 只（输出顺序随机）。 */
    fun sample(pets: List<PetForm>, size: Int = DEFAULT_TEAM_SIZE): List<PetForm> =
        ChainFinalForms.of(pets).shuffled().take(size)
}
