package com.loyshowdown.feature.battleui.contract

/**
 * 实时通知推送器契约（ADR-007：实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 消费在场 WS 的 evt_notification / evt_new_message，以系统通知形式提示用户。
 * 通道：
 * - `loy_notifications`：互动通知（关注/点赞/评论/私信），IMPORTANCE_DEFAULT；
 * - `loy_messages`：聊天新消息，IMPORTANCE_DEFAULT。
 */
interface RealtimeNotifierContract {

    companion object {
        const val CHANNEL_NOTIFICATIONS = "loy_notifications"
        const val CHANNEL_MESSAGES = "loy_messages"
    }

    /** 创建通知通道（幂等；在首次推送时调用）。 */
    fun ensureChannels()

    /** 互动通知（EvtNotification）。 */
    fun postNotification(type: String, sourceTitle: String, contentPreview: String)

    /** 聊天新消息（EvtNewMessage）。 */
    fun postNewMessage(senderName: String, content: String)
}
