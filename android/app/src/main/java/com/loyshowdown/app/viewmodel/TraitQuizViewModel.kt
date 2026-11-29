package com.loyshowdown.app.viewmodel

import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.TraitQuizToday
import com.loyshowdown.core.data.repository.AuthRepository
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
 * 每日特性快评弹窗 ViewModel（ADR-075 AD-7 · Android 端）。
 *
 * 触发语义（对齐 Web TraitQuizDialog）：
 * - 登录态建立（冷启动会话恢复 / 显式登录）后拉一次 GET today；
 * - **一次进程至多拉一次**（会话级守卫，不循环打扰）；
 * - **以服务端 answered 字段为唯一「已完成」依据，不写本地已答标记**
 *   （已答 / 未登录 / 网络失败 / 无题均不弹，次日自然再来）；
 * - **无题态（`trait == null`，2026-11-26）**：题库评满且无已生效公告变动 → 不弹；
 * - **账号级开关（2026-11-26）**：设置「不再弹出每日特性评价」（`daily_quiz_opt_out`，
 *   账号级 /settings/ui-hints + DataStore 镜像）→ 连 GET today 都不发；
 * - 每日窗口**只含特性题**：技能公式分校准题自 2026-11-26 起撤出每日通道
 *   （图鉴/技能详情的自发反馈入口仍在）。
 * - **「跳过/关闭」持久化当日日期（SharedPreferences 单槽位）**：当日跨进程不再
 *   弹（2026-10-25 用户口径「Skip 需要当日持久化」；此前仅进程内存，force-stop
 *   重进复弹）。次日日期不匹配自然重置，服务端 answered 语义不受影响。
 *
 * 提交结果以一次性事件外发（发币 toast 文案与 i18n 归 UI 层，L1-003）。
 *
 * ✅ 符合 L1-005（状态容器单一来源）、L2-017（非阻塞 suspend）
 */
@HiltViewModel
class TraitQuizViewModel @Inject constructor(
    private val traitQuizRepository: TraitQuizRepository,
    private val authRepository: AuthRepository,
    @ApplicationContext private val context: Context,
) : ViewModel() {

    /** UI 状态：当日题目（null = 不弹窗）+ 选中档位 + 提交中。 */
    data class UiState(
        val quiz: TraitQuizToday? = null,
        val selectedTier: Int? = null,
        val submitting: Boolean = false,
    )

    /** 一次性提交结果事件（发币数 / 失败），由 UI 消费弹 toast。 */
    sealed interface TraitQuizEvent {
        /** 提交成功；[awarded] 为发币数（0 = 复评不发币）。 */
        data class Submitted(val awarded: Int) : TraitQuizEvent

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
                // 当日已跳过（持久化标记）→ 连 GET today 都不发，静默到次日。
                if (isDismissedToday()) return@collect
                val token = authRepository.getAccessTokenValue() ?: return@collect
                // 账号级「不再弹出每日特性评价」（2026-11-26）：关闭则连 today 都不拉。
                if (isOptedOut()) return@collect
                val today = traitQuizRepository.fetchToday(token) ?: return@collect
                // 无题（评满且无已生效公告变动）或当日已答 → 不弹。
                if (today.trait == null || today.answered) return@collect
                _uiState.value = UiState(quiz = today)
            }
        }
    }

    /**
     * 账号级「不再弹出每日特性评价」判定（2026-11-26）。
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

    /** 跳过 / 关闭：清空弹窗态 + 持久化当日日期（当日跨进程不再拉取不再弹）。 */
    fun dismiss() {
        prefs().edit().putString(KEY_DISMISSED_DATE, todayString()).apply()
        _uiState.value = UiState()
    }

    /** 提交当日作答（未选档 / 提交中 / 未登录忽略）。结果经 [events] 外发，成功后关闭弹窗。 */
    fun submit() {
        val state = _uiState.value
        val tier = state.selectedTier ?: return
        if (state.submitting) return
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            _uiState.value = state.copy(submitting = true)
            val event = try {
                TraitQuizEvent.Submitted(awarded = traitQuizRepository.answer(tier, token).awarded)
            } catch (e: Exception) {
                TraitQuizEvent.SubmitFailed
            }
            _events.emit(event)
            _uiState.value = UiState()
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
        /** 账号级「不再弹出每日特性评价」在 /settings/ui-hints 扁平 blob 里的键（与 Web 同键）。 */
        private const val UI_HINT_DAILY_QUIZ_OPT_OUT = "daily_quiz_opt_out"
    }
}
