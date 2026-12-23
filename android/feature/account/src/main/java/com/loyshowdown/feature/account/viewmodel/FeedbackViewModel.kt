package com.loyshowdown.feature.account.viewmodel

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonObject
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.model.FeedbackItem
import com.loyshowdown.core.data.model.FeedbackMessage
import com.loyshowdown.core.data.model.FeedbackScreenshotData
import com.loyshowdown.core.data.model.FeedbackSubmitRequest
import com.loyshowdown.core.data.model.FeedbackType
import com.loyshowdown.core.data.model.ProposalSummary
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.FeedbackRepository
import com.loyshowdown.core.data.repository.ProposalRepository
import com.loyshowdown.feature.account.util.ImageCompressor
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 反馈 ViewModel —— 登录门禁 + Tab1 提交（含截图）+ Tab2 我的提交（反馈+提案统一时间线）。
 *
 * 实际实现效果（2026-08-23 / 2026-09-01 P0-8 合并时间线）：
 * - Tab1 提交：POST /feedback（requireAuth），body 字段 snake_case
 *   （feedback_type / description / env_info / screenshots[{data, filename}]）；
 *   截图最多 5 张、单张 ≤ 2MB（超限拦截），图片压缩至 1920px/JPEG 85 后 base64 编码；
 *   env_info 自动采集（App 版本 / 设备型号 / 系统版本 / 网络状态，采集失败不阻断提交）；
 *   提交成功标记 isSubmitted + submitMessage（含服务端 possible_duplicate_of 重复提示）。
 * - Tab2 我的提交（2026-09-01 对齐 Flutter MySubmissionsTimelineView）：
 *   并行加载我的反馈（GET /feedback/mine）+ 我的提案（GET /data-proposals/mine），
 *   合并为统一时间线按创建时间倒序；类型筛选 chips（全部/反馈/提案）；
 *   pending_verification 反馈卡展示「确认已解决 / 未解决」（PUT /feedback/{id}/confirm|reopen）；
 *   pending 提案卡展示「撤回提案」（DELETE /data-proposals/{id}，二次确认）。
 * - 登录门禁：isLoggedIn 由 AuthRepository.isLoggedIn() 计算，未登录 UI 层显示登录引导。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-013（网络 IO 收敛 Repository）、
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（suspend + Dispatchers.IO）
 */
@HiltViewModel
class FeedbackViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val feedbackRepository: FeedbackRepository,
    private val proposalRepository: ProposalRepository,
    @ApplicationContext private val context: Context,
) : ViewModel() {

    companion object {
        /** 截图最大数量（与服务端 _maxScreenshots 一致，对齐 Flutter）。 */
        const val MAX_SCREENSHOTS = 5

        /** 单张截图最大字节数（2MB，与服务端 _maxScreenshotBytes 一致）。 */
        const val MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024

        /** 截图最长边压缩尺寸（对齐 Flutter image_picker maxWidth/maxHeight 1920）。 */
        private const val SCREENSHOT_MAX_DIM = 1920

        /** JPEG 压缩质量（对齐 Flutter imageQuality 85）。 */
        private const val SCREENSHOT_QUALITY = 85

        /** 时间线类型筛选（0=全部 1=反馈 2=提案，对齐 Flutter _TimelineFilter）。 */
        const val FILTER_ALL = 0
        const val FILTER_FEEDBACK = 1
        const val FILTER_PROPOSAL = 2
    }

    /** 已选截图（uri 用于预览，base64Data 于提交时嵌入请求体）。 */
    data class ScreenshotUi(
        val uri: Uri,
        val filename: String,
        val base64Data: String,
    )

    /** UI 状态。 */
    data class UiState(
        /** 是否已登录（登录门禁判断）。 */
        val isLoggedIn: Boolean = false,
        /** 当前 Tab：0 = 提交反馈，1 = 我的提交。 */
        val selectedTab: Int = 0,
        /**
         * 反馈/截图上送是否启用（合规清单 §3.2 / ADR-028 细粒度撤回开关）。
         * 默认跟随 SettingsDataStore.feedbackScreenshot（首启同意迁移值）；关闭时：
         * - addScreenshot 拦截（不收集）；
         * - submit 不附带截图并清空已选（删存量）。
         */
        val feedbackScreenshotEnabled: Boolean = true,
        // ── Tab1 提交 ──
        /** 反馈类型（4 类，对齐服务端 snake_case 枚举）。 */
        val category: FeedbackType = FeedbackType.dataError,
        /** 反馈内容。 */
        val content: String = "",
        /** 已选截图（最多 5 张）。 */
        val screenshots: List<ScreenshotUi> = emptyList(),
        /** 提交中。 */
        val isSubmitting: Boolean = false,
        /** 提交成功（UI 消费后 reset()）。 */
        val isSubmitted: Boolean = false,
        /** 提交成功提示文案（含可能重复提示）。 */
        val submitMessage: String? = null,
        /** 全局错误（SnackBar 展示）。 */
        val error: String? = null,
        /** 全局成功/提示消息（SnackBar 展示，如 Tab2 操作成功）。 */
        val toastMessage: String? = null,
        // ── Tab2 我的提交（反馈+提案统一时间线，P0-8 2026-09-01）──
        /** 我的反馈列表（按创建时间倒序）。 */
        val myFeedbacks: List<FeedbackItem> = emptyList(),
        /** 我的提案摘要列表（按创建时间倒序）。 */
        val myProposals: List<ProposalSummary> = emptyList(),
        /** 类型筛选（[FILTER_ALL]/[FILTER_FEEDBACK]/[FILTER_PROPOSAL]，对齐 Flutter _TimelineFilter）。 */
        val timelineFilter: Int = FILTER_ALL,
        /** 列表加载中。 */
        val isLoadingFeedbacks: Boolean = false,
        /** 是否已加载过（切换 Tab 不重复请求）。 */
        val feedbacksLoaded: Boolean = false,
        /** 列表加载错误。 */
        val feedbacksError: String? = null,
        /** 正在操作的反馈 ID（confirm/reopen 按钮 loading 态）。 */
        val actingFeedbackId: Int? = null,
        /** 正在撤回的提案 ID（撤回按钮 loading 态）。 */
        val withdrawingProposalId: Int? = null,
        // ── Tab2：反馈会话线程（ADR-461；同时只展开一条，避免时间线多份线程并发请求）──
        /** 当前展开对话的反馈 ID（null = 全部折叠）。 */
        val expandedFeedbackId: Int? = null,
        /** 当前展开反馈的消息列表（按 id 升序）。 */
        val threadMessages: List<FeedbackMessage> = emptyList(),
        /** 对话加载中。 */
        val isLoadingThread: Boolean = false,
        /** 对话加载/发送错误（卡片内联展示）。 */
        val threadError: String? = null,
        /** 回复输入框草稿。 */
        val replyDraft: String = "",
        /** 回复发送中。 */
        val isSendingReply: Boolean = false,
        /** ADR-523：官方消息「查看对话」直达目标（列表加载完成后自动展开该反馈线程并滚动到位）。 */
        val pendingFocusFeedbackId: Int? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        _uiState.value = _uiState.value.copy(isLoggedIn = authRepository.isLoggedIn())
        // 细粒度撤回开关（ADR-028）：订阅「反馈/截图上送」偏好，关闭即停收集。
        viewModelScope.launch {
            SettingsDataStore.feedbackScreenshotFlow(context).collect { enabled ->
                _uiState.value = _uiState.value.copy(feedbackScreenshotEnabled = enabled)
                if (!enabled) {
                    // 撤回即删本地存量（已选截图清空）。
                    _uiState.value = _uiState.value.copy(screenshots = emptyList())
                }
            }
        }
    }

    /** 刷新登录态（从登录页返回后调用，UI 门禁依据）。 */
    fun refreshLoginState() {
        _uiState.value = _uiState.value.copy(isLoggedIn = authRepository.isLoggedIn())
    }

    /** 切换 Tab（0 = 提交反馈，1 = 我的提交）。 */
    fun setTab(tab: Int) {
        _uiState.value = _uiState.value.copy(selectedTab = tab)
    }

    // ── Tab1：表单 ──

    /** 设置反馈类型（对齐服务端 FeedbackType 4 类）。 */
    fun setCategory(category: FeedbackType) {
        _uiState.value = _uiState.value.copy(category = category)
    }

    /** 设置反馈内容。 */
    fun setContent(content: String) {
        _uiState.value = _uiState.value.copy(content = content)
    }

    /**
     * 添加截图（ContentResolver 读取 → 压缩 ≤1920px/JPEG85 → base64）。
     *
     * 上限校验：最多 [MAX_SCREENSHOTS] 张、单张压缩后 ≤ [MAX_SCREENSHOT_BYTES]（超限行提示）。
     */
    fun addScreenshot(uri: Uri) {
        viewModelScope.launch {
            // 细粒度撤回（ADR-028）：反馈/截图上送关闭时禁止收集截图。
            if (!_uiState.value.feedbackScreenshotEnabled) {
                _uiState.value = _uiState.value.copy(error = "已关闭「反馈/截图上送」，请先在设置中开启")
                return@launch
            }
            if (_uiState.value.screenshots.size >= MAX_SCREENSHOTS) {
                _uiState.value = _uiState.value.copy(error = "最多 $MAX_SCREENSHOTS 张截图")
                return@launch
            }
            try {
                val (base64, filename) = withContext(Dispatchers.IO) {
                    val resolver = context.contentResolver
                    val bytes = resolver.openInputStream(uri)?.use { it.readBytes() }
                        ?: throw IllegalStateException("无法读取所选图片")
                    val compressed = compressImage(bytes, SCREENSHOT_MAX_DIM, SCREENSHOT_QUALITY)
                    if (compressed.size > MAX_SCREENSHOT_BYTES) {
                        throw IllegalStateException("截图大小不能超过 2MB，请重新选择")
                    }
                    val name = queryDisplayName(resolver, uri)
                        ?: "screenshot_${System.currentTimeMillis()}.jpg"
                    Base64.encodeToString(compressed, Base64.NO_WRAP) to name
                }
                _uiState.value = _uiState.value.copy(
                    screenshots = _uiState.value.screenshots + ScreenshotUi(uri, filename, base64),
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(error = e.message ?: "选择截图失败")
            }
        }
    }

    /** 移除指定位置的截图。 */
    fun removeScreenshot(index: Int) {
        _uiState.value = _uiState.value.copy(
            screenshots = _uiState.value.screenshots.filterIndexed { i, _ -> i != index },
        )
    }

    /**
     * 提交反馈（POST /feedback，requireAuth）。
     *
     * 流程（对齐 Flutter FeedbackSubmitNotifier.submitFeedback）：
     * 1. 校验登录态 + 内容非空；
     * 2. 自动采集 env_info（失败不阻断）；
     * 3. 构建 FeedbackSubmitRequest（含 screenshots base64）发送；
     * 4. 成功后置 isSubmitted + submitMessage（含服务端 possible_duplicate_of 重复提示），
     *    并刷新 Tab2 列表（对齐 Flutter invalidate myFeedbackListProvider）。
     */
    fun submit() {
        if (_uiState.value.isSubmitting) return
        viewModelScope.launch {
            val current = _uiState.value
            if (current.content.isBlank()) {
                _uiState.value = _uiState.value.copy(error = "请填写问题描述")
                return@launch
            }
            _uiState.value = _uiState.value.copy(isSubmitting = true, error = null)
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录后再提交反馈")
                // 细粒度撤回（ADR-028）：反馈/截图上送关闭时，提交不附带截图并清空已选（删存量）。
                val screenshots = if (_uiState.value.feedbackScreenshotEnabled) {
                    current.screenshots.takeIf { it.isNotEmpty() }?.map {
                        FeedbackScreenshotData(base64Data = it.base64Data, filename = it.filename)
                    }
                } else {
                    _uiState.value = _uiState.value.copy(screenshots = emptyList())
                    null
                }
                val result = feedbackRepository.submitFeedback(
                    FeedbackSubmitRequest(
                        feedbackType = current.category,
                        description = current.content.trim(),
                        envInfo = buildEnvInfo(),
                        screenshots = screenshots,
                    ),
                    token,
                )
                // 可能重复反馈额外提示（对齐 Flutter：基础成功提示 + 重复提示两条）。
                val message = result.message + (result.possibleDuplicateOf?.let {
                    "\n检测到您之前已提交过类似反馈（#$it），请勿重复提交"
                } ?: "")
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    isSubmitted = true,
                    submitMessage = message,
                )
                // 提交成功后刷新「我的提交」列表。
                if (_uiState.value.feedbacksLoaded) loadMyFeedbacks()
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    error = e.message ?: "提交失败，请稍后重试",
                )
            }
        }
    }

    /** 重置表单（提交成功后由 UI 调用）。 */
    fun reset() {
        _uiState.value = _uiState.value.copy(
            category = FeedbackType.dataError,
            content = "",
            screenshots = emptyList(),
            isSubmitting = false,
            isSubmitted = false,
            submitMessage = null,
        )
    }

    // ── Tab2：我的提交（反馈 + 提案统一时间线） ──

    /** 设置时间线类型筛选（对齐 Flutter _TimelineFilter：全部/反馈/提案）。 */
    fun setTimelineFilter(filter: Int) {
        _uiState.value = _uiState.value.copy(timelineFilter = filter)
    }

    /**
     * ADR-523：官方消息「查看对话」直达某条反馈。
     *
     * 切到「我的提交」Tab 并自动展开该反馈线程；若列表尚未加载，则记为 pending，
     * 待 [loadMyFeedbacks] 成功回填后自动展开并滚动到位（目标不在列表内则静默跳过）。
     */
    fun openFeedbackThread(id: Int) {
        val current = _uiState.value
        val keepFilter = if (current.timelineFilter == FILTER_PROPOSAL) FILTER_ALL else current.timelineFilter
        _uiState.value = current.copy(selectedTab = 1, timelineFilter = keepFilter)
        if (current.feedbacksLoaded) {
            if (current.myFeedbacks.any { it.id == id } && current.expandedFeedbackId != id) {
                toggleThread(id)
            }
        } else {
            _uiState.value = _uiState.value.copy(pendingFocusFeedbackId = id)
            loadMyFeedbacks()
        }
    }

    /** 加载我的反馈 + 提案列表（并行，任一失败降级为空列表不阻塞另一方）。 */
    fun loadMyFeedbacks() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoadingFeedbacks = true, feedbacksError = null)
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录")
                // 反馈（GET /feedback/mine）。
                val feedbacks = try {
                    feedbackRepository.getMyFeedbacks(token)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[FeedbackVM] 反馈加载失败，降级空列表: $e")
                    emptyList()
                }
                // 提案（GET /data-proposals/mine，P0-8 合并时间线）。
                val proposals = try {
                    proposalRepository.getMyProposalSummaries(token)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[FeedbackVM] 提案加载失败，降级空列表: $e")
                    emptyList()
                }
                val pendingFocus = _uiState.value.pendingFocusFeedbackId
                _uiState.value = _uiState.value.copy(
                    isLoadingFeedbacks = false,
                    myFeedbacks = feedbacks,
                    myProposals = proposals,
                    feedbacksLoaded = true,
                    pendingFocusFeedbackId = null,
                )
                // ADR-523：深链目标等到列表回填后再展开（不在列表内则忽略）。
                if (pendingFocus != null && feedbacks.any { it.id == pendingFocus }) {
                    toggleThread(pendingFocus)
                }
                Log.i("LoyShowdown", "[FeedbackVM] 我的提交加载完成: 反馈=${feedbacks.size}, 提案=${proposals.size}")
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isLoadingFeedbacks = false,
                    feedbacksError = e.message ?: "加载失败，请稍后重试",
                    pendingFocusFeedbackId = null,
                )
            }
        }
    }

    /** 确认反馈已解决（pending_verification → closed）。 */
    fun confirmFeedback(id: Int) = feedbackAction(id, action = "confirm", successMessage = "已确认解决")

    /** 反馈问题未解决（pending_verification → in_progress）。 */
    fun reopenFeedback(id: Int) = feedbackAction(id, action = "reopen", successMessage = "已重新打开")

    // ── Tab2：反馈会话线程（ADR-461）──

    /**
     * 展开 / 收起某条反馈的对话线程。
     *
     * 只允许同时展开一条（时间线场景，避免 N 份线程同时请求）；重复点击同一条 = 收起。
     */
    fun toggleThread(id: Int) {
        val current = _uiState.value
        if (current.expandedFeedbackId == id) {
            _uiState.value = current.copy(
                expandedFeedbackId = null,
                threadMessages = emptyList(),
                threadError = null,
                replyDraft = "",
                isLoadingThread = false,
            )
            return
        }
        _uiState.value = current.copy(
            expandedFeedbackId = id,
            threadMessages = emptyList(),
            threadError = null,
            replyDraft = "",
            isLoadingThread = true,
        )
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录")
                val messages = feedbackRepository.getMessages(id, token)
                // 用户可能已切到别的卡片：仅当仍展开同一条时回写。
                if (_uiState.value.expandedFeedbackId == id) {
                    _uiState.value = _uiState.value.copy(
                        isLoadingThread = false,
                        threadMessages = messages,
                    )
                }
            } catch (e: Exception) {
                if (_uiState.value.expandedFeedbackId == id) {
                    _uiState.value = _uiState.value.copy(
                        isLoadingThread = false,
                        threadError = e.message ?: "对话加载失败",
                    )
                }
            }
        }
    }

    /** 更新回复草稿（与服务端 4000 字上限同口径）。 */
    fun setReplyDraft(text: String) {
        _uiState.value = _uiState.value.copy(replyDraft = text.take(4000))
    }

    /**
     * 发送回复（POST /feedback/{id}/messages）。
     *
     * 成功后追加到线程并回写列表条目（服务端可能自动重开状态）；失败保留草稿供重试。
     */
    fun sendReply() {
        val current = _uiState.value
        val id = current.expandedFeedbackId ?: return
        val content = current.replyDraft.trim()
        if (content.isEmpty() || current.isSendingReply) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isSendingReply = true, threadError = null)
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录")
                val result = feedbackRepository.reply(id, content, token)
                if (_uiState.value.expandedFeedbackId == id) {
                    val latest = _uiState.value
                    _uiState.value = latest.copy(
                        isSendingReply = false,
                        threadMessages = latest.threadMessages + result.message,
                        replyDraft = "",
                        myFeedbacks = latest.myFeedbacks.map {
                            if (it.id == id) result.feedback else it
                        },
                        toastMessage = "回复已发送",
                    )
                }
            } catch (e: Exception) {
                if (_uiState.value.expandedFeedbackId == id) {
                    _uiState.value = _uiState.value.copy(
                        isSendingReply = false,
                        threadError = e.message ?: "发送失败，请稍后重试",
                    )
                }
            }
        }
    }

    /** 撤回提案（DELETE /data-proposals/{id}，仅 pending；成功后刷新列表）。 */
    fun withdrawProposal(id: Int) {
        if (_uiState.value.withdrawingProposalId != null) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(withdrawingProposalId = id)
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录")
                proposalRepository.withdrawProposal(id, token)
                _uiState.value = _uiState.value.copy(
                    withdrawingProposalId = null,
                    myProposals = _uiState.value.myProposals.map {
                        if (it.id == id) it.copy(status = "withdrawn", statusLabel = "已撤回") else it
                    },
                    toastMessage = "提案 #$id 已撤回",
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    withdrawingProposalId = null,
                    error = e.message ?: "撤回失败，请稍后重试",
                )
            }
        }
    }

    /** 通用 confirm/reopen（PUT /feedback/{id}/{action}，成功后更新列表条目）。 */
    private fun feedbackAction(id: Int, action: String, successMessage: String) {
        if (_uiState.value.actingFeedbackId != null) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(actingFeedbackId = id)
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw IllegalStateException("请先登录")
                val updated = if (action == "confirm") {
                    feedbackRepository.confirmFeedback(id, token)
                } else {
                    feedbackRepository.reopenFeedback(id, token)
                }
                _uiState.value = _uiState.value.copy(
                    actingFeedbackId = null,
                    myFeedbacks = _uiState.value.myFeedbacks.map { if (it.id == id) updated else it },
                    toastMessage = successMessage,
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    actingFeedbackId = null,
                    error = e.message ?: "操作失败，请稍后重试",
                )
            }
        }
    }

    // ── 通用 ──

    /** 清除全局错误（UI 消费后调用）。 */
    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }

    /** 清除全局提示消息（UI 消费后调用）。 */
    fun clearToast() {
        _uiState.value = _uiState.value.copy(toastMessage = null)
    }

    // ── 私有辅助 ──

    /**
     * 采集环境快照 JSON（对齐 Flutter environment_snapshot.toJsonString）：
     * {"app_version", "build_number", "device_model", "os_version", "network"}。
     * 采集失败返回 null（不阻断提交）。
     */
    private fun buildEnvInfo(): String? = try {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val active = cm?.activeNetwork
        val caps = active?.let { cm.getNetworkCapabilities(it) }
        val network = when {
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true -> "wifi"
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true -> "cellular"
            else -> "unknown"
        }
        JsonObject().apply {
            // P3-5 迁移 account 域后不可访问 app.BuildConfig，改用 PackageManager
            // 读取版本（系统 API，feature 模块可直接用，行为等价）。
            val pkgInfo = try {
                context.packageManager.getPackageInfo(context.packageName, 0)
            } catch (_: Exception) {
                null
            }
            addProperty("app_version", pkgInfo?.versionName ?: "")
            addProperty("build_number", pkgInfo?.versionCode?.toString() ?: "0")
            addProperty("device_model", android.os.Build.MODEL)
            addProperty("os_version", "Android ${android.os.Build.VERSION.RELEASE}")
            addProperty("network", network)
        }.toString()
    } catch (e: Exception) {
        Log.w("LoyShowdown", "[FeedbackViewModel] #WARN env snapshot failed: $e")
        null
    }

    /**
     * 压缩图片：等比缩放至最长边 [maxDim] 后按 JPEG [quality] 编码。
     * 原图不超限时原样返回（避免无谓解码重编码）。
     */
    /**
     * 截图压缩：委托共用工具 [ImageCompressor]（L2-011，与头像上送同一实现）。
     * 无法解码时保持原字节（反馈截图宁大不丢，超限由大小校验拦截）。
     */
    private fun compressImage(bytes: ByteArray, maxDim: Int, quality: Int): ByteArray =
        ImageCompressor.compressToJpeg(bytes, maxDim, quality, skipIfSmall = true) ?: bytes

    /** 查询 ContentResolver 中的显示文件名（失败返回 null）。 */
    private fun queryDisplayName(resolver: ContentResolver, uri: Uri): String? = try {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    } catch (_: Exception) {
        null
    }
}
