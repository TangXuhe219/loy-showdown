package com.loyshowdown.feature.battleui.contract

import com.loyshowdown.core.data.model.online.OnlineServerMessage
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * 联机对战 WebSocket 客户端契约（ADR-007：实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 双连接设计：在场连接（presence，收挑战广播）+ 对战连接（battle，绑定房间槽位）。
 * 应用层心跳 15s / pong 超时 10s；指数退避自动重连；401 鉴权失败先刷新 token。
 */
interface OnlineBattleWsClientContract {

    /** 连接状态。 */
    enum class ConnectionState {
        DISCONNECTED,   // 未连接/已断开（不重连）
        CONNECTING,     // 正在建立连接
        CONNECTED,      // 已连接
        RECONNECTING,   // 断线等待退避重连中
    }

    /** 消息监听（供 ViewModel 订阅）。 */
    interface Listener {
        fun onMessage(msg: OnlineServerMessage)
        /** 网络断线（非主动断开）：在场连接恒重连，对战连接由上层决定是否继续。 */
        fun onDisconnected()
    }

    /** 在场连接状态。 */
    val presenceState: StateFlow<ConnectionState>

    /** 对战连接状态。 */
    val battleState: StateFlow<ConnectionState>

    /** 对战连接消息流。 */
    val battleMessages: SharedFlow<OnlineServerMessage>

    /** 在场连接消息流。 */
    val presenceMessages: SharedFlow<OnlineServerMessage>

    /** 建立/恢复在场连接（已连接则忽略；未登录则忽略）。 */
    fun connectPresence()

    /** 主动断开在场连接。 */
    fun disconnectPresence()

    /** 建立/恢复对战连接（已在同一房间保持连接 → 幂等忽略）。 */
    fun connectBattle(roomId: String, playerId: String)

    /** 主动断开对战连接（对战结束/宽限超时/离开）。 */
    fun disconnectBattle()

    /** 发送客户端消息（仅对战连接；未连接时忽略）。 */
    fun sendBattleMessage(json: String)
}
