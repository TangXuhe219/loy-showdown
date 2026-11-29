package com.loyshowdown.app.viewmodel

import android.app.Application
import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.app.R
import com.loyshowdown.app.service.AppUpdateManager
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.UnreadBadgeStore
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * 壳层 ViewModel（S1 壳层基建，2026-09-16）—— 启动链路跨页面横切状态的单一容器。
 *
 * 对齐 Flutter main.dart MainShell initState 的启动时序（分层收敛到状态层，UI 仅渲染）：
 * - **每日启动页**（对齐 splash_provider）：每日首次启动展示 1.5s，日期标记
 *   yyyy-MM-dd 持久化；同日再启动立即跳过；检查异常不阻断主流程。
 * - **会话过期提示**（对齐 main.dart:752-760）：会话从非空 → null 且非主动登出
 *   （[AuthRepository.lastSessionEndReason] 区分）时发一次提示。
 * - **邮箱验证提醒**（对齐 main.dart:805-827）：会话建立（显式登录 + 冷启动恢复）
 *   且邮箱未绑定时每进程弹一次引导。
 *   [L1-019 临时债·S1-EMAIL-VERIFIED]：`emailVerified` 字段当前未建模（AuthRepository.Account
 *   无该字段，服务端 /auth/me 亦未下发），本提醒以「email 为空」近似判定——只能覆盖
 *   「未绑定」、覆盖不了「已绑定未验证」。收敛路径 = S3 会话域在 Account 建模
 *   emailVerified（服务端下发该字段）后，判定改为 `email == null || !emailVerified`。
 * - **未读角标 30s 轮询**（对齐 main.dart:895-902）：仅登录态每 30s 全量刷新；
 *   前台恢复时立即刷新并重启轮询，退后台暂停（对齐 didChangeAppLifecycleState）。
 * - **更新检查**：启动自动检查（失败静默）+ 决策流透传给壳层弹窗，见 [AppUpdateManager]。
 *
 * ✅ 符合 L1-003/L1-005/L1-014（状态容器，UI 零业务逻辑）
 */
@HiltViewModel
class ShellViewModel @Inject constructor(
    private val application: Application,
    private val authRepository: AuthRepository,
    private val unreadBadgeStore: UnreadBadgeStore,
    /** ADR-048：运营埋点（页面浏览 + 前后台事件；壳层横切，UI 不直连仓库）。 */
    private val eventTrackRepository: EventTrackRepository,
    val appUpdateManager: AppUpdateManager,
    @ApplicationContext private val appContext: Context,
    /** B 方案：待重启数据判定（hotfix_data_build_id vs applied_data_build_id）。 */
    private val petRepository: com.loyshowdown.core.data.repository.PetRepository,
) : ViewModel() {

    // ── 数据热更「已就绪待重启」（B 方案） ────────────────────
    // 来源①：启动时查持久键（上次进程下载完但一直没重启）；来源②：本进程下载完成信号。
    private val _pendingDataBuildId = MutableStateFlow<String?>(null)
    val pendingDataBuildId: StateFlow<String?> = _pendingDataBuildId.asStateFlow()

    /** 立即重启应用，让已就绪的数据包生效（下载 → 校验 → 落盘已完成）。 */
    fun restartForPendingData() {
        com.loyshowdown.app.service.AppRestarter.restart(appContext)
    }

    /** 用户选择「稍后」：本次进程内不再提示（下次启动仍按持久判据提示）。 */
    fun dismissPendingData() {
        _pendingDataBuildId.value = null
    }

    // ── 每日启动页（对齐 splash_provider 日期标记语义） ──────────

    private val splashPrefs =
        application.getSharedPreferences("shell_ui_prefs", Context.MODE_PRIVATE)

    private val _splashVisible = MutableStateFlow(false)
    val splashVisible: StateFlow<Boolean> = _splashVisible.asStateFlow()

    init {
        initSplash()
        observeSession()
        startUnreadPolling()
        observePendingDataHotfix()
        // 启动更新检查：失败静默（离线可用，不阻断本地数据包），DEBUG 构建内部跳过。
        appUpdateManager.startupCheck()
    }

    /**
     * B 方案：跟踪「数据包已下载、待重启生效」状态。
     *
     * ① 持久判据：`hotfix_data_build_id` 非空且 != `applied_data_build_id`
     *    （覆盖「上次进程下载完但用户一直没重启」的场景）；
     * ② 进程内信号：[DataPackageUpdater.pendingReady]（本次下载完成即提示）。
     *
     * 失败静默：读不到键按「无待生效」处理，不打扰用户。
     */
    private fun observePendingDataHotfix() {
        viewModelScope.launch {
            runCatching { petRepository.pendingHotfixBuildId() }
                .getOrNull()?.let { _pendingDataBuildId.value = it }
        }
        viewModelScope.launch {
            com.loyshowdown.app.service.DataPackageUpdater.pendingReady.collect { ready ->
                if (!ready || _pendingDataBuildId.value != null) return@collect
                runCatching { petRepository.pendingHotfixBuildId() }
                    .getOrNull()?.let { _pendingDataBuildId.value = it }
            }
        }
    }

    private fun initSplash() {
        try {
            val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
            if (splashPrefs.getString(KEY_SPLASH_LAST_SHOWN_DATE, null) == today) {
                _splashVisible.value = false
                return
            }
            _splashVisible.value = true
            viewModelScope.launch {
                delay(SPLASH_DURATION_MS)
                // 写入日期标志（失败不阻断隐藏：下次启动仍会展示，体验可接受）。
                runCatching {
                    splashPrefs.edit().putString(KEY_SPLASH_LAST_SHOWN_DATE, today).apply()
                }
                _splashVisible.value = false
            }
        } catch (_: Exception) {
            // 检查失败：不展示 splash，不阻断主流程（对齐 splash_provider 异常兜底）。
            _splashVisible.value = false
        }
    }

    // ── 会话过期提示 + 邮箱验证提醒（同一会话流的两个消费分支） ──

    /** 会话过期提示（一次性；UI 消费后调 [consumeSessionExpired] 清空）。 */
    private val _sessionExpiredMessage = MutableStateFlow<String?>(null)
    val sessionExpiredMessage: StateFlow<String?> = _sessionExpiredMessage.asStateFlow()

    /** 邮箱验证提醒弹窗可见性（每进程至多一次，对齐 _emailVerificationReminderShown）。 */
    private val _showEmailReminder = MutableStateFlow(false)
    val showEmailReminder: StateFlow<Boolean> = _showEmailReminder.asStateFlow()

    private var emailReminderShown = false

    private fun observeSession() {
        viewModelScope.launch {
            var previous = authRepository.sessionFlow.value
            authRepository.sessionFlow.collect { next ->
                // 会话过期：非空 → null 且非主动登出（对齐 Flutter Authenticated→Unauthenticated
                // 且 reason 非主动登出才提示）。companion 成员须以类名访问（实例访问不解析）。
                if (previous != null && next == null &&
                    AuthRepository.lastSessionEndReason != AuthRepository.SESSION_END_USER_LOGOUT
                ) {
                    _sessionExpiredMessage.value =
                        appContext.getString(R.string.shell_session_expired)
                }
                // 邮箱验证提醒：会话建立（登录 + 冷启动恢复）时判定，每进程一次。
                if (next != null && !emailReminderShown) {
                    emailReminderShown = true
                    // [L1-019 临时债·S1-EMAIL-VERIFIED] 近似判定见类注释。
                    if (next.account.email.isNullOrBlank()) {
                        _showEmailReminder.value = true
                    }
                }
                previous = next
            }
        }
    }

    fun consumeSessionExpired() {
        _sessionExpiredMessage.value = null
    }

    fun dismissEmailReminder() {
        _showEmailReminder.value = false
    }

    // ── 底部导航沉浸模式（ADR-051 AD-3；用户设置，壳层横切） ──────────
    // 经本 VM 转发，UI 不直连 DataStore（L1-005）。默认开启：关闭后底栏恒显示，
    // 自动隐藏（内容前进→隐藏 / 回看→显示）全部不生效。

    /** 沉浸模式开关（默认 true）。壳层底栏装配期消费。 */
    val immersiveBottomNav: StateFlow<Boolean> =
        SettingsDataStore.immersiveBottomNavFlow(appContext)
            .stateIn(viewModelScope, SharingStarted.Eagerly, true)

    /** 设置页开关写入。 */
    fun setImmersiveBottomNav(enabled: Boolean) {
        viewModelScope.launch { SettingsDataStore.setImmersiveBottomNav(appContext, enabled) }
    }

    // ── 未读角标 30s 轮询（仅登录态；前台恢复立即刷新） ──────────

    private var unreadPollJob: Job? = null

    private fun startUnreadPolling() {
        if (unreadPollJob?.isActive == true) return
        unreadPollJob = viewModelScope.launch {
            while (isActive) {
                // 未登录时 refresh() 内部自清空，无无效网络请求（对齐参考端 Provider 兜底）。
                if (authRepository.getAccessTokenValue() != null) {
                    unreadBadgeStore.refresh()
                }
                delay(UNREAD_POLL_INTERVAL_MS)
            }
        }
    }

    private fun stopUnreadPolling() {
        unreadPollJob?.cancel()
        unreadPollJob = null
    }

    /** App 回到前台（壳层生命周期观察转发）：立即刷新 + 恢复轮询。 */
    fun onAppResume() {
        if (authRepository.getAccessTokenValue() != null) {
            unreadBadgeStore.refresh()
        }
        startUnreadPolling()
        // ADR-048 K-2：前后台事件（L0 会话层）。复用同一生命周期观察点，不另建 observer
        // （多观察者会让「进后台」这类时序判断出现分歧点）。
        eventTrackRepository.onForeground()
    }

    /** App 进入后台（壳层生命周期观察转发）：暂停轮询，节省电量/流量。 */
    fun onAppPause() {
        stopUnreadPolling()
        // ADR-048 K-2：进后台事件 + 顺带 flush（队列尽快落盘，降低进程被回收丢数据的窗口）。
        eventTrackRepository.onBackground()
    }

    /**
     * 路由变化（ADR-048 K-2 页面浏览埋点）。
     *
     * `route` 取自 NavHost 的 `currentDestination.route`——它是**路由模板**
     * （如 `pet_detail/{petId}`）而非实际路径，天然基数有界，无需再做归一化。
     * 首帧 `currentDestination` 为 null 时忽略（NavGraph 未就绪）。
     */
    fun onRouteChanged(route: String?) {
        if (route.isNullOrBlank()) return
        eventTrackRepository.trackPageView(route)
    }

    // ── 更新检查中转 ─────────────────────────────────────────

    /** 护栏弹窗「重试」：用户主动重触发检查（手动语义，跳过退避）。 */
    fun retryUpdateCheck() {
        viewModelScope.launch { appUpdateManager.checkNow() }
    }

    companion object {
        /** splash 展示时长（用户确认 1.5s，对齐 splash_provider SplashConfig.duration）。 */
        private const val SPLASH_DURATION_MS = 1500L

        /** 未读轮询间隔（对齐 Flutter _unreadPollInterval = 30s）。 */
        private const val UNREAD_POLL_INTERVAL_MS = 30_000L

        private const val KEY_SPLASH_LAST_SHOWN_DATE = "splash_last_shown_date"
    }
}
