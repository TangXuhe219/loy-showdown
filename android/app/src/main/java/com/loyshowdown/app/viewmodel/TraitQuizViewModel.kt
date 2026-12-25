package com.loyshowdown.app.viewmodel

import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.constants.SkillNameFixes
import com.loyshowdown.core.data.model.DailyQuizPhase
import com.loyshowdown.core.data.model.DailyQuizQueue
import com.loyshowdown.core.data.model.SkillFeedbackItem
import com.loyshowdown.core.data.model.SkillFeedbackSubmitResult
import com.loyshowdown.core.data.model.SkillFeedbackToday
import com.loyshowdown.core.data.model.SkillFeedbackVerdict
import com.loyshowdown.core.data.model.TraitQuizToday
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetDimensionScoresRepository
import com.loyshowdown.core.data.repository.ProposalRepository
import com.loyshowdown.core.data.repository.SkillFeedbackRepository
import com.loyshowdown.core.data.repository.TraitQuizRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import java.time.LocalDate
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 每日评价弹窗 ViewModel（ADR-075 AD-7 + ADR-462 D3/D4/D5/D7 · Android 端）。
 *
 * 触发语义（对齐 Web TraitQuizDialog）：
 * - 登录态建立（冷启动会话恢复 / 显式登录）后拉一次特性 today + 技能 today + 本地合模分表；
 * - **一次进程至多拉一次**（会话级守卫，不循环打扰）；
 * - **任一类有题即弹**（ADR-462 D3 撤销 ADR-413「无特性题 → 整窗不出现」）；
 * - **以服务端 answered / my_verdict 为唯一「已完成」依据，不写本地已答标记**；
 * - **账号级开关（2026-11-26）**：设置「不再弹出每日评价」（`daily_quiz_opt_out`，
 *   账号级 /settings/ui-hints + DataStore 镜像）→ 连 today 都不发；
 * - **「跳过/关闭」持久化当日日期（SharedPreferences 单槽位）**：当日跨进程不再弹，
 *   次日日期不匹配自然重置（服务端 answered 语义不受影响）。
 *
 * 队列（ADR-462 D3）= 1 特性 + 2 技能（旧 3 槽分配日服务端原样下发 N 条，按 N 条通用）；
 * 阶段推进走 [DailyQuizQueue] 纯函数（与 Web `utils/dailyQuizQueue.ts` 同语义）。
 *
 * 技能提交（D7）：`seen_score` = 综合分（缺省 50 时服务端已折算）、`seen_version` =
 * 组合锚 `{score_version}:{correction_version}`；服务端综合分缺席（旧服务端）时回落
 * 本地合模分 + 本地产物版本（票只进原始净偏差 summary，不进校正样本——L1-019 显式降级）。
 *
 * 提交结果以一次性事件外发（发币 toast / 剩余额度文案归 UI 层，L1-003）。
 *
 * ✅ 符合 L1-005（状态容器单一来源）、L2-017（非阻塞 suspend）
 */
@HiltViewModel
class TraitQuizViewModel @Inject constructor(
    private val traitQuizRepository: TraitQuizRepository,
    private val skillFeedbackRepository: SkillFeedbackRepository,
    private val petDimensionScoresRepository: PetDimensionScoresRepository,
    private val proposalRepository: ProposalRepository,
    private val authRepository: AuthRepository,
    @ApplicationContext private val context: Context,
) : ViewModel() {

    /**
     * UI 状态：两类题面 + 队列阶段 + 各阶段输入 + 本地合模分表（离线回退源）。
     * [phase] 为 null = 不弹窗（无题 / 已答 / 已跳过 / 未登录 / 网络失败）。
     */
    data class UiState(
        val traitQuiz: TraitQuizToday? = null,
        val skillToday: SkillFeedbackToday? = null,
        val phase: DailyQuizPhase? = null,
        val selectedTier: Int? = null,
        val selectedVerdict: String? = null,
        val reason: String = "",
        val submitting: Boolean = false,
        /** 非 null = 技能揭晓面（服务端响应）。 */
        val reveal: SkillFeedbackSubmitResult? = null,
        /** 本地合模分（skill_scores.json，键 = skill_id；离线回退显示与版本锚）。 */
        val scoreMap: Map<Long, Int> = emptyMap(),
        /** 公式提案弹窗（ADR-462 D6；从问号面板「对规则提意见」进入）。 */
        val proposalOpen: Boolean = false,
        val proposalSubmitting: Boolean = false,
        /** 提案提交失败文案（null = 无错误；UI 直接展示）。 */
        val proposalError: String? = null,
    ) {
        /** 待答技能题（!answered ∧ 无 my_verdict；改票重进不重复打扰）。 */
        val pendingSkills: List<SkillFeedbackItem>
            get() = skillToday?.pendingItems ?: emptyList()

        /** 当前技能题（阶段 = Skill 时按队列下标取）。 */
        val currentSkill: SkillFeedbackItem?
            get() = (phase as? DailyQuizPhase.Skill)?.let { pendingSkills.getOrNull(it.index) }
    }

    /** 一次性提交结果事件（发币数 / 剩余额度 / 失败），由 UI 消费弹提示。 */
    sealed interface TraitQuizEvent {
        /** 特性提交成功；[awarded] 为发币数（0 = 复评不发币）。 */
        data class TraitSubmitted(val awarded: Int) : TraitQuizEvent

        /** 技能提交成功；[coins] = 基础 + 理由奖励合计（0 = 改票不弹币 toast）。 */
        data class SkillSubmitted(val coins: Int, val spontaneousRemaining: Int?) : TraitQuizEvent

        /** 公式提案提交成功（收件箱 pending；不直接改分）。 */
        data object ProposalSubmitted : TraitQuizEvent

        /** 提交失败（网络 / 已答过等）。 */
        data object SubmitFailed : TraitQuizEvent
    }

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    private val _events = MutableSharedFlow<TraitQuizEvent>(extraBufferCapacity = 1)
    val events: SharedFlow<TraitQuizEvent> = _events.asSharedFlow()

    /** 会话级守卫：本进程至多拉一次（与 Web fetchedThisSession 同语义）。 */
    private var fetchedThisProcess = false

    init {
        viewModelScope.launch {
            authRepository.sessionFlow.collect { session ->
                if (session == null || fetchedThisProcess) return@collect
                fetchedThisProcess = true
                // 当日已跳过（持久化标记）→ 连 today 都不发，静默到次日。
                if (isDismissedToday()) return@collect
                val token = authRepository.getAccessTokenValue() ?: return@collect
                // 账号级「不再弹出每日评价」→ 关闭则连 today 都不拉。
                if (isOptedOut()) return@collect

                val traitQuiz = traitQuizRepository.fetchToday(token)
                val skillToday = skillFeedbackRepository.fetchToday(token)
                val scoreMap = runCatching {
                    petDimensionScoresRepository.loadSkillScores()
                        .mapValues { it.value.score }
                }.getOrDefault(emptyMap())

                // ADR-462 D3：任一类有题即弹（撤销「无特性题 → 整窗不出现」）。
                val traitPending = traitQuiz?.trait != null && !traitQuiz.answered
                val skillCount = skillToday?.pendingItems?.size ?: 0
                val phase = DailyQuizQueue.initial(traitPending, skillCount) ?: return@collect
                Log.i(
                    TAG,
                    "[TraitQuiz] 每日窗口开窗 traitPending=$traitPending skills=$skillCount phase=$phase",
                )
                _uiState.value = UiState(
                    traitQuiz = traitQuiz,
                    skillToday = skillToday,
                    phase = phase,
                    scoreMap = scoreMap,
                )
            }
        }
    }

    /**
     * 账号级「不再弹出每日评价」判定（2026-11-26；ADR-462 沿用整体开关，不做细分）。
     *
     * 先用服务端 `/settings/ui-hints` 对齐本地镜像（换设备 / 重装后恢复），
     * 拉取失败或未登录保持本地镜像（降级不回退，L1-019）；键缺席 = 用户未关闭。
     */
    private suspend fun isOptedOut(): Boolean {
        runCatching {
            val remote = authRepository.authedGet(ServerConfig.UI_HINTS)
            val remoteValue = remote.get(UI_HINT_DAILY_QUIZ_OPT_OUT)
                ?.takeIf { it.isJsonPrimitive }
                ?.asBoolean
            if (remoteValue != null) {
                SettingsDataStore.setDailyQuizOptOut(context, remoteValue)
            }
        }.onFailure { Log.d(TAG, "[TraitQuiz] ui-hints 同步跳过: ${it.message}") }
        return SettingsDataStore.isDailyQuizOptOut(context)
    }

    /** 选中档位（再次点击同档 = 保持选中，对齐 Web setSelected 单选语义）。 */
    fun selectTier(tier: Int) {
        _uiState.value = _uiState.value.copy(selectedTier = tier)
    }

    /** 选中三态判断（低了/准/高了；文案由服务端 verdict_labels 下发）。 */
    fun selectVerdict(verdict: String) {
        if (!SkillFeedbackVerdict.isValid(verdict)) return
        _uiState.value = _uiState.value.copy(selectedVerdict = verdict)
    }

    /** 理由输入（200 字上限，与提交契约一致）。 */
    fun updateReason(reason: String) {
        _uiState.value = _uiState.value.copy(reason = reason.take(200))
    }

    /** 跳过 / 关闭：清空弹窗态 + 持久化当日日期（当日跨进程不再拉取不再弹）。 */
    fun dismiss() {
        prefs().edit().putString(KEY_DISMISSED_DATE, todayString()).apply()
        _uiState.value = UiState(scoreMap = _uiState.value.scoreMap)
    }

    /** 提交当日特性作答（未选档 / 提交中 / 未登录忽略）。成功后进技能队列或收尾。 */
    fun submit() {
        val state = _uiState.value
        val tier = state.selectedTier ?: return
        if (state.phase != DailyQuizPhase.Trait || state.submitting) return
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            _uiState.value = state.copy(submitting = true)
            try {
                val result = traitQuizRepository.answer(tier, token)
                _events.emit(TraitQuizEvent.TraitSubmitted(awarded = result.awarded))
                _uiState.value = _uiState.value.copy(
                    submitting = false,
                    selectedTier = null,
                    phase = DailyQuizQueue.afterTrait(state.pendingSkills.size),
                )
            } catch (e: Exception) {
                Log.w(TAG, "[TraitQuiz] 特性提交失败: ${e.message}")
                _uiState.value = _uiState.value.copy(submitting = false)
                _events.emit(TraitQuizEvent.SubmitFailed)
            }
        }
    }

    /**
     * 提交当前技能题（source=daily；服务端校验当日分配）。
     *
     * `seen_score` = 综合分（D7 评价对象）；综合分缺席（旧服务端）→ 回落本地合模分，
     * 此时 `seen_version` 也回落本地产物版本（票不进校正样本，显式降级）。
     */
    fun submitSkill() {
        val state = _uiState.value
        val phase = state.phase as? DailyQuizPhase.Skill ?: return
        val item = state.pendingSkills.getOrNull(phase.index) ?: return
        val verdict = state.selectedVerdict ?: return
        // 2026-12-25：本地评分表按协议 id 建键；服务端题面仍给旧 7999xxx id → 查分前归一。
        val localScore = state.scoreMap[SkillNameFixes.canonicalGameId(item.skillId.toInt()).toLong()]
        val seenScore = item.composite?.compositeScore ?: localScore ?: return
        val seenVersion = item.composite?.anchor
            ?: petDimensionScoresRepository.skillScoresVersion()
            ?: "unknown"
        if (state.submitting) return
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            _uiState.value = state.copy(submitting = true)
            try {
                val result = skillFeedbackRepository.submit(
                    skillId = item.skillId,
                    verdict = verdict,
                    reason = state.reason.ifBlank { null },
                    seenScore = seenScore,
                    seenVersion = seenVersion,
                    source = "daily",
                    token = token,
                )
                Log.i(
                    TAG,
                    "[TraitQuiz] 技能提交 skill=${item.skillId} awarded=${result.awarded} " +
                        "bonus=${result.reasonBonusAwarded} samples=${result.composite?.samples}",
                )
                _events.emit(
                    TraitQuizEvent.SkillSubmitted(
                        coins = result.totalCoins,
                        spontaneousRemaining = result.spontaneousRemaining,
                    ),
                )
                _uiState.value = _uiState.value.copy(
                    submitting = false,
                    selectedVerdict = null,
                    reason = "",
                    reveal = result,
                    phase = DailyQuizQueue.afterSkillSubmit(phase.index, result),
                )
            } catch (e: Exception) {
                Log.w(TAG, "[TraitQuiz] 技能提交失败: ${e.message}")
                _uiState.value = _uiState.value.copy(submitting = false)
                _events.emit(TraitQuizEvent.SubmitFailed)
            }
        }
    }

    /** 揭晓后进下一题（最后一题 → 收尾；收尾态由 UI 直接关闭弹窗）。 */
    fun nextSkill() {
        val state = _uiState.value
        val phase = state.phase as? DailyQuizPhase.Reveal ?: return
        _uiState.value = state.copy(
            phase = DailyQuizQueue.afterReveal(phase.index, state.pendingSkills.size),
            reveal = null,
        )
    }

    // ── 公式提案（ADR-462 D6 · B62） ─────────────────────────────────

    /** 打开提案弹窗（问号面板入口；仅当前技能有组合锚时可用）。 */
    fun openProposal() {
        val item = _uiState.value.currentSkill ?: return
        if (item.composite?.anchor == null) return
        _uiState.value = _uiState.value.copy(proposalOpen = true, proposalError = null)
    }

    /** 关闭提案弹窗（保留输入由组件内部持有，重开即清空——与 Web 表单一致）。 */
    fun closeProposal() {
        _uiState.value = _uiState.value.copy(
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
        val state = _uiState.value
        val anchor = state.currentSkill?.composite?.anchor ?: return
        if (state.proposalSubmitting) return
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            _uiState.value = state.copy(proposalSubmitting = true, proposalError = null)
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
                Log.i(TAG, "[TraitQuiz] 公式提案已提交 type=$type target=$target")
                _events.emit(TraitQuizEvent.ProposalSubmitted)
                _uiState.value = _uiState.value.copy(
                    proposalOpen = false,
                    proposalSubmitting = false,
                    proposalError = null,
                )
            } catch (e: Exception) {
                Log.w(TAG, "[TraitQuiz] 公式提案提交失败: ${e.message}")
                _uiState.value = _uiState.value.copy(
                    proposalSubmitting = false,
                    proposalError = e.message ?: "submit_failed",
                )
            }
        }
    }

    private fun prefs() = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun isDismissedToday(): Boolean =
        prefs().getString(KEY_DISMISSED_DATE, null) == todayString()

    /** 本地日期（ISO yyyy-MM-dd；跨日字符串不匹配即自然重置）。 */
    private fun todayString(): String = LocalDate.now().toString()

    companion object {
        private const val TAG = "TraitQuiz"
        private const val PREFS_NAME = "daily_dialog_dismiss"
        private const val KEY_DISMISSED_DATE = "trait_quiz_dismissed_date_v1"

        /** 账号级「不再弹出每日评价」在 /settings/ui-hints 扁平 blob 里的键（与 Web 同键）。 */
        private const val UI_HINT_DAILY_QUIZ_OPT_OUT = "daily_quiz_opt_out"
    }
}
