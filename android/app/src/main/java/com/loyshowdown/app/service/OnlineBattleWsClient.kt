package com.loyshowdown.app.service

import android.util.Log
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.online.OnlineServerMessage
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.service.MessageRealtimeBridge
import com.loyshowdown.feature.battleui.contract.OnlineBattleWsClientContract
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.random.Random
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 联机对战 WebSocket 客户端（对齐 Rust battle-server `/ws` 冻结契约，
 * 依据《Android_联机客户端链路对齐检查表_20260824.md》§1.2）。
 *
 * 双连接设计（互不干扰）：
 * - **在场连接**（presence）：仅带 `?token=`，登录后常驻。服务端据此注册在线
 *   （`ONLINE_USERS`），接收神秘人挑战广播 `evt_match_challenge`；
 * - **对战连接**（battle）：带 `?token=&room_id=&player_id=`，绑定具体房间槽位，
 *   承载首发确认/行动/回合/结算/断线重连全部消息。
 *
 * 关键机制：
 * - 应用层心跳：每 15s 发 `{"type":"req_ping"}`；10s 未收 `evt_pong` 判定断线（对齐
 *   Flutter battle_websocket：15s 心跳 + 10s pong 超时）；
 * - 自动重连：指数退避 1s→16s + ±30% 抖动（对齐 battle_session_provider._startReconnect）；
 *   对战连接重连时携带原 room_id/player_id，服务端宽限期（30s）内恢复收 `evt_reconnect`；
 * - 401 鉴权失败：先经 AuthRepository 刷新 token（restore 内部 401→refresh→me）再重建。
 *
 * ✅ 符合 L1-012（WS 边界收敛）、L1-013（网络 IO 收敛在 service 层）、L2-017（非阻塞）
 */
@Singleton
class OnlineBattleWsClient @Inject constructor(
    private val okHttpClient: OkHttpClient,
    private val authRepository: AuthRepository,
) : OnlineBattleWsClientContract, MessageRealtimeBridge {
    // MessageRealtimeBridge 与 OnlineBattleWsClientContract 声明相同的 presenceMessages，
    // 由下方既有 override 同时满足（P3-5：feature:message 经窄契约消费，不感知 app 壳）。

    companion object {
        private const val TAG = "OnlineBattleWs"
        private const val HEARTBEAT_INTERVAL_MS = 15_000L
        private const val PONG_TIMEOUT_MS = 10_000L
        private const val INITIAL_RECONNECT_DELAY_MS = 1_000L
        private const val MAX_RECONNECT_DELAY_MS = 16_000L
    }

    // ── 状态（对外暴露供 UI 收集） ──

    private val _presenceState = MutableStateFlow(OnlineBattleWsClientContract.ConnectionState.DISCONNECTED)
    override val presenceState: StateFlow<OnlineBattleWsClientContract.ConnectionState> = _presenceState.asStateFlow()

    private val _battleState = MutableStateFlow(OnlineBattleWsClientContract.ConnectionState.DISCONNECTED)
    override val battleState: StateFlow<OnlineBattleWsClientContract.ConnectionState> = _battleState.asStateFlow()

    private val _battleMessages = MutableSharedFlow<OnlineServerMessage>(extraBufferCapacity = 128)
    override val battleMessages: SharedFlow<OnlineServerMessage> = _battleMessages.asSharedFlow()

    private val _presenceMessages = MutableSharedFlow<OnlineServerMessage>(extraBufferCapacity = 32)
    override val presenceMessages: SharedFlow<OnlineServerMessage> = _presenceMessages.asSharedFlow()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    // ── 对战连接状态（重连参数） ──
    private var battleWs: WebSocket? = null
    private var battleRoomId: String? = null
    private var battlePlayerId: String? = null
    private var battleActive = false          // 上层（ViewModel）希望保持对战连接
    private var battleHeartbeatJob: Job? = null
    private var battleReconnectJob: Job? = null
    private var battleLastPongAt: Long = 0L

    // ── 在场连接状态 ──
    private var presenceWs: WebSocket? = null
    private var presenceActive = false
    private var presenceHeartbeatJob: Job? = null
    private var presenceReconnectJob: Job? = null
    private var presenceLastPongAt: Long = 0L

    // ════════════════════════════════════════════════════════════════
    // 在场连接（挑战广播接收通道）
    // ════════════════════════════════════════════════════════════════

    /** 建立/恢复在场连接（已连接则忽略；未登录则忽略）。 */
    override fun connectPresence() {
        if (presenceActive && presenceWs != null && _presenceState.value == OnlineBattleWsClientContract.ConnectionState.CONNECTED) return
        presenceActive = true
        openPresenceConnection()
    }

    override fun disconnectPresence() {
        presenceActive = false
        presenceReconnectJob?.cancel()
        presenceHeartbeatJob?.cancel()
        presenceWs?.close(1000, "客户端主动断开")
        presenceWs = null
        _presenceState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
    }

    private fun openPresenceConnection() {
        val token = authRepository.getAccessTokenValue() ?: run {
            _presenceState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
            return
        }
        _presenceState.value = OnlineBattleWsClientContract.ConnectionState.CONNECTING
        val url = "${ServerConfig.WS_BASE_URL}/ws?token=$token"
        Log.d(TAG, "[presence] 连接: $url")
        presenceWs = okHttpClient.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onOpen(ws: WebSocket, response: Response) {
                    Log.i(TAG, "[presence] 连接建立")
                    _presenceState.value = OnlineBattleWsClientContract.ConnectionState.CONNECTED
                    presenceLastPongAt = System.currentTimeMillis()
                    startPresenceHeartbeat()
                }

                override fun onMessage(ws: WebSocket, text: String) {
                    val msg = parseMessage(text) ?: return
                    if (msg is OnlineServerMessage.EvtPong) {
                        presenceLastPongAt = System.currentTimeMillis()
                    }
                    scope.launch { _presenceMessages.emit(msg) }
                }

                override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                    Log.d(TAG, "[presence] 关闭: code=$code")
                    presenceWs = null
                    stopPresenceHeartbeat()
                    _presenceState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
                    if (presenceActive) schedulePresenceReconnect()
                }

                override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                    Log.w(TAG, "[presence] 失败: ${t.message} code=${response?.code}")
                    presenceWs = null
                    stopPresenceHeartbeat()
                    _presenceState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
                    if (presenceActive) {
                        // 401 → 先刷新 token 再重连（一次）。
                        if (response?.code == 401) {
                            scope.launch {
                                runCatching { authRepository.restore() }
                                if (presenceActive) openPresenceConnection()
                            }
                        } else {
                            schedulePresenceReconnect()
                        }
                    }
                }
            },
        )
    }

    private fun schedulePresenceReconnect() {
        presenceReconnectJob?.cancel()
        presenceReconnectJob = scope.launch {
            var delayMs = INITIAL_RECONNECT_DELAY_MS
            while (isActive && presenceActive) {
                delay(jitter(delayMs))
                if (!presenceActive) break
                _presenceState.value = OnlineBattleWsClientContract.ConnectionState.RECONNECTING
                openPresenceConnection()
                if (_presenceState.value == OnlineBattleWsClientContract.ConnectionState.CONNECTED) break
                delayMs = (delayMs * 2).coerceAtMost(MAX_RECONNECT_DELAY_MS)
            }
        }
    }

    private fun startPresenceHeartbeat() {
        presenceHeartbeatJob?.cancel()
        presenceHeartbeatJob = scope.launch {
            while (isActive && presenceActive) {
                delay(HEARTBEAT_INTERVAL_MS)
                val ws = presenceWs ?: break
                val now = System.currentTimeMillis()
                // 10s 未收 pong → 判定断线，主动触发重连。
                if (now - presenceLastPongAt > PONG_TIMEOUT_MS) {
                    Log.w(TAG, "[presence] 心跳超时，判定断线")
                    ws.cancel()
                    break
                }
                ws.send(JSONObject().apply {
                    put("type", "req_ping")
                    put("timestamp", now / 1000)
                }.toString())
            }
        }
    }

    private fun stopPresenceHeartbeat() {
        presenceHeartbeatJob?.cancel()
        presenceHeartbeatJob = null
    }

    // ════════════════════════════════════════════════════════════════
    // 对战连接（房间绑定 + 战斗消息）
    // ════════════════════════════════════════════════════════════════

    /**
     * 建立/恢复对战连接。
     *
     * @param roomId 房间 ID（重连时携带，服务端按槽位绑定）
     * @param playerId 本方槽位 player_id（p0/p1）
     */
    override fun connectBattle(roomId: String, playerId: String) {
        // 已在同一房间保持连接 → 忽略（幂等）。
        if (battleActive && battleRoomId == roomId && battlePlayerId == playerId &&
            _battleState.value == OnlineBattleWsClientContract.ConnectionState.CONNECTED
        ) return
        battleActive = true
        battleRoomId = roomId
        battlePlayerId = playerId
        openBattleConnection()
    }

    /** 主动断开对战连接（对战结束/宽限超时/离开）。 */
    override fun disconnectBattle() {
        battleActive = false
        battleReconnectJob?.cancel()
        battleHeartbeatJob?.cancel()
        battleWs?.close(1000, "客户端主动断开")
        battleWs = null
        _battleState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
    }

    /** 发送客户端消息（仅对战连接；未连接时忽略）。 */
    override fun sendBattleMessage(json: String) {
        battleWs?.send(json)
    }

    private fun openBattleConnection() {
        val token = authRepository.getAccessTokenValue() ?: run {
            _battleState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
            return
        }
        val roomId = battleRoomId ?: run {
            _battleState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
            return
        }
        val playerId = battlePlayerId ?: run {
            _battleState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
            return
        }
        _battleState.value = OnlineBattleWsClientContract.ConnectionState.CONNECTING
        val url = "${ServerConfig.WS_BASE_URL}/ws?token=$token&room_id=$roomId&player_id=$playerId"
        Log.d(TAG, "[battle] 连接: room=$roomId player=$playerId")
        battleWs = okHttpClient.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onOpen(ws: WebSocket, response: Response) {
                    Log.i(TAG, "[battle] 连接建立 room=$roomId")
                    _battleState.value = OnlineBattleWsClientContract.ConnectionState.CONNECTED
                    battleLastPongAt = System.currentTimeMillis()
                    startBattleHeartbeat()
                }

                override fun onMessage(ws: WebSocket, text: String) {
                    val msg = parseMessage(text) ?: return
                    if (msg is OnlineServerMessage.EvtPong) {
                        battleLastPongAt = System.currentTimeMillis()
                    }
                    scope.launch { _battleMessages.emit(msg) }
                }

                override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                    Log.d(TAG, "[battle] 关闭 room=$roomId code=$code")
                    battleWs = null
                    stopBattleHeartbeat()
                    _battleState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
                    if (battleActive) {
                        // 上层（OnlineBattleViewModel）监听 onDisconnected 处理宽限提示与 30s 计时。
                        scheduleBattleReconnect()
                    }
                }

                override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                    Log.w(TAG, "[battle] 失败 room=$roomId: ${t.message} code=${response?.code}")
                    battleWs = null
                    stopBattleHeartbeat()
                    _battleState.value = OnlineBattleWsClientContract.ConnectionState.DISCONNECTED
                    if (battleActive) {
                        if (response?.code == 401) {
                            scope.launch {
                                runCatching { authRepository.restore() }
                                if (battleActive) openBattleConnection()
                            }
                        } else {
                            scheduleBattleReconnect()
                        }
                    }
                }
            },
        )
    }

    private fun scheduleBattleReconnect() {
        battleReconnectJob?.cancel()
        battleReconnectJob = scope.launch {
            var delayMs = INITIAL_RECONNECT_DELAY_MS
            while (isActive && battleActive) {
                delay(jitter(delayMs))
                if (!battleActive) break
                _battleState.value = OnlineBattleWsClientContract.ConnectionState.RECONNECTING
                openBattleConnection()
                if (_battleState.value == OnlineBattleWsClientContract.ConnectionState.CONNECTED) break
                delayMs = (delayMs * 2).coerceAtMost(MAX_RECONNECT_DELAY_MS)
            }
        }
    }

    private fun startBattleHeartbeat() {
        battleHeartbeatJob?.cancel()
        battleHeartbeatJob = scope.launch {
            while (isActive && battleActive) {
                delay(HEARTBEAT_INTERVAL_MS)
                val ws = battleWs ?: break
                val now = System.currentTimeMillis()
                if (now - battleLastPongAt > PONG_TIMEOUT_MS) {
                    Log.w(TAG, "[battle] 心跳超时，判定断线")
                    ws.cancel()
                    break
                }
                ws.send(JSONObject().apply {
                    put("type", "req_ping")
                    put("timestamp", now / 1000)
                }.toString())
            }
        }
    }

    private fun stopBattleHeartbeat() {
        battleHeartbeatJob?.cancel()
        battleHeartbeatJob = null
    }

    // ════════════════════════════════════════════════════════════════
    // 工具
    // ════════════════════════════════════════════════════════════════

    /** 指数退避 + ±30% 抖动。 */
    private fun jitter(baseMs: Long): Long {
        val jitterRange = (baseMs * 0.3f).toLong().coerceAtLeast(100L)
        return (baseMs + Random.nextLong(-jitterRange, jitterRange)).coerceAtLeast(200L)
    }

    /** 文本 → 协议消息；解析失败仅日志（不中断连接，容忍服务端新事件）。 */
    private fun parseMessage(text: String): OnlineServerMessage? {
        return try {
            OnlineServerMessage.fromJson(JSONObject(text))
        } catch (e: Exception) {
            Log.w(TAG, "消息解析失败: ${e.message} | ${text.take(200)}")
            null
        }
    }
}
