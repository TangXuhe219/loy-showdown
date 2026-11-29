package com.loyshowdown.feature.battleui

import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.SelectedTeamStore
import com.loyshowdown.core.data.UnreadBadgeStore
import com.loyshowdown.core.data.api.OnlineMatchApi
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.online.OnlineServerMessage
import com.loyshowdown.core.data.model.online.OnlineTeamSpecBuilder
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.google.gson.JsonObject as GsonJsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.BattleFlowState
import com.loyshowdown.feature.battleui.contract.AcceptChallengeSettings
import com.loyshowdown.feature.battleui.contract.OnlineBattleWsClientContract
import com.loyshowdown.feature.battleui.contract.RealtimeNotifierContract
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * 神秘人挑战 ViewModel（C3）—— 在线在场 + 挑战广播接收 + 接受。
 *
 * 对齐 Flutter `notification_websocket_provider` + `match_challenge_provider`：
 * - 登录后维持「在场 WS」连接（`/ws?token=`），服务端据此注册在线并 1s 一波广播
 *   `evt_match_challenge`（Rust 架构：挑战广播走对战 WS 在场连接，与 Flutter /chat/ws 通道不同）；
 * - 收到广播且满足守卫（接收挑战开关开启 + 非对战中）→ 弹出匿名挑战窗（倒计时线性递减）；
 * - 接受：当前出战阵容 → TeamSpec → POST /match/challenge/accept → 成功携带
 *   roomId/playerId 进在线对战（matchType=pvp_human 参与评分）。
 *
 * 在场连接与登录态每 10s 调和一次（覆盖登录/登出/前后台切换，无独立 auth 流可订阅）。
 *
 * ✅ 符合 L1-012（WS 边界收敛）、L1-014（全局状态）、L2-017（suspend 非阻塞）
 */
@HiltViewModel
class ChallengeViewModel @Inject constructor(
    private val wsClient: OnlineBattleWsClientContract,
    private val onlineMatchApi: OnlineMatchApi,
    private val teamSpecBuilder: OnlineTeamSpecBuilder,
    private val authRepository: AuthRepository,
    private val teamRepository: TeamRepository,
    private val selectedTeamStore: SelectedTeamStore,
    private val battleFlowState: BattleFlowState,
    private val realtimeNotifier: RealtimeNotifierContract,
    private val unreadBadgeStore: UnreadBadgeStore,
    private val acceptChallengeSettings: AcceptChallengeSettings,
) : ViewModel() {

    /** 挑战弹窗数据（null = 无弹窗）。 */
    data class ChallengeUi(
        val challengeId: String,
        val expiresInSeconds: Int,
        val packFamilyId: String,
        val remainingSeconds: Int,
    )

    /** 接受成功 → 宿主导航到在线对战。 */
    data class AcceptResult(
        val roomId: String,
        val playerId: String,
        val opponentName: String,
        val teamId: String?,
    )

    private val _challenge = MutableStateFlow<ChallengeUi?>(null)
    val challenge: StateFlow<ChallengeUi?> = _challenge.asStateFlow()

    private val _acceptResult = MutableSharedFlow<AcceptResult>(extraBufferCapacity = 4)
    val acceptResult: SharedFlow<AcceptResult> = _acceptResult.asSharedFlow()

    /** 弹窗内提示（接受中 / 错误文案）。 */
    private val _notice = MutableStateFlow<String?>(null)
    val notice: StateFlow<String?> = _notice.asStateFlow()

    private var accepting = false
    private var countdownJob: Job? = null

    /** 接收挑战开关（设置页 accept_challenge，默认 true）。 */
    private var acceptChallengeEnabled = true

    /**
     * 启动：收集在场消息 + 每 10s 调和在场连接与登录态。
     * 由全局 Overlay（LoyShowdownApp）在 LaunchedEffect 中调用一次。
     */
    fun start(context: Context) {
        // 监听「接收对战挑战」设置（设置页/不再弹出 共用同一 DataStore 键）。
        viewModelScope.launch {
            acceptChallengeSettings.acceptChallengeFlow(context).collect { enabled ->
                acceptChallengeEnabled = enabled
            }
        }
        viewModelScope.launch {
            wsClient.presenceMessages.collect { msg ->
                when (msg) {
                    is OnlineServerMessage.EvtMatchChallenge -> onChallengeBroadcast(msg)
                    // C6：互动通知 / 聊天新消息 → 系统通知（任意页面可感知）+ 全局未读角标实时刷新。
                    is OnlineServerMessage.EvtNotification -> {
                        realtimeNotifier.postNotification(
                            type = msg.type,
                            sourceTitle = msg.sourceTitle,
                            contentPreview = msg.contentPreview,
                        )
                        unreadBadgeStore.refresh()
                    }
                    is OnlineServerMessage.EvtNewMessage -> {
                        realtimeNotifier.postNewMessage(
                            senderName = msg.senderName,
                            content = msg.content,
                        )
                        // 私信未读角标随之刷新（服务端权威全量重拉）。
                        unreadBadgeStore.refresh()
                    }
                    else -> Unit
                }
            }
        }
        viewModelScope.launch {
            while (isActive) {
                val loggedIn = authRepository.isLoggedIn()
                val state = wsClient.presenceState.value
                if (loggedIn && state != OnlineBattleWsClientContract.ConnectionState.CONNECTED &&
                    state != OnlineBattleWsClientContract.ConnectionState.CONNECTING
                ) {
                    wsClient.connectPresence()
                } else if (!loggedIn) {
                    wsClient.disconnectPresence()
                }
                delay(PRESENCE_RECONCILE_MS)
            }
        }
    }

    /** 挑战广播 → 守卫过滤 → 弹窗。 */
    private fun onChallengeBroadcast(msg: OnlineServerMessage.EvtMatchChallenge) {
        // 守卫：设置关闭 或 对战中（battleFlowActive）不弹；同 challengeId 忽略（服务端去重）。
        if (!acceptChallengeEnabled) return
        if (battleFlowState.active.value) return
        val current = _challenge.value
        if (current?.challengeId == msg.challengeId) return
        presentChallenge(msg)
    }

    private fun presentChallenge(msg: OnlineServerMessage.EvtMatchChallenge) {
        _notice.value = null
        _challenge.value = ChallengeUi(
            challengeId = msg.challengeId,
            expiresInSeconds = msg.expiresInSeconds,
            packFamilyId = msg.packFamilyId,
            remainingSeconds = msg.expiresInSeconds.coerceIn(0, 15),
        )
        startCountdown()
    }

    private fun startCountdown() {
        countdownJob?.cancel()
        countdownJob = viewModelScope.launch {
            while (isActive) {
                val cur = _challenge.value ?: break
                if (cur.remainingSeconds <= 0) {
                    // 倒计时归零 → 自动关闭（对齐 Flutter popup 归零自动关）。
                    _challenge.value = null
                    break
                }
                delay(1_000)
                _challenge.value = cur.copy(remainingSeconds = cur.remainingSeconds - 1)
            }
        }
    }

    /** 接受挑战：当前阵容 → TeamSpec → POST /match/challenge/accept。 */
    fun accept() {
        if (accepting) return
        val challenge = _challenge.value ?: return
        accepting = true
        _notice.value = "正在接受挑战..."
        viewModelScope.launch {
            try {
                // 阵容校验（对齐 Flutter match_challenge_popup：无阵容弹提示）。
                val teamId = selectedTeamStore.teamId
                val team = if (teamId != null) teamRepository.loadTeam(teamId) else null
                if (team == null || team.slots.none { it.petFormId != null }) {
                    _notice.value = "请先在 Showdown 中选择一支出战阵容"
                    accepting = false
                    return@launch
                }
                val session = authRepository.localSession()
                val playerName = session?.player?.nickname?.takeIf { it.isNotBlank() }
                    ?: session?.account?.username ?: "玩家"
                val accountId = session?.account?.id ?: ""
                val clientPlayerId = session?.player?.id?.takeIf { it.isNotBlank() } ?: accountId

                val teamSpec = teamSpecBuilder.build(team)
                // 在线匹配/房间/挑战统一走 org.json 序列化（OnlineMatchApi 透传 String body）。
                val body = JSONObject().apply {
                    put("challenge_id", challenge.challengeId)
                    put("player_name", playerName)
                    put("pack_family_id", ServerConfig.PACK_FAMILY_ID)
                    put("pack_version", ServerConfig.PACK_VERSION)
                    put("team", teamSpec)
                    if (clientPlayerId.isNotBlank()) put("client_player_id", clientPlayerId)
                }
                val token = authRepository.getAccessTokenValue() ?: throw IllegalStateException("未登录")
                val resp = onlineMatchApi.acceptChallenge(body.toString(), "Bearer $token")
                if (!resp.isSuccessful) {
                    _notice.value = "接受失败（HTTP ${resp.code()}）"
                    accepting = false
                    return@launch
                }
                val json = resp.body()?.let { runCatching { JSONObject(it) }.getOrNull() } ?: run {
                    _notice.value = "接受失败：空响应"
                    accepting = false
                    return@launch
                }
                if (json.optString("status") == "matched") {
                    val roomId = json.optString("room_id")
                    val playerId = json.optString("player_id")
                    if (roomId.isBlank() || playerId.isBlank()) {
                        _notice.value = "接受失败：缺少房间信息"
                        accepting = false
                        return@launch
                    }
                    _challenge.value = null
                    _notice.value = null
                    accepting = false
                    _acceptResult.emit(
                        AcceptResult(
                            roomId = roomId,
                            playerId = playerId,
                            opponentName = json.optString("opponent_name"),
                            teamId = teamId,
                        ),
                    )
                } else {
                    // 校验链失败：challenge_not_found / challenge_taken / self_challenge /
                    // pack_mismatch / challenge_expired（服务端 message 为中文）。
                    _notice.value = json.optString("message").ifBlank { "挑战已失效，请重试" }
                    accepting = false
                    // 失败后弹窗保留 2 秒让用户看到原因，再自动关闭。
                    viewModelScope.launch {
                        delay(2_000)
                        _challenge.value = null
                        _notice.value = null
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "接受挑战失败: ${e.message}")
                _notice.value = "网络错误，请重试"
                accepting = false
            }
        }
    }

    /** 关闭弹窗（不持久化偏好）。 */
    fun close() {
        countdownJob?.cancel()
        _challenge.value = null
        _notice.value = null
    }

    /** 「不再弹出」：写入偏好并关闭（对齐 Flutter 与设置页 accept_challenge 共用同一键）。 */
    fun setNeverAgain(context: Context) {
        viewModelScope.launch {
            acceptChallengeSettings.setAcceptChallenge(context, false)
            close()
        }
    }

    companion object {
        private const val TAG = "ChallengeVM"
        private const val PRESENCE_RECONCILE_MS = 10_000L
    }
}
