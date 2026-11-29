package com.loyshowdown.feature.account.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.BattleCount
import com.loyshowdown.core.data.repository.BattleHistoryMode
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.BattleUploadRepository
import com.loyshowdown.core.data.repository.ClientBattleRecordRepository
import com.loyshowdown.core.data.repository.CloudBattleHistoryRepository
import com.loyshowdown.core.data.repository.LeaderboardRepository
import com.loyshowdown.core.data.repository.MatchReportQueueRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.core.data.repository.TeamSyncRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 「我的」页 ViewModel —— 账号会话 + 快捷统计 + 队伍云同步（MVP：登录 + 拉取恢复）。
 *
 * 数据流：
 * - 会话：收集 [AuthRepository.sessionFlow]（单例流，对齐 Flutter authStateProvider）——
 *   登录/注册/恢复/登出统一由该流驱动，解决登录成功后「我的」页登录态不刷新的问题
 *   （此前 ProfileScreen 与登录页各自持有独立 ProfileViewModel 实例，互不同步）。
 * - 快捷统计：对局记录数（本地 battles，对齐 Flutter battleListProvider）+ 排行榜我的排名
 *   （GET /leaderboard/me，登录态变化时刷新，对齐 Flutter loadMyRank）。
 * - 头部资料：头像 + 洛奕币（GET /social/profiles/me，对齐 Flutter myProfileProvider），
 *   登录/恢复后拉取，失败降级本地会话头像。
 * - login：AuthRepository.login → 会话流自动更新
 * - restoreTeams：TeamSyncRepository.restoreToLocal（覆盖式写入 teams.db）
 * - logout：清本地会话
 *
 * ✅ 符合 L1-003（UI 零业务）、L2-017（网络均经 suspend/IO）
 */
@HiltViewModel
class ProfileViewModel @Inject constructor(
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
    private val teamRepository: TeamRepository,
    private val teamSyncRepository: TeamSyncRepository,
    private val battleUploadRepository: BattleUploadRepository,
    private val matchReportQueueRepository: MatchReportQueueRepository,
    private val battleHistoryRepository: BattleHistoryRepository,
    /** ADR-293：云端 PVP 记录总数（「我的」页计数 = 云端 + 本机非助手记录）。 */
    private val cloudBattleHistoryRepository: CloudBattleHistoryRepository,
    /** ADR-296：云端全模式记录总数（「我的」页计数 = PVP 总数 + 全模式总数）。 */
    private val clientBattleRecordRepository: ClientBattleRecordRepository,
    private val leaderboardRepository: LeaderboardRepository,
    private val socialRepository: SocialRepository,
) : ViewModel() {

    /** UI 状态。 */
    data class UiState(
        val session: AuthRepository.Session? = null,
        /** 会话校验中（启动 restore） */
        val isRestoringSession: Boolean = false,
        /** 登录请求中 */
        val isLoggingIn: Boolean = false,
        /** 云队伍恢复中 */
        val isSyncing: Boolean = false,
        /** 上传同步中 */
        val isUploading: Boolean = false,
        /** 待同步概览（脏队伍数 + 待上报删除数） */
        val pendingSync: TeamSyncRepository.PendingSync? = null,
        /** 恢复/上传结果提示（成功/失败文案，展示后由 UI 消费） */
        val syncMessage: String? = null,
        /** 对局记录数（ADR-293：登录=云端总数+本机非助手；未登录/失败=本机记录数） */
        val battleCount: Int = 0,
        /** 我的排行榜排名（快捷统计「排行榜」卡数值，未上榜/未登录为 null） */
        val myRank: Int? = null,
        /** 我的胜率（快捷统计「胜率」卡数值，2026-09-30 方案C D5 拍板=Android 补齐三卡对齐 Web；
         *  来源与 myRank 同响应 LeaderboardEntry.winRate（服务端预格式化百分比，无对局为 "--"），
         *  未上榜/未登录/失败为 null → 卡片显示 --） */
        val winRate: String? = null,
        /** 我的头像 URL（GET /social/profiles/me，对齐 Flutter myProfileProvider.avatarUrl） */
        val avatarUrl: String = "",
        /** 我的洛奕币余额（同上 profile.coins，未加载/未登录为 null 不展示） */
        val coins: Int? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        // 收集全局会话流：登录/注册/恢复/登出即时同步，「我的」页响应式刷新。
        // 流初始值为 AuthRepository 启动时载入的本地缓存会话，首次 collect 立即回调。
        viewModelScope.launch {
            authRepository.sessionFlow.collect { session ->
                _uiState.value = _uiState.value.copy(session = session)
                // 登录态变化 → 刷新排行榜我的排名 + 头部资料（头像/洛奕币）；
                // 登出清空（卡片显示 --，头像退回占位）。
                if (session != null) {
                    refreshMyRank()
                    refreshMyProfile()
                } else {
                    _uiState.value = _uiState.value.copy(
                        myRank = null,
                        winRate = null,
                        avatarUrl = "",
                        coins = null,
                    )
                }
                // ADR-293：对局记录计数随登录态刷新（登录 = 云端总数 + 本机非助手；登出 = 本机）
                loadBattleCount()
            }
        }
        // 本地有 token → 后台校验会话（restore 经 sessionFlow 自动更新 session）。
        if (authRepository.isLoggedIn()) {
            _uiState.value = _uiState.value.copy(isRestoringSession = true)
            viewModelScope.launch {
                try {
                    authRepository.restore()
                    _uiState.value = _uiState.value.copy(isRestoringSession = false)
                } catch (e: Exception) {
                    // 校验失败（refresh token 过期等）：会话流已为 null，标记校验结束。
                    _uiState.value = _uiState.value.copy(isRestoringSession = false)
                }
            }
        }
        // 对局记录数（ADR-293：登录态驱动，sessionFlow 首次回调即加载）
    }

    /**
     * ADR-296：进入「我的」页时刷新对局计数。
     *
     * ViewModel 在底部导航切换时会被保留（sessionFlow 不变化 ⇒ 不会自动重算），
     * 打完一局返回后需要主动刷新一次，避免数字滞后。
     */
    fun refreshBattleCount() {
        loadBattleCount()
    }

    /**
     * 加载「对局记录」计数（快捷统计卡数值，ADR-293 / ADR-296）。
     *
     * 口径：
     * - 已登录且两通道可达：**云端 PVP 总数 + 云端全模式记录总数**（都来自服务端 COUNT，
     *   跨端一致；本机记录已按 recordUid 幂等同步，**不再额外累加**，否则重复计数）；
     * - 仅全模式通道失败：PVP 总数 + 本机非助手记录数（旧口径兜底，不把没拉到的当 0）；
     * - PVP 不可达 / 未登录：回退本机记录数；
     * - 近似声明：尚未同步成功的本机记录（离线/未登录）不计入，但仍在统一列表可见
     *   （只少不多、不重复；ADR-293 §6 / ADR-296 §5 已登记）。
     */
    private fun loadBattleCount() {
        viewModelScope.launch {
            val local = try {
                battleHistoryRepository.loadAll()
            } catch (e: Exception) {
                // 静默兜底（默认空），不阻塞主流程。
                emptyList()
            }
            val localOnly = local.count {
                BattleHistoryMode.of(it.matchType) != BattleHistoryMode.PVP_ASSISTANT
            }
            val pvpTotal: Int?
            val clientTotal: Int?
            if (authRepository.isLoggedIn()) {
                pvpTotal = try {
                    cloudBattleHistoryRepository.listMine(limit = 1)?.totalCount
                } catch (e: Exception) {
                    null
                }
                clientTotal = try {
                    clientBattleRecordRepository.listMine(limit = 1)?.totalCount
                } catch (e: Exception) {
                    null
                }
            } else {
                pvpTotal = null
                clientTotal = null
            }
            val count = BattleCount.compute(
                pvpTotal = pvpTotal,
                clientTotal = clientTotal,
                localTotal = local.size,
                localOnly = localOnly,
            )
            _uiState.value = _uiState.value.copy(battleCount = count)
        }
    }

    /**
     * 刷新排行榜我的排名（快捷统计卡「排行榜」数值）。
     *
     * 实际实现效果（2026-08-24，对齐 Flutter loadMyRank）：
     * - 已登录：GET /leaderboard/me，未上榜（404）返回 null → 卡片显示 --；
     * - 未登录 / 失败：静默保持 null（卡片显示 --）。
     */
    private fun refreshMyRank() {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue() ?: return@launch
                val entry = leaderboardRepository.getMyRank(token)
                // 胜率与排名同响应提取（对齐 Web ProfilePage 从 getMyRank 提取 win_rate，
                // 避免额外请求）；服务端 "--"（无对局）原样透传，卡片显示 --。
                _uiState.value = _uiState.value.copy(
                    myRank = entry?.rank,
                    winRate = entry?.winRate,
                )
            } catch (e: Exception) {
                // 静默兜底（null → 卡片显示 --）。
            }
        }
    }

    /**
     * 刷新头部资料（头像 + 洛奕币）。
     *
     * 实际实现效果（2026-08-24，对齐 Flutter myProfileProvider）：
     * - 已登录：GET /social/profiles/me → avatar_url + coins（失败降级本地会话头像）；
     * - 未登录 / 失败：保持空头像（占位图）与 null 余额（不展示）。
     */
    private fun refreshMyProfile() {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue() ?: return@launch
                val resp = socialRepository.getMyProfile(token)
                _uiState.value = _uiState.value.copy(
                    avatarUrl = resp.get("avatar_url")?.takeIf { !it.isJsonNull }?.asString
                        ?: authRepository.localSession()?.account?.avatarUrl.orEmpty(),
                    coins = resp.get("coins")?.takeIf { !it.isJsonNull }?.asInt,
                )
            } catch (e: Exception) {
                // 失败降级：本地会话头像（若有），余额保持 null（不展示）。
                _uiState.value = _uiState.value.copy(
                    avatarUrl = authRepository.localSession()?.account?.avatarUrl.orEmpty(),
                )
            }
        }
    }

    /**
     * 登录（用户名/邮箱 + 密码）。成功返回 true。
     * @param remember 勾选"记住密码"时持久化凭据到加密存储（下次进入自动预填），否则擦除。
     */
    fun login(username: String, password: String, remember: Boolean, onResult: (Boolean) -> Unit) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoggingIn = true, error = null)
            try {
                val session = authRepository.login(username, password)
                // 记住密码：登录成功按勾选状态持久化或擦除凭据（失败不阻塞主流程）。
                if (remember) {
                    authRepository.rememberCredentials(username, password)
                } else {
                    authRepository.clearRememberedCredentials()
                }
                _uiState.value = _uiState.value.copy(
                    session = session,
                    isLoggingIn = false,
                )
                refreshPendingSync()
                // ADR-027：登录成功消费积压上传队列（离线对局补传；未同意时队列保留）。
                battleUploadRepository.processPending()
                // OP1-17：登录成功消费对局上报队列（离线/失败保留的 /match/report 任务补传）。
                matchReportQueueRepository.processPending()
                onResult(true)
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isLoggingIn = false,
                    error = e.message ?: "登录失败",
                )
                onResult(false)
            }
        }
    }

    /**
     * 注册（邮箱 + 用户名 + 密码 + 邮箱验证码）。成功返回 true。
     * @param emailCode 注册前经 [sendRegisterCode] 获取的 6 位验证码（服务端先验证后建号）。
     * @param privacyConsent ADR-027：注册页《隐私政策》单独勾选（服务端校验必填）。
     * @param userAgreementConsent migration035：注册页《用户协议》单独勾选（服务端落同意时间）。
     */
    fun register(
        email: String,
        username: String,
        password: String,
        emailCode: String,
        privacyConsent: Boolean,
        userAgreementConsent: Boolean = true,
        onResult: (Boolean) -> Unit,
    ) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoggingIn = true, error = null)
            try {
                val session = authRepository.register(email, username, password, emailCode, privacyConsent, userAgreementConsent)
                _uiState.value = _uiState.value.copy(
                    session = session,
                    isLoggingIn = false,
                )
                refreshPendingSync()
                // ADR-027：注册成功（已同意隐私政策）→ 消费积压上传队列。
                battleUploadRepository.processPending()
                // OP1-17：注册成功 → 消费对局上报队列（补传离线 /match/report 任务）。
                matchReportQueueRepository.processPending()
                onResult(true)
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isLoggingIn = false,
                    error = e.message ?: "注册失败",
                )
                onResult(false)
            }
        }
    }

    /**
     * 发送注册邮箱验证码。成功返回 true（UI 据此启动 60s 倒计时）；失败设置 error。
     */
    fun sendRegisterCode(email: String, onResult: (Boolean) -> Unit) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(error = null)
            try {
                authRepository.sendRegisterCode(email)
                onResult(true)
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(error = e.message ?: "发送验证码失败")
                onResult(false)
            }
        }
    }

    /** 读取记住的登录凭据（无则 null），登录页进入时预填。 */
    fun rememberedCredentials(): Pair<String, String>? = authRepository.rememberedCredentials()

    /** 登出（仅清本地会话）。 */
    fun logout() {
        authRepository.logout()
        _uiState.value = _uiState.value.copy(session = null, syncMessage = null)
    }

    /** 恢复云端队伍（覆盖式写入本地 teams.db）。 */
    fun restoreTeams() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isSyncing = true, syncMessage = null, error = null)
            try {
                // 种子库需就绪（映射依赖精灵/技能查询表）
                petRepository.initialize()
                teamRepository.initialize()
                val result = teamSyncRepository.restoreToLocal()
                _uiState.value = _uiState.value.copy(
                    isSyncing = false,
                    syncMessage = buildString {
                        append("已恢复 ${result.restoredTeams} 支队伍")
                        if (result.skippedTeams > 0) append("，跳过 ${result.skippedTeams} 支无法识别的队伍")
                        if (result.unmatchedSlots > 0) append("，${result.unmatchedSlots} 个槽位未匹配到精灵")
                    },
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isSyncing = false,
                    syncMessage = "恢复失败：${e.message}",
                )
            }
            refreshPendingSync()
        }
    }

    /**
     * 上传本地队伍到云端。
     * @param full true = 全量覆盖（POST /teams/sync）；false = 增量（脏队伍 + 删除记录）。
     */
    fun uploadTeams(full: Boolean) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isUploading = true, syncMessage = null, error = null)
            try {
                // 种子库需就绪（SavedTeamSpec 构造依赖技能名/精灵名反查）
                petRepository.initialize()
                teamRepository.initialize()
                val result = if (full) {
                    teamSyncRepository.uploadFull()
                } else {
                    teamSyncRepository.uploadIncremental()
                }
                _uiState.value = _uiState.value.copy(
                    isUploading = false,
                    syncMessage = if (result.upserted == 0 && result.deleted == 0) {
                        "没有需要同步的改动"
                    } else {
                        buildString {
                            append("已上传 ${result.upserted} 支队伍")
                            if (result.deleted > 0) append("，删除 ${result.deleted} 支")
                        }
                    },
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isUploading = false,
                    syncMessage = "上传失败：${e.message}",
                )
            }
            refreshPendingSync()
        }
    }

    /** 刷新待同步统计（脏队伍数 + 待上报删除数）。 */
    fun refreshPendingSync() {
        viewModelScope.launch {
            try {
                val pending = teamSyncRepository.pendingSync()
                _uiState.value = _uiState.value.copy(pendingSync = pending)
            } catch (e: Exception) {
                // 统计失败不影响主流程（保持 null，UI 不展示角标）
            }
        }
    }

    /** 清除错误提示。 */
    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }
}