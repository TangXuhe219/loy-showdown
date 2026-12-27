package com.loyshowdown.app.viewmodel

import android.app.Application
import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.constants.PrivacyPolicy
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.SkillGroupMode
import com.loyshowdown.app.service.AppUpdateManager
import com.loyshowdown.app.service.LanguageManager
import com.loyshowdown.app.service.LogBundleUploader
import com.loyshowdown.core.data.api.SettingsApi
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.BattleUploadRepository
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.app.service.AvatarTruthStore
import com.loyshowdown.app.service.SampleContributor
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import com.google.gson.JsonObject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 设置 ViewModel — 管理应用主题、语言、动画、战斗设置、缓存与更新检查。
 *
 * 对齐 Flutter settings_page（2026-08-20）：
 * - 主题/语言/动画：DataStore 持久化（原有）
 * - 战斗设置：allowAiOpponent / acceptChallenge（新增，DataStore 持久化，
 *   对齐 Flutter battle_settings_provider）
 * - 缓存清理：计算 cacheDir 等目录总大小 + 一键清理（对齐 CacheCleanerService）
 * - 更新检查：ServerApi.checkUpdate（对齐 Flutter update_check_provider）
 * - 登录态：AuthRepository.isLoggedIn（账号安全/隐私设置入口判断）
 *
 * ✅ 符合 L1-008（配置集中管理）、L2-015~018（Kotlin 编码）
 */
@HiltViewModel
internal class SettingsViewModel @Inject constructor(
    private val application: Application,
    private val settingsApi: SettingsApi,
    private val authRepository: AuthRepository,
    private val battleUploadRepository: BattleUploadRepository,
    /** ADR-048：运营埋点仓库（同意状态变化时同步门禁：撤回清队、同意起算上报起点）。 */
    private val eventTrackRepository: EventTrackRepository,
    /** 样本贡献器（ADR-028：开关撤回时清空本地样本队列）。 */
    private val sampleContributor: SampleContributor,
    /** 应用更新检查管理器（S1 壳层 P1-1：手动检查与启动检查共用同一决策容器）。 */
    private val appUpdateManager: AppUpdateManager,
    /** ADR-365：一键日志包上传（设置页入口；反馈问题时可一键取证）。 */
    private val logBundleUploader: LogBundleUploader,
) : ViewModel() {

    /** 主题模式枚举 */
    enum class ThemeMode {
        LIGHT, DARK, SYSTEM,
    }

    /** UI 状态 */
    data class UiState(
        val themeMode: ThemeMode = ThemeMode.SYSTEM,
        /** ADR-274：当前主题包 id（默认 builtin.mist；未知 id 由 ThemeRegistry 回落）。 */
        val themePackId: String = "builtin.mist",
        /** ADR-274 A8：字体族档（null = 用主题包自身设定）。 */
        val themeFontFamily: String? = null,
        /** ADR-274 A9：动效倍率（null = 用主题包自身设定；0 = 关闭动效）。 */
        val themeMotionScale: Float? = null,
        val language: String = "zh-CN",
        val enableAnimations: Boolean = true,
        /** ADR-051：底部导航沉浸模式（默认开启；关闭后底栏恒显示）。 */
        val immersiveBottomNav: Boolean = true,
        /** 技能选择器分类方式（2026-10-04）：learn_method 按习得方式 / category 按技能类型（血脉单列）。 */
        val skillGroupMode: SkillGroupMode = SkillGroupMode.LEARN_METHOD,
        // ── 战斗设置（对齐 Flutter battleSettings） ──
        val allowAiOpponent: Boolean = false,
        val acceptChallenge: Boolean = true,
        val battleSettingsLoaded: Boolean = false,
        /**
         * 悬浮战斗面板形态（2026-11-03 P1.4）：`a` = 五区单序列（默认，对齐 Windows 发版档）
         * / `b` = ADR-206 三页。设置页「面板形态」切换后立即生效（浮窗订阅同一 DataStore）。
         */
        val overlayPanelForm: String = "a",
        // ── 隐私设置（对齐 Flutter privacySettingsProvider，仅登录可见） ──
        val hideLeaderboard: Boolean = false,
        /** ADR-089：云同步阵容训练贡献（opt-out 政策 ⇒ 默认允许 = true；服务端存 opt_out 取反）。 */
        val trainingAllowed: Boolean = true,
        // ── 细粒度撤回开关（合规清单 §3.2，ADR-028；样本贡献/推送标识默认关） ──
        val rememberPassword: Boolean = false,
        val sampleContribution: Boolean = false,
        val feedbackScreenshot: Boolean = false,
        val samplePush: Boolean = false,
        /**
         * 每日特性快评「不再弹出」（2026-11-26 用户口径）：账号级（/settings/ui-hints 键
         * `daily_quiz_opt_out`）+ DataStore 镜像；关闭后每日窗口（只含特性题）不再出现。
         */
        val dailyQuizOptOut: Boolean = false,
        // ── ADR-027：隐私政策同意（对局数据上传闸门，服务端权威） ──
        val privacyConsented: Boolean = false,
        val privacyConsentLoaded: Boolean = false,
        val isUpdatingConsent: Boolean = false,
        // ── 缓存管理（对齐 Flutter cacheSizeProvider） ──
        val cacheSizeBytes: Long? = null, // null=未加载
        val isCleaningCache: Boolean = false,
        // ── ADR-365：一键日志包（设置页「诊断」区） ──
        val isUploadingLogs: Boolean = false,
        // ── 更新检查（对齐 Flutter updateCheckProvider） ──
        val isCheckingUpdate: Boolean = false,
        val updateResult: String? = null, // 展示后由 UI 消费清空
        // ── 登录态 ──
        val isLoggedIn: Boolean = false,
        val appVersion: String = "0.1.0",
        // ── 头像真值上传诊断（独立于 beta 门禁；数据在本地时永远可查） ──
        val avatarTruthPending: Int = 0,
        val avatarTruthBusy: Boolean = false,
        val avatarTruthDiagnostic: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        // 从 DataStore 加载持久化的偏好
        viewModelScope.launch {
            launch {
                SettingsDataStore.themeModeFlow(application).collect { mode ->
                    _uiState.value = _uiState.value.copy(
                        themeMode = try { ThemeMode.valueOf(mode) } catch (_: Exception) { ThemeMode.SYSTEM }
                    )
                }
            }
            launch {
                SettingsDataStore.themePackFlow(application).collect { packId ->
                    _uiState.value = _uiState.value.copy(themePackId = packId)
                }
            }
            launch {
                SettingsDataStore.themeOverridesFlow(application).collect { ov ->
                    _uiState.value = _uiState.value.copy(
                        themeFontFamily = ov.fontFamily,
                        themeMotionScale = ov.motionScale,
                    )
                }
            }
            launch {
                SettingsDataStore.languageFlow(application).collect { lang ->
                    _uiState.value = _uiState.value.copy(language = lang)
                }
            }
            launch {
                SettingsDataStore.enableAnimationsFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(enableAnimations = enabled)
                }
            }
            // ADR-051：底部导航沉浸模式（默认开启）
            launch {
                SettingsDataStore.immersiveBottomNavFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(immersiveBottomNav = enabled)
                }
            }
            // 技能选择器分类方式（默认 LEARN_METHOD；未知值兜底回默认档）
            launch {
                SettingsDataStore.skillGroupModeFlow(application).collect { stored ->
                    _uiState.value = _uiState.value.copy(skillGroupMode = SkillGroupMode.fromStored(stored))
                }
            }
            // 战斗设置（默认值见 SettingsDataStore，与 Flutter battle_settings_provider 对齐）
            launch {
                SettingsDataStore.allowAiOpponentFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(allowAiOpponent = enabled)
                }
            }
            launch {
                SettingsDataStore.panelFormFlow(application).collect { form ->
                    _uiState.value = _uiState.value.copy(overlayPanelForm = form)
                }
            }
            launch {
                SettingsDataStore.acceptChallengeFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(acceptChallenge = enabled)
                }
            }
            // 隐私设置（默认值见 SettingsDataStore，与 Flutter privacySettingsProvider 对齐）。
            launch {
                SettingsDataStore.hideLeaderboardFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(hideLeaderboard = enabled)
                }
            }
            // ADR-089：训练贡献开关本地兜底（服务端权威值由 refreshDataTraining 登录后覆盖）。
            launch {
                SettingsDataStore.trainingAllowedFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(trainingAllowed = enabled)
                }
            }
            // 细粒度撤回开关（合规清单 §3.2 / ADR-028；默认值含迁移语义见 SettingsDataStore）。
            launch {
                SettingsDataStore.rememberPasswordFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(rememberPassword = enabled)
                }
            }
            launch {
                SettingsDataStore.sampleContributionFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(sampleContribution = enabled)
                }
            }
            launch {
                SettingsDataStore.feedbackScreenshotFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(feedbackScreenshot = enabled)
                }
            }
            launch {
                SettingsDataStore.samplePushFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(samplePush = enabled)
                }
            }
            // 每日特性快评「不再弹出」本地镜像（账号级权威值由 refreshDailyQuizOptOut 登录后覆盖）。
            launch {
                SettingsDataStore.dailyQuizOptOutFlow(application).collect { enabled ->
                    _uiState.value = _uiState.value.copy(dailyQuizOptOut = enabled)
                }
            }
        }
        // 登录态（对局分析/隐私设置入口）。B1 修正（2026-10-27）：改为订阅 sessionFlow 响应式
        // 更新——此前只在 init 读一次，登录页成功后 popBackStack 返回本页时 isLoggedIn 仍为
        // false，账号安全/隐私区不出现、分支仍引导去登录（循环）。
        viewModelScope.launch {
            authRepository.sessionFlow.collect { session ->
                val loggedIn = session != null
                val changed = loggedIn != _uiState.value.isLoggedIn
                _uiState.value = _uiState.value.copy(isLoggedIn = loggedIn)
                if (changed && loggedIn) {
                    // 登录态从无到有：补拉服务端权威设置（与 init 同口径）。
                    refreshPrivacyConsent()
                    refreshPrivacy()
                    refreshDataTraining()
                    refreshDailyQuizOptOut()
                }
            }
        }
        // （登录态响应式订阅见上；冷启动已登录时 collect 首值即触发服务端权威设置拉取，
        //  原先的三处 `if (isLoggedIn) refreshX()` 已并入订阅分支，避免双重请求。）
        // 缓存大小预加载（对齐 Flutter cacheSizeProvider 启动即算）。
        refreshCacheSize()
        // 头像真值待传数（与协议探针/VPN 无关；本地文件事实）。
        refreshAvatarTruthPending()
    }

    /** 刷新本地未上传真值目录数（设置页诊断卡常驻展示）。 */
    fun refreshAvatarTruthPending() {
        viewModelScope.launch(Dispatchers.IO) {
            val pending = runCatching {
                AvatarTruthStore.listUnuploadedTruth(application.filesDir).size
            }.getOrDefault(0)
            _uiState.value = _uiState.value.copy(avatarTruthPending = pending)
        }
    }

    /**
     * 头像真值上传诊断 + 立即重试（设置页按钮）。
     *
     * 一行可复制事实：pending 前后 / SERVER 门禁 / 登录与 token / 本地开关 /
     * flush 结果 / SampleContributor 最近状态、HTTP、错误。用于不靠猜地区分：
     * 未登录 / 未开推送标识 / 401 / 403 / 413 / 网络 / 无待传。
     */
    fun runAvatarTruthDiagnostics() {
        if (_uiState.value.avatarTruthBusy) return
        _uiState.value = _uiState.value.copy(avatarTruthBusy = true, avatarTruthDiagnostic = null)
        viewModelScope.launch(Dispatchers.IO) {
            val before = runCatching {
                AvatarTruthStore.listUnuploadedTruth(application.filesDir).size
            }.getOrDefault(0)
            val serverEnabled = runCatching {
                sampleContributor.isAvatarTruthEnabled()
            }.getOrDefault(false)
            val loggedIn = authRepository.isLoggedIn()
            val tokenPresent = !authRepository.getAccessTokenValue().isNullOrBlank()
            val localPush = _uiState.value.samplePush
            val localContrib = _uiState.value.sampleContribution
            val flushOk = kotlinx.coroutines.withTimeoutOrNull(60_000L) {
                sampleContributor.flushAvatarTruth()
            }
            val after = runCatching {
                AvatarTruthStore.listUnuploadedTruth(application.filesDir).size
            }.getOrDefault(before)
            val diag = buildString {
                append("pending=$before->$after ")
                append("server=$serverEnabled ")
                append("loggedIn=$loggedIn token=$tokenPresent ")
                append("push=$localPush contrib=$localContrib ")
                append("flush=${flushOk ?: "timeout"} ")
                append("status=${sampleContributor.lastAvatarTruthStatus} ")
                append("http=${sampleContributor.lastAvatarTruthHttpCode} ")
                append("err=${sampleContributor.lastAvatarTruthError ?: "-"}")
            }
            Log.i("SampleContributor", "真值上传诊断: $diag")
            _uiState.value = _uiState.value.copy(
                avatarTruthBusy = false,
                avatarTruthPending = after,
                avatarTruthDiagnostic = diag,
            )
        }
    }

    /** 设置主题模式并持久化。 */
    fun setThemeMode(mode: ThemeMode) {
        _uiState.value = _uiState.value.copy(themeMode = mode)
        viewModelScope.launch {
            SettingsDataStore.setThemeMode(application, mode.name)
        }
    }

    /** 切换主题包并持久化（ADR-274；颜色/圆角由 AppThemeProvider 解析下发）。 */
    fun setThemePack(packId: String) {
        _uiState.value = _uiState.value.copy(themePackId = packId)
        viewModelScope.launch {
            SettingsDataStore.setThemePack(application, packId)
        }
    }

    /**
     * 切换字体族档（ADR-274 A8）：null = 回到主题包自身设定。
     * 半径/动效覆盖当前未在 Android UI 暴露，透传 Provider 现值以免被清掉。
     */
    fun setThemeFontFamily(fontFamily: String?) {
        _uiState.value = _uiState.value.copy(themeFontFamily = fontFamily)
        val current = com.loyshowdown.app.theme.AppThemeProvider.themeOverrides
        viewModelScope.launch {
            SettingsDataStore.setThemeOverrides(
                application,
                radiusScale = current.radiusScale,
                motionScale = current.motionScale,
                fontFamily = fontFamily,
            )
        }
    }

    /** 切换动效倍率（ADR-274 A9）：null = 主题包自身设定；0 = 关闭动效。 */
    fun setThemeMotionScale(scale: Float?) {
        _uiState.value = _uiState.value.copy(themeMotionScale = scale)
        val current = com.loyshowdown.app.theme.AppThemeProvider.themeOverrides
        viewModelScope.launch {
            SettingsDataStore.setThemeOverrides(
                application,
                radiusScale = current.radiusScale,
                motionScale = scale,
                fontFamily = current.fontFamily,
            )
        }
    }

    /**
     * 登出（仅清本地会话；2026-09-30 方案C收纳：设置页「账号安全」区承接，
     * 自「我的」页迁入，D3 拍板。对齐 ProfileViewModel.logout 的 AuthRepository 语义）。
     */
    fun logout() {
        authRepository.logout()
        // 同步刷新登录态：隐私设置区（仅登录可见）即时隐藏。
        _uiState.value = _uiState.value.copy(isLoggedIn = authRepository.isLoggedIn())
    }

    /** 设置语言并持久化，同时即时切换 Locale（ADR-010 S3；机制重做见 ADR-067）。 */
    fun setLanguage(lang: String) {
        _uiState.value = _uiState.value.copy(language = lang)
        // 即时生效（ADR-067）：33+ 系统 LocaleManager 自动 recreate Activity；
        // <33 由 LanguageManager 发 recreate 事件、MainActivity collect 后重建
        // （attachBaseContext 重新包装注入新 Locale），DataStore collect 在新 Activity 重新订阅。
        LanguageManager.applyLanguage(application, lang)
        viewModelScope.launch {
            SettingsDataStore.setLanguage(application, lang)
        }
    }

    /** 切换动画开关并持久化。 */
    fun toggleAnimations() {
        val newValue = !_uiState.value.enableAnimations
        _uiState.value = _uiState.value.copy(enableAnimations = newValue)
        viewModelScope.launch {
            SettingsDataStore.setEnableAnimations(application, newValue)
        }
    }

    /** 切换底部导航沉浸模式并持久化（ADR-051 AD-3）。 */
    fun toggleImmersiveBottomNav() {
        val newValue = !_uiState.value.immersiveBottomNav
        _uiState.value = _uiState.value.copy(immersiveBottomNav = newValue)
        viewModelScope.launch {
            SettingsDataStore.setImmersiveBottomNav(application, newValue)
        }
    }

    /** 设置技能选择器分类方式并持久化（2026-10-04；TeamEdit/PetBuildEdit/DamageCalc 技能选择器消费）。 */
    fun setSkillGroupMode(mode: SkillGroupMode) {
        _uiState.value = _uiState.value.copy(skillGroupMode = mode)
        viewModelScope.launch {
            SettingsDataStore.setSkillGroupMode(application, mode)
        }
    }

    // ── 战斗设置（对齐 Flutter battleSettingsProvider） ──

    /** 设置允许匹配 AI 对手。 */
    fun setAllowAiOpponent(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(allowAiOpponent = enabled)
        viewModelScope.launch {
            SettingsDataStore.setAllowAiOpponent(application, enabled)
        }
    }

    /**
     * 切换悬浮面板形态：`a` 五区 / `b` 三页 / `c` HUD；其它值一律按 `a`。
     *
     * 注意（2026-11-09 实机）：这里原先只有 `if (form == "b") "b" else "a"`，
     * 点 C 会被立刻归一成 A（表现为"点了没反应"）——**归一化口径必须与
     * `SettingsDataStore.setPanelForm` 完全一致**，否则设置页与存储会打架。
     */
    fun setOverlayPanelForm(form: String) {
        val normalized = when (form) {
            "b" -> "b"
            "c" -> "c"
            else -> "a"
        }
        _uiState.value = _uiState.value.copy(overlayPanelForm = normalized)
        viewModelScope.launch {
            SettingsDataStore.setPanelForm(application, normalized)
        }
    }

    /** 设置接收对战挑战。 */
    fun setAcceptChallenge(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(acceptChallenge = enabled)
        viewModelScope.launch {
            SettingsDataStore.setAcceptChallenge(application, enabled)
        }
    }

    // ── 隐私设置（对齐 Flutter privacySettingsProvider） ──

    /**
     * 拉取排行榜隐私设置（2026-08-25 接入 GET /settings/privacy，服务端权威）。
     *
     * 实际实现效果：登录态下 GET 服务端 users.hide_leaderboard 覆盖本地缓存与 UI
     * （DataStore 降级为离线兜底 + 快速启动展示）；未登录/网络失败保持本地值不覆盖。
     */
    fun refreshPrivacy() {
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            try {
                val resp = settingsApi.getPrivacy(token)
                if (resp.isSuccessful && resp.body() != null) {
                    val enabled = resp.body()!!.get("hide_leaderboard")?.asBoolean ?: return@launch
                    _uiState.value = _uiState.value.copy(hideLeaderboard = enabled)
                    SettingsDataStore.setHideLeaderboard(application, enabled)
                }
            } catch (e: Exception) {
                // 网络失败：保持本地缓存（离线兜底，不误导）。
                Log.w("LoyShowdown", "[SettingsVM.refreshPrivacy] 拉取失败: ${e.message}")
            }
        }
    }

    /**
     * 设置隐藏排行榜信息（2026-08-25 接入 PUT /settings/privacy 远端同步，消除 [TODO-server]）。
     *
     * 实际实现效果：登录态下先 PUT 服务端（users.hide_leaderboard 权威），
     * 成功才写本地缓存并更新 UI；失败保持原值（开关自动弹回，不做本地乐观假写）。
     * 未登录（入口仅登录可见，理论不可达）退化为本地持久化。
     */
    fun setHideLeaderboard(enabled: Boolean) {
        val token = authRepository.getAccessTokenValue()
        if (token == null) {
            _uiState.value = _uiState.value.copy(hideLeaderboard = enabled)
            viewModelScope.launch { SettingsDataStore.setHideLeaderboard(application, enabled) }
            return
        }
        viewModelScope.launch {
            try {
                val resp = settingsApi.updatePrivacy(mapOf("hide_leaderboard" to enabled), token)
                if (resp.isSuccessful) {
                    _uiState.value = _uiState.value.copy(hideLeaderboard = enabled)
                    SettingsDataStore.setHideLeaderboard(application, enabled)
                } else {
                    Log.w("LoyShowdown", "[SettingsVM.setHideLeaderboard] PUT 失败 HTTP ${resp.code()}")
                }
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[SettingsVM.setHideLeaderboard] 同步失败: ${e.message}")
            }
        }
    }

    // ── ADR-089：云同步阵容训练贡献开关（opt-out；UI 展示「允许」，服务端存 opt_out 取反） ──

    /** 拉取训练贡献开关（服务端权威；失败/未登录保持本地缓存）。 */
    fun refreshDataTraining() {
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            try {
                val resp = settingsApi.getDataTraining(token)
                if (resp.isSuccessful && resp.body() != null) {
                    val optOut = resp.body()!!.get("opt_out")?.asBoolean ?: return@launch
                    _uiState.value = _uiState.value.copy(trainingAllowed = !optOut)
                    SettingsDataStore.setTrainingAllowed(application, !optOut)
                }
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[SettingsVM.refreshDataTraining] 拉取失败: ${e.message}")
            }
        }
    }

    /**
     * 设置训练贡献（enabled=true 允许 ↔ 服务端 opt_out=false）。
     * 服务端权威写：PUT 成功才更新本地缓存与 UI；失败开关弹回（与 setHideLeaderboard 同构）。
     */
    fun setTrainingAllowed(enabled: Boolean) {
        val token = authRepository.getAccessTokenValue() ?: return // 入口仅登录可见
        viewModelScope.launch {
            try {
                val resp = settingsApi.updateDataTraining(mapOf("opt_out" to !enabled), token)
                if (resp.isSuccessful) {
                    _uiState.value = _uiState.value.copy(trainingAllowed = enabled)
                    SettingsDataStore.setTrainingAllowed(application, enabled)
                } else {
                    Log.w("LoyShowdown", "[SettingsVM.setTrainingAllowed] PUT 失败 HTTP ${resp.code()}")
                }
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[SettingsVM.setTrainingAllowed] 同步失败: ${e.message}")
            }
        }
    }

    // ── 细粒度撤回开关（合规清单 §3.2 / ADR-028） ──

    /** 设置记住密码（关闭 = 撤回：同步擦除本地加密凭据 A4，对齐 AuthRepository 语义）。 */
    fun setRememberPassword(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(rememberPassword = enabled)
        viewModelScope.launch {
            SettingsDataStore.setRememberPassword(application, enabled)
            if (!enabled) {
                // 撤回即擦除（合规 3.2：关闭→擦除本地加密凭据）。
                authRepository.clearRememberedCredentials()
            }
        }
    }

    /**
     * 设置样本贡献（战斗画面，A8）。
     * 实际实现效果：默认关 opt-in；关闭 = 撤回 → 清空本地样本队列（停采集 + 删存量）；
     * 定时采集/上传管线（ADR-028）已接入，开关即时生效。
     */
    fun setSampleContribution(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(sampleContribution = enabled)
        viewModelScope.launch {
            SettingsDataStore.setSampleContribution(application, enabled)
            if (!enabled) sampleContributor.clearLocalQueue()
        }
    }

    /**
     * 设置反馈/截图上送（A6/A7）。
     * 关闭 = 撤回：FeedbackViewModel 侧据此停收集（提交不再附带截图），
     * 本函数在设置页完成偏好持久化，删存量逻辑见 FeedbackViewModel.addScreenshot/submit。
     */
    fun setFeedbackScreenshot(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(feedbackScreenshot = enabled)
        viewModelScope.launch {
            SettingsDataStore.setFeedbackScreenshot(application, enabled)
        }
    }

    /**
     * 设置推送标识（统一样本：识别结果 + 截图 → 服务器）。
     * 实际实现效果：默认关 opt-in；关闭 = 撤回 → 清空本地样本队列（停上传 + 删存量）；
     * 定时上传管线（ADR-028）已接入，开关即时生效。
     */
    fun setSamplePush(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(samplePush = enabled)
        viewModelScope.launch {
            SettingsDataStore.setSamplePush(application, enabled)
            if (!enabled) sampleContributor.clearLocalQueue()
        }
    }

    // ── 每日特性快评「不再弹出」（2026-11-26 用户口径；账号级 /settings/ui-hints） ──

    /**
     * 设置「不再弹出每日特性评价」。
     *
     * 实际实现效果：本地镜像 + UI 立即生效，随后以**合并补丁**推 `/settings/ui-hints`
     * （只覆盖 `daily_quiz_opt_out` 一个键，不清其它「不再提示」标记）；推送失败静默，
     * 下次登录 [refreshDailyQuizOptOut] 以服务端为准。
     */
    fun setDailyQuizOptOut(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(dailyQuizOptOut = enabled)
        viewModelScope.launch {
            SettingsDataStore.setDailyQuizOptOut(application, enabled)
            try {
                val body = JsonObject().apply { addProperty("daily_quiz_opt_out", enabled) }
                authRepository.authedPut(ServerConfig.UI_HINTS, body.toString())
            } catch (e: Exception) {
                Log.d("LoyShowdown", "[SettingsVM.setDailyQuizOptOut] 推送跳过: ${e.message}")
            }
        }
    }

    /**
     * 拉取账号级「不再弹出每日特性评价」标记（换设备 / 重装后恢复）。
     * 实际实现效果：键缺席 = 用户未关闭（保持本地镜像不覆盖）；失败/未登录静默。
     */
    fun refreshDailyQuizOptOut() {
        viewModelScope.launch {
            try {
                val remote = authRepository.authedGet(ServerConfig.UI_HINTS)
                val value = remote.get("daily_quiz_opt_out")
                    ?.takeIf { it.isJsonPrimitive }
                    ?.asBoolean
                    ?: return@launch
                _uiState.value = _uiState.value.copy(dailyQuizOptOut = value)
                SettingsDataStore.setDailyQuizOptOut(application, value)
            } catch (e: Exception) {
                Log.d("LoyShowdown", "[SettingsVM.refreshDailyQuizOptOut] 拉取跳过: ${e.message}")
            }
        }
    }

    // ── ADR-027：隐私政策同意（GET/PUT /settings/privacy-consent，与 Web 同一路径） ──

    /** 拉取隐私政策同意状态（服务端权威；失败/未登录保持默认 false，上传前服务端 403 兜底）。 */
    fun refreshPrivacyConsent() {
        val token = authRepository.getAccessTokenValue() ?: return
        viewModelScope.launch {
            try {
                val resp = settingsApi.getPrivacyConsent(token)
                if (resp.isSuccessful && resp.body() != null) {
                    val json = resp.body()!!
                    _uiState.value = _uiState.value.copy(
                        privacyConsented = json.get("consented")?.asBoolean ?: false,
                        privacyConsentLoaded = true,
                    )
                } else {
                    _uiState.value = _uiState.value.copy(privacyConsentLoaded = true)
                }
            } catch (_: Exception) {
                // 网络失败：保持默认 false（展示层不误导；服务端 403 为最终闸门）。
                _uiState.value = _uiState.value.copy(privacyConsentLoaded = true)
            }
        }
    }

    /**
     * 同意 / 撤回隐私政策（consented=false 撤回 → 服务端对上传端点返回 403，停止上传）。
     * @param policyVersion ADR-568：同意时携带的政策版本（账号级落库，换端不再重复弹门）；
     *   默认 [PrivacyPolicy.VERSION]——设置页弹窗展示的就是当前版本全文。撤回时服务端忽略该字段。
     * @param onDone 请求结束回调（true=成功）。**必须是最后一个参数**：既有调用点用尾随
     *   lambda 写法 `setPrivacyConsent(false) { ok -> … }`，Kotlin 尾随 lambda 绑到最后一个
     *   参数——若 policyVersion 置于其后会被误绑成 String? 而编译失败。
     */
    fun setPrivacyConsent(
        consented: Boolean,
        policyVersion: String? = if (consented) PrivacyPolicy.VERSION else null,
        onDone: (Boolean) -> Unit = {},
    ) {
        val token = authRepository.getAccessTokenValue() ?: run { onDone(false); return }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isUpdatingConsent = true)
            try {
                val body = buildMap<String, Any> {
                    put("consented", consented)
                    if (consented && !policyVersion.isNullOrEmpty()) {
                        put("policy_version", policyVersion)
                    }
                }
                val resp = settingsApi.updatePrivacyConsent(body, token)
                val ok = resp.isSuccessful
                if (ok && resp.body() != null) {
                    val json = resp.body()!!
                    _uiState.value = _uiState.value.copy(
                        privacyConsented = json.get("consented")?.asBoolean ?: consented,
                        privacyConsentLoaded = true,
                    )
                    // ADR-027：同意状态变化同步上传仓库缓存（撤回即停传；重新同意即补传积压）。
                    val effective = json.get("consented")?.asBoolean ?: consented
                    battleUploadRepository.onConsentChanged(effective)
                    // ADR-048 AD-5 / §六 Q1：埋点队列随同意状态联动——同意则起算上报起点
                    // （**不补传**同意前入队的事件），撤回则整队清空。
                    eventTrackRepository.setConsented(effective)
                }
                onDone(ok)
            } catch (_: Exception) {
                onDone(false)
            } finally {
                _uiState.value = _uiState.value.copy(isUpdatingConsent = false)
            }
        }
    }

    // ── 缓存管理（对齐 Flutter CacheCleanerService + cacheSizeProvider） ──

    /** 计算缓存目录总大小（字节）。计算 cacheDir 与 filesDir/cache 等可清理目录。 */
    fun refreshCacheSize() {
        viewModelScope.launch {
            val bytes = withContext(Dispatchers.IO) { computeCacheBytes() }
            _uiState.value = _uiState.value.copy(cacheSizeBytes = bytes)
        }
    }

    /** 清理缓存，返回释放字节数。 */
    fun cleanCache(onDone: (String) -> Unit = {}) {        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isCleaningCache = true)
            val freed = withContext(Dispatchers.IO) { doCleanCache() }
            refreshCacheSize()
            _uiState.value = _uiState.value.copy(isCleaningCache = false)
            onDone(
                if (freed > 0) {
                    "已清理 ${formatBytes(freed)} 缓存"
                } else {
                    "缓存已是最新"
                }
            )
        }
    }

    /**
     * ADR-365：一键日志包上传（设置页「诊断」区）。
     * 采集 → 脱敏 → zip → `POST /log-uploads`；成功回显编号，失败回显原因（本地包保留路径）。
     */
    fun uploadLogs(onDone: (String) -> Unit = {}) {
        if (_uiState.value.isUploadingLogs) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isUploadingLogs = true)
            val result = logBundleUploader.upload("")
            _uiState.value = _uiState.value.copy(isUploadingLogs = false)
            onDone(
                when (result) {
                    is LogBundleUploader.Result.Ok ->
                        "日志已上传，编号：${result.uploadId}（把它发给开发者）"
                    is LogBundleUploader.Result.Failed -> "日志上传失败：${result.message}"
                }
            )
        }
    }

    private fun computeCacheBytes(): Long {
        val target = listOfNotNull(
            application.cacheDir,
            // WebView / 图片缓存等子目录由 cacheDir 递归覆盖，无需单独列出。
        )
        return target.sumOf { dir -> dir.walkTopDown().filter { it.isFile }.sumOf { it.length() } }
    }

    private fun doCleanCache(): Long {
        val before = computeCacheBytes()
        val cacheDir = application.cacheDir
        cacheDir.listFiles()?.forEach { child ->
            child.deleteRecursively()
        }
        return (before - computeCacheBytes()).coerceAtLeast(0)
    }

    /** 格式化字节为可读文本（对齐 Flutter _cacheSizeText）。 */
    fun formatCacheSizeText(): String {
        val bytes = _uiState.value.cacheSizeBytes ?: return "计算中…"
        return formatBytes(bytes)
    }

    private fun formatBytes(bytes: Long): String = when {
        bytes <= 0 -> "缓存为空"
        bytes < 1024 -> "缓存占用 $bytes B"
        bytes < 1024 * 1024 -> "缓存占用 ${(bytes / 1024.0).let { String.format("%.1f", it) }} KB"
        bytes < 1024 * 1024 * 1024 ->
            "缓存占用 ${String.format("%.1f", bytes / (1024.0 * 1024.0))} MB"
        else -> "缓存占用 ${String.format("%.2f", bytes / (1024.0 * 1024.0 * 1024.0))} GB"
    }

    // ── 更新检查（对齐 Flutter update_check_provider） ──

    /**
     * 手动检查应用与数据更新（S1 重构，2026-09-16）。
     *
     * 实际实现效果：检查编排收敛到 [AppUpdateManager]（与壳层启动检查共用同一
     * 决策容器，对齐 Flutter 启动/手动共用 updateCheckProvider 的单一实现口径）：
     * - 请求/解析/客户端兜底校验/死循环护栏/退避均由 Manager 统一处理；
     * - 决策写入 Manager.decision → 壳层弹窗（强更拦截/热更提示）与设置页
     *   SnackBar 文案同步呈现（对齐 Flutter MainShell 监听弹窗 + 设置页文案）；
     * - 本函数仅保留「发起 + isCheckingUpdate/updateResult 文案」的 UI 态职责。
     */
    fun checkUpdate() {
        if (_uiState.value.isCheckingUpdate) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isCheckingUpdate = true)
            val outcome = appUpdateManager.checkNow()
            _uiState.value = _uiState.value.copy(
                isCheckingUpdate = false,
                updateResult = outcome.userMessage,
            )
        }
    }

    /** 消费更新结果提示（UI 展示后调用清空）。 */
    fun consumeUpdateResult() {
        _uiState.value = _uiState.value.copy(updateResult = null)
    }
}
