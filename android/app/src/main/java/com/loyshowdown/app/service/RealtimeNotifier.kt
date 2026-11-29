package com.loyshowdown.app.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import dagger.hilt.android.qualifiers.ApplicationContext
import com.loyshowdown.feature.battleui.contract.RealtimeNotifierContract
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 实时通知推送器（C6）—— 消费在场 WS 的 evt_notification / evt_new_message，
 * 以系统通知形式提示用户（任意页面均可感知；点击进入消息中心由系统通知隐式完成）。
 *
 * 通道：
 * - `loy_notifications`：互动通知（关注/点赞/评论/私信），IMPORTANCE_DEFAULT；
 * - `loy_messages`：聊天新消息，IMPORTANCE_DEFAULT。
 *
 * ✅ 符合 L1-014（全局状态收敛）、L2-017（非阻塞）
 */
@Singleton
class RealtimeNotifier @Inject constructor(
    @ApplicationContext private val appContext: Context,
) : RealtimeNotifierContract {
    companion object {
        const val CHANNEL_NOTIFICATIONS = "loy_notifications"
        const val CHANNEL_MESSAGES = "loy_messages"
        private const val NOTIF_NOTIFICATIONS_ID = 9001
        private const val NOTIF_MESSAGES_ID = 9002
    }

    /** 创建通知通道（幂等；在首次推送时调用）。 */
    override fun ensureChannels() {
        val mgr = appContext.getSystemService(NotificationManager::class.java)
        mgr.createNotificationChannel(
            NotificationChannel(
                CHANNEL_NOTIFICATIONS,
                "互动通知",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply { description = "关注 / 点赞 / 评论 / 私信通知" },
        )
        mgr.createNotificationChannel(
            NotificationChannel(
                CHANNEL_MESSAGES,
                "私信消息",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply { description = "聊天新消息实时提醒" },
        )
    }

    /** 互动通知（EvtNotification）。 */
    override fun postNotification(type: String, sourceTitle: String, contentPreview: String) {
        val title = when (type) {
            "follow" -> "$sourceTitle 关注了你"
            "like" -> "$sourceTitle 喜欢了你的内容"
            "reply" -> "$sourceTitle 回复了你"
            "message" -> "$sourceTitle 发来私信"
            else -> "$sourceTitle 有新动态"
        }
        val text = contentPreview.ifBlank { "点击查看详情" }
        post(CHANNEL_NOTIFICATIONS, NOTIF_NOTIFICATIONS_ID, title, text)
    }

    /** 聊天新消息（EvtNewMessage）。 */
    override fun postNewMessage(senderName: String, content: String) {
        post(CHANNEL_MESSAGES, NOTIF_MESSAGES_ID, "$senderName 发来新消息", content)
    }

    private fun post(channelId: String, id: Int, title: String, text: String) {
        ensureChannels()
        val mgr = appContext.getSystemService(NotificationManager::class.java)
        val notification = Notification.Builder(appContext, channelId)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .build()
        mgr.notify(id, notification)
    }
}
