package com.loyshowdown.feature.message.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.UnreadBadgeStore
import com.loyshowdown.core.data.repository.AuthRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 消息中心 ViewModel —— 未读角标汇总（互动通知按类型 + 私信 + 官方消息）。
 *
 * 实际实现效果（2026-08-23 接通真实服务端 / 2026-08-24 改为全局 Store 消费 + WS 实时刷新）：
 * - 数据源统一为 [UnreadBadgeStore]（全局单一真相源）：
 *   互动通知未读 GET /social/notifications/unread-count（total/reply/mention/like/follow）
 *   私信未读 GET /social/messages/unread-count（unread）
 *   官方消息未读 GET /messages/official/unread-count（count）
 * - 进入页面调 [loadMessages] 全量拉取；WS 推送（evt_notification / evt_new_message）由
 *   ChallengeViewModel 触发 Store 刷新 → 本 VM 通过 collect 实时跟随（通知中心角标实时更新，
 *   无需退出重进）。
 * - 清除提醒：[clearAllReminders] → POST /social/notifications/read-all + POST /messages/official/read-all。
 *
 * ✅ 符合 L1-014（状态提升全局容器）、L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class MessageCenterViewModel @Inject constructor(
    private val unreadBadgeStore: UnreadBadgeStore,
    private val authRepository: AuthRepository,
) : ViewModel() {

    /** 互动通知未读汇总（对齐 Flutter UnreadSummary）。 */
    data class NotificationUnread(
        val total: Int = 0,
        val reply: Int = 0,
        val mention: Int = 0,
        val like: Int = 0,
        val follow: Int = 0,
    ) {
        /** 回复与@合计（快捷入口角标用）。 */
        val replyAndMention: Int get() = reply + mention
    }

    data class UiState(
        val isLoading: Boolean = true,
        /** 互动通知未读（按类型分组）。 */
        val notificationUnread: NotificationUnread = NotificationUnread(),
        /** 私信未读数（会话入口角标）。 */
        val conversationUnread: Int = 0,
        /** 官方消息未读数（官方消息入口角标）。 */
        val officialUnread: Int = 0,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init {
        // 订阅全局未读快照：WS 推送 / 清除提醒 / 他页拉取都会经 Store 广播，此处实时跟随。
        viewModelScope.launch {
            unreadBadgeStore.badge.collect { badge ->
                val loggedIn = authRepository.isLoggedIn()
                _uiState.value = UiState(
                    // 首次加载显示骨架；刷新中（已有数据）保留旧角标避免闪烁。
                    isLoading = badge.isLoading && !badge.loaded,
                    notificationUnread = NotificationUnread(
                        total = badge.total,
                        reply = badge.reply,
                        mention = badge.mention,
                        like = badge.like,
                        follow = badge.follow,
                    ),
                    conversationUnread = badge.conversationUnread,
                    officialUnread = badge.officialUnread,
                    error = if (!loggedIn) "请先登录" else badge.error,
                )
            }
        }
        loadMessages()
    }

    /** 全量刷新未读角标（进入页面 / 错误态重试共用）。 */
    fun loadMessages() {
        unreadBadgeStore.refresh()
    }

    /**
     * 清除全部消息提醒：POST /social/notifications/read-all + POST /messages/official/read-all。
     * 成功后角标归零（对齐 Flutter _clearAllNotifications）。
     */
    fun clearAllReminders() {
        unreadBadgeStore.markAllRead()
    }
}
