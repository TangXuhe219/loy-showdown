package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.constants.SkillNameFixes
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetSpeciesAnalyzer
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillCompositeFields
import com.loyshowdown.core.data.model.SkillFeedbackReward
import com.loyshowdown.core.data.model.SkillFeedbackSubmitResult
import com.loyshowdown.core.data.model.SkillLearner
import com.loyshowdown.core.data.model.SkillVerdictLabel
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetDimensionScoresRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.ProposalRepository
import com.loyshowdown.core.data.repository.SkillFeedbackRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 技能详情 ViewModel（对齐 Flutter skill_detail_page 完整版）。
 *
 * 加载单个技能（含描述/防御/应对）+ 学习该技能的精灵形态列表（Rust Core 反查
 * pet_form_skills）+ 学习者对应的 PetForm（最高阶过滤数据源）。
 * 描述中的 `<desc_id=N>...</>` / `<term_uid=...>` 标记在 UI 层按纯文本剥离渲染。
 *
 * 分组（全部/基础/技能石/血脉）与「仅显示最高阶」开关为 UI 局部状态，
 * 由 [filterHighestStage] 纯函数提供最高阶过滤（对齐 Flutter Pet.isHighestStage）。
 *
 * 「最高阶」判定需**全量图鉴**（进化链级 `familyId` 聚合），故 init 额外加载
 * [PetRepository.getAllPets] 并经 [PetSpeciesAnalyzer] 预计算最高阶物种集合。
 *
 * ✅ 符合 L1-003（UI 零业务）、L2-017（IO 线程）
 */
@HiltViewModel
class SkillDetailViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val skillFeedbackRepository: SkillFeedbackRepository,
    private val petDimensionScoresRepository: PetDimensionScoresRepository,
    private val authRepository: AuthRepository,
    private val proposalRepository: ProposalRepository,
    private val savedStateHandle: SavedStateHandle,
) : ViewModel() {

    private val skillId: Int = savedStateHandle.get<Int>("skillId") ?: 0

    /** UI 状态。 */
    data class UiState(
        val isLoading: Boolean = true,
        val skill: Skill? = null,
        val learners: List<SkillLearner> = emptyList(),
        /**
         * 学习者对应的精灵形态（formUid → PetForm，最高阶过滤用）。
         *
         * 数据源：petCache 按 formUid 查找（Rust Core 已全量加载，无额外 IO）。
         */
        val learnerForms: Map<String, PetForm> = emptyMap(),
        /**
         * 最高阶物种（pokedexNo）集合（全量图鉴预计算，最高阶开关过滤用）。
         *
         * 由 [PetSpeciesAnalyzer.highestStagePokedexNos] 依进化链 `familyId` 聚合得出，
         * 对齐 Flutter `Pet.isHighestStage`；空 familyId 物种不含在内。
         */
        val highestStageNos: Set<Int> = emptySet(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /**
     * 指定评价反馈态（ADR-130 口径⑤/⑥，2026-10-15；ADR-462 D4/D5/D7 扩展）。
     *
     * 反馈面纯净：综合分（服务端 8 字段）+ 技能信息 + 三态 + 可选理由 + 剩余额度提示。
     * [score] = 本地合模分（离线回退显示源）；[composite] = 在线综合分（主数字 / 组合锚来源，
     * null = 旧服务端或网络失败 → 回落本地，票不进校正样本——L1-019）。
     */
    data class FeedbackUiState(
        /** 本地公式分（skill_scores.json，键=skill_id）；null = 无分，入口不显示。 */
        val score: Int? = null,
        /** 在线综合分 8 字段（/summary 公开读；null = 离线回退）。 */
        val composite: SkillCompositeFields? = null,
        /** 发币额度块（today 下发；null = 未登录/失败 → 不展示额度提示）。 */
        val reward: SkillFeedbackReward? = null,
        /** 自发入口今日剩余可发币技能数（提交响应刷新；null = 未知不展示）。 */
        val spontaneousRemaining: Int? = null,
        /** 三态文案（服务端 verdict_labels；空 = 弹窗本地兜底文案接住）。 */
        val labels: List<SkillVerdictLabel> = emptyList(),
        val selected: String? = null,
        val reason: String = "",
        val submitting: Boolean = false,
        /** 非 null = 揭晓面（提交成功带回群体净偏差 + 发币结果）。 */
        val reveal: SkillFeedbackSubmitResult? = null,
        /** 公式提案弹窗（ADR-462 D6 · B62）。 */
        val proposalOpen: Boolean = false,
        val proposalSubmitting: Boolean = false,
        val proposalError: String? = null,
    )

    sealed interface FeedbackEvent {
        /** 提交成功；[coins] = 基础 + 理由奖励合计（ADR-462 D5；0 = 改票不弹币 toast）。 */
        data class Rated(val coins: Int) : FeedbackEvent

        /** 公式提案提交成功（收件箱 pending；不直接改分）。 */
        data object ProposalSubmitted : FeedbackEvent

        data object SubmitFailed : FeedbackEvent
    }

    private val _feedbackUiState = MutableStateFlow(FeedbackUiState())
    val feedbackUiState: StateFlow<FeedbackUiState> = _feedbackUiState.asStateFlow()

    private val _feedbackEvents = MutableSharedFlow<FeedbackEvent>(extraBufferCapacity = 1)
    val feedbackEvents: SharedFlow<FeedbackEvent> = _feedbackEvents.asSharedFlow()

    init {
        Log.i("LoyShowdown", "[SkillDetailViewModel.init] 开始加载: skillId=$skillId")
        viewModelScope.launch {
            try {
                petRepository.initialize()
                Log.d("LoyShowdown", "[SkillDetailViewModel.init] 开始查询技能详情")
                val skill = petRepository.getSkillById(skillId)
                if (skill == null) {
                    Log.w("LoyShowdown", "[SkillDetailViewModel.init] 技能不存在: skillId=$skillId")
                    _uiState.value = UiState(isLoading = false, error = "技能不存在")
                    return@launch
                }
                Log.d("LoyShowdown", "[SkillDetailViewModel.init] 技能详情加载完成: name=${skill.name}")
                Log.d("LoyShowdown", "[SkillDetailViewModel.init] 开始查询学习精灵")
                val learners = petRepository.formsBySkill(skillId)
                Log.d("LoyShowdown", "[SkillDetailViewModel.init] 开始加载学习者形态（最高阶过滤用）")
                val learnerForms = learners.mapNotNull { learner ->
                    petRepository.getPetById(learner.formUid)?.let { learner.formUid to it }
                }.toMap()
                // 最高阶判定需全量图鉴（进化链 familyId 级聚合）：仅凭学习者子集无法得知
                // 链内其它物种的最大 evolutionStage，会导致低阶形态误判为最高阶（2026-09-14 修复）。
                Log.d("LoyShowdown", "[SkillDetailViewModel.init] 开始预计算最高阶物种集合（全量图鉴）")
                val highestStageNos = PetSpeciesAnalyzer.highestStagePokedexNos(
                    petRepository.getAllPets(),
                )
                Log.i("LoyShowdown", "[SkillDetailViewModel.init] 学习精灵加载完成: count=${learners.size}, forms=${learnerForms.size}, highestStage=${highestStageNos.size}")
                _uiState.value = UiState(
                    isLoading = false,
                    skill = skill,
                    learners = learners,
                    learnerForms = learnerForms,
                    highestStageNos = highestStageNos,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[SkillDetailViewModel.init] 加载异常: $e")
                _uiState.value = UiState(isLoading = false, error = e.message)
            }
        }
    }

    // ── 指定评价（ADR-130 口径⑤/⑥）─────────────────────────────────────

    /**
     * 取数（ADR-462 D4/D7）：本地合模分 + 在线综合分（summary 公开读）+ 发币额度/三态文案
     * （today 顺路取，未登录 401 → null 不展示额度提示）。
     *
     * 综合分失败 → composite=null，弹窗主数字回落本地合模分 + 「校正需联网」（显式降级）。
     */
    init {
        viewModelScope.launch {
            // 2026-12-25：评分表按协议 id 建键；路由/深链可能仍是旧 7999xxx → 查分前归一。
            val canonicalSkillId = SkillNameFixes.canonicalGameId(skillId).toLong()
            val localScore = try {
                petDimensionScoresRepository.loadSkillScores()[canonicalSkillId]?.score
            } catch (e: Exception) {
                null
            }
            val token = authRepository.getAccessTokenValue()
            val summary = try {
                skillFeedbackRepository.fetchSummary(skillId.toLong(), token)
            } catch (e: Exception) {
                null
            }
            val today = try {
                skillFeedbackRepository.fetchToday(token)
            } catch (e: Exception) {
                null
            }
            _feedbackUiState.value = FeedbackUiState(
                score = localScore,
                composite = summary?.composite,
                reward = today?.reward,
                labels = today?.verdictLabels ?: emptyList(),
            )
        }
    }

    fun selectFeedbackVerdict(verdict: String) {
        _feedbackUiState.value = _feedbackUiState.value.copy(selected = verdict)
    }

    fun updateFeedbackReason(reason: String) {
        _feedbackUiState.value = _feedbackUiState.value.copy(reason = reason.take(200))
    }

    /** 关闭弹窗：清选择/理由/揭晓（score/composite/reward/labels 是页面级数据，保留）。 */
    fun resetFeedback() {
        val keep = _feedbackUiState.value
        _feedbackUiState.value = FeedbackUiState(
            score = keep.score,
            composite = keep.composite,
            reward = keep.reward,
            spontaneousRemaining = keep.spontaneousRemaining,
            labels = keep.labels,
        )
    }

    // ── 公式提案（ADR-462 D6 · B62） ─────────────────────────────────

    /** 打开提案弹窗（仅当前技能有组合锚时可用）。 */
    fun openProposal() {
        val composite = _feedbackUiState.value.composite ?: return
        if (composite.anchor == null) return
        _feedbackUiState.value = _feedbackUiState.value.copy(proposalOpen = true, proposalError = null)
    }

    /** 关闭提案弹窗。 */
    fun closeProposal() {
        _feedbackUiState.value = _feedbackUiState.value.copy(
            proposalOpen = false,
            proposalSubmitting = false,
            proposalError = null,
        )
    }

    /**
     * 提交公式提案（锚定组合版本；服务端 `POST /data-proposals/formula` 入库 pending）。
     * 失败把错误文案留在状态里供弹窗内展示（不静默）。
     */
    fun submitProposal(
        type: String,
        target: String,
        currentValue: String,
        proposedValue: String,
        reason: String,
        evidence: String,
    ) {
        val state = _feedbackUiState.value
        val anchor = state.composite?.anchor ?: return
        if (state.proposalSubmitting) return
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            _feedbackUiState.value = state.copy(proposalSubmitting = true, proposalError = null)
            try {
                proposalRepository.submitFormulaProposal(
                    proposalType = type,
                    anchor = anchor,
                    target = target,
                    currentValue = currentValue,
                    proposedValue = proposedValue,
                    reason = reason,
                    evidence = evidence,
                    token = token,
                )
                Log.i("LoyShowdown", "[SkillDetailViewModel] 公式提案已提交 type=$type target=$target")
                _feedbackEvents.emit(FeedbackEvent.ProposalSubmitted)
                _feedbackUiState.value = _feedbackUiState.value.copy(
                    proposalOpen = false,
                    proposalSubmitting = false,
                    proposalError = null,
                )
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[SkillDetailViewModel] 公式提案提交失败: ${e.message}")
                _feedbackUiState.value = _feedbackUiState.value.copy(
                    proposalSubmitting = false,
                    proposalError = e.message ?: "submit_failed",
                )
            }
        }
    }

    /**
     * 提交指定评价（source=spontaneous；服务端不校验当日队列，upsert 改票最后为准）。
     *
     * ADR-462 D7：`seen_score` = 综合分（缺合模分时服务端按默认 50 计的 compositeScore）；
     * `seen_version` = 组合锚；在线综合分缺席（旧服务端）回落本地合模分 + 本地产物版本。
     */
    fun submitFeedback() {
        val state = _feedbackUiState.value
        val verdict = state.selected ?: return
        val seenScore = state.composite?.compositeScore ?: state.score ?: return
        val seenVersion = state.composite?.anchor
            ?: petDimensionScoresRepository.skillScoresVersion()
            ?: "unknown"
        if (state.submitting || state.reveal != null) return
        viewModelScope.launch {
            _feedbackUiState.value = state.copy(submitting = true)
            try {
                val token = authRepository.getAccessTokenValue() ?: throw Exception("未登录")
                val result = skillFeedbackRepository.submit(
                    skillId = skillId.toLong(),
                    verdict = verdict,
                    reason = state.reason.ifBlank { null },
                    seenScore = seenScore,
                    seenVersion = seenVersion,
                    source = "spontaneous",
                    token = token,
                )
                _feedbackUiState.value = _feedbackUiState.value.copy(
                    submitting = false,
                    selected = null,
                    reason = "",
                    reveal = result,
                    spontaneousRemaining = result.spontaneousRemaining,
                )
                _feedbackEvents.emit(FeedbackEvent.Rated(result.totalCoins))
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[SkillDetailViewModel] 指定评价提交失败: ${e.message}")
                _feedbackUiState.value = _feedbackUiState.value.copy(submitting = false)
                _feedbackEvents.emit(FeedbackEvent.SubmitFailed)
            }
        }
    }
}

/**
 * 最高阶过滤（对齐 Flutter `Pet.isHighestStage` / `_SkillLearnersSection._filterByStage`）。
 *
 * 判定分两级（与 [PetSpeciesAnalyzer] 同口径，保证与图鉴特征筛选「最高阶」不产生分叉）：
 * 1. **物种级**：形态所属 pokedexNo ∈ [highestStageNos]（进化链常驻顶点，或该物种含首领形态）；
 * 2. **形态级**：排除首领形态本身（首领形态 = 对战内临时进化，不单独作为「学习该技能的精灵」展示，
 *    其技能池已由同物种常驻形态承载）。
 *
 * 2026-09-14 修复（用户报告 Bug：默认开启「仅显示最高阶」仍出现非最高阶形态）：
 * 原实现按 `familyId` 分组、仅取**学习者子集内**最大 `evolutionStage`，且未排除首领形态，
 * 且对空 `familyId` / 无数据学习者「保守保留」——
 * 三重偏离 Flutter 基准，导致同链低阶物种（如 family_41 的小草虫/草衣虫）也过筛。
 *
 * @param learners 待过滤的学习者列表（形态级）
 * @param forms 学习者 formUid → PetForm 映射（由 ViewModel 加载）
 * @param highestStageNos 全量图鉴预计算的最高阶物种 pokedexNo 集合
 * @return 仅保留最高阶学习者（仅最高阶开关关闭时由调用方跳过本函数）
 */
fun filterHighestStage(
    learners: List<SkillLearner>,
    forms: Map<String, PetForm>,
    highestStageNos: Set<Int>,
): List<SkillLearner> = learners.filter { learner ->
    // 形态数据缺失时不放行：放行会让非最高阶形态漏过筛选（即本 Bug 表现）。
    // 正常情况下 formsBySkill 与 getPetById 同源（pet_forms 表），不会缺失。
    val form = forms[learner.formUid] ?: return@filter false
    // 形态级：排除首领形态本身。
    if (form.isLeaderForm) return@filter false
    // 物种级：所属物种为进化链常驻最高阶（highestStageNos 已含「有首领形态」的物种）。
    form.pokedexNo in highestStageNos
}