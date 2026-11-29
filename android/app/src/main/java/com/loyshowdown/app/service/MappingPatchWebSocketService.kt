package com.loyshowdown.app.service

import android.util.Log
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetAliasRepository
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.*
import org.json.JSONObject
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 映射补丁 WebSocket 长连接服务。
 *
 * 已登录用户保持 WebSocket 长连接，接收服务端实时推送的 mapping_patch 事件，
 * 委托 [MappingPatchApplier] 即时应用补丁；ADR-129 起同一通道接收 `pet_alias`
 * （别名晋升/冲突冻结）事件 → [PetAliasRepository.refresh] 即时刷新本地别名索引。
 *
 * 特性：
 * - 自动重连（指数退避 2s → 4s → 8s → 16s → 30s 上限）
 * - 30 秒心跳保活
 * - 连接状态对外暴露（StateFlow）
 * - 应用补丁失败不阻断连接
 *
 * ✅ 符合 L1-013（统一经 Rust Core 接口操作数据）
 */
@Singleton
internal class MappingPatchWebSocketService @Inject constructor(
    private val authRepository: AuthRepository,
    private val mappingPatchApplier: MappingPatchApplier,
    private val petAliasRepository: PetAliasRepository,
) {
    companion object {
        private const val TAG = "MappingPatchWS"
        private const val HEARTBEAT_INTERVAL_MS = 30_000L
        private const val INITIAL_RECONNECT_DELAY_MS = 2_000L
        private const val MAX_RECONNECT_DELAY_MS = 30_000L
        private const val RECONNECT_DELAY_MULTIPLIER = 2.0
    }

    /** WebSocket 连接状态。 */
    enum class ConnectionState {
        DISCONNECTED,
        CONNECTING,
        CONNECTED,
    }

    private val _connectionState = MutableStateFlow(ConnectionState.DISCONNECTED)
    val connectionState: StateFlow<ConnectionState> = _connectionState.asStateFlow()

    private var webSocket: WebSocket? = null
    private var heartbeatJob: Job? = null
    private var reconnectJob: Job? = null
    private var scope: CoroutineScope? = null
    private var disposed = false

    private val okHttpClient = OkHttpClient.Builder()
        .pingInterval(HEARTBEAT_INTERVAL_MS, java.util.concurrent.TimeUnit.MILLISECONDS)
        .build()

    /** 建立 WebSocket 连接。 */
    fun connect(scope: CoroutineScope) {
        if (disposed) return
        this.scope = scope
        _connectionState.value = ConnectionState.CONNECTING

        val token = authRepository.getAccessTokenValue()
        if (token == null) {
            Log.w(TAG, "未登录，跳过 WebSocket 连接")
            _connectionState.value = ConnectionState.DISCONNECTED
            return
        }

        val serverConfig = com.loyshowdown.core.data.constants.ServerConfig
        val wsUrl = serverConfig.WS_BASE_URL.replace("http://", "ws://").replace("https://", "wss://") +
            "/ws/notifications?token=$token"

        val request = Request.Builder()
            .url(wsUrl)
            .build()

        webSocket = okHttpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) {
                Log.i(TAG, "#MAIN_SUCCESS WebSocket 连接已建立")
                _connectionState.value = ConnectionState.CONNECTED
                startHeartbeat()
            }

            override fun onMessage(ws: WebSocket, text: String) {
                handleMessage(text)
            }

            override fun onClosing(ws: WebSocket, code: Int, reason: String) {
                Log.d(TAG, "WebSocket 关闭中: code=$code reason=$reason")
            }

            override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                Log.d(TAG, "WebSocket 已关闭: code=$code reason=$reason")
                _connectionState.value = ConnectionState.DISCONNECTED
                stopHeartbeat()
                scheduleReconnect()
            }

            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                Log.e(TAG, "#SYS_ERROR WebSocket 连接失败: ${t.message}")
                _connectionState.value = ConnectionState.DISCONNECTED
                stopHeartbeat()
                scheduleReconnect()
            }
        })
    }

    /** 处理收到的 WebSocket 消息。 */
    private fun handleMessage(text: String) {
        try {
            val json = JSONObject(text)
            val type = json.optString("type")

            when (type) {
                "pong" -> {
                    // 心跳响应，无需处理
                }
                "mapping_patch" -> {
                    Log.d(TAG, "收到映射补丁: ${json.optString("pack_version", "unknown")}")
                    scope?.launch {
                        val result = mappingPatchApplier.applyPatch(json)
                        when (result.outcome) {
                            MappingPatchApplier.Outcome.APPLIED ->
                                Log.i(TAG, "补丁已应用: version=${result.packVersion}")
                            MappingPatchApplier.Outcome.SKIPPED ->
                                Log.d(TAG, "补丁已跳过（幂等）: version=${result.packVersion}")
                            MappingPatchApplier.Outcome.FAILED ->
                                Log.w(TAG, "补丁应用失败: ${result.error}")
                        }
                    }
                }
                // ADR-129：别名社区共识变化（晋升 / 冲突冻结）→ 重拉别名清单刷新本地索引
                // （对齐 Web `battlePatch.ts` 的 `case 'pet_alias'`；失败静默，索引变更经
                //  PetAliasRepository.revision 通知搜索侧重算）
                "pet_alias" -> {
                    Log.i(
                        TAG,
                        "收到别名共识变更: alias=${json.optString("alias")} " +
                            "promoted=${json.optBoolean("promoted")} version=${json.optString("version")}",
                    )
                    scope?.launch { petAliasRepository.refresh(force = true) }
                }
                else -> {
                    Log.d(TAG, "忽略未知事件类型: $type")
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "消息解析失败: ${e.message}")
        }
    }

    /** 启动心跳定时器。 */
    private fun startHeartbeat() {
        stopHeartbeat()
        heartbeatJob = scope?.launch {
            while (isActive) {
                delay(HEARTBEAT_INTERVAL_MS)
                webSocket?.send(JSONObject().apply { put("type", "ping") }.toString())
            }
        }
    }

    /** 停止心跳定时器。 */
    private fun stopHeartbeat() {
        heartbeatJob?.cancel()
        heartbeatJob = null
    }

    /** 安排自动重连（指数退避）。 */
    private fun scheduleReconnect() {
        if (disposed) return
        reconnectJob?.cancel()

        var delay = INITIAL_RECONNECT_DELAY_MS
        reconnectJob = scope?.launch {
            while (isActive && !disposed) {
                delay(delay)
                if (disposed) break
                Log.d(TAG, "尝试重连（延迟 ${delay}ms）")
                connect(scope!!)
                // 如果连接成功，_connectionState 会变为 CONNECTED，退出循环
                if (_connectionState.value == ConnectionState.CONNECTED) break
                delay = (delay * RECONNECT_DELAY_MULTIPLIER).toLong().coerceAtMost(MAX_RECONNECT_DELAY_MS)
            }
        }
    }

    /** 断开 WebSocket 连接并停止重连。 */
    fun disconnect() {
        disposed = true
        stopHeartbeat()
        reconnectJob?.cancel()
        webSocket?.close(1000, "客户端主动断开")
        webSocket = null
        _connectionState.value = ConnectionState.DISCONNECTED
    }

    /** 重置 disposed 标记（允许重新连接）。 */
    fun reset() {
        disposed = false
    }
}