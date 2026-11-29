package com.loyshowdown.core.data

import android.util.Log
import com.google.gson.JsonObject
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.MessageRepository
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 未读角标全局容器（C6 WS 实时刷新）—— 消息中心 / 主页入口的统一数据源。
 *
 * 实际实现效果（2026-08-24 新增）：
 * - 单一真相源：互动通知（reply/mention/like/follow）、私信、官方消息三块未读数集中于此，
 *   由 [MessageCenterViewModel] 与 [ShowdownHubViewModel] 共同消费（L1-014 状态提升）；
 * - 刷新触发（服务端权威 + 零信任）：WS 推送（evt_notification / evt_new_message）或页面进入时
 *   调 [refresh] 全量重拉三个未读端点，不做乐观增量（服务端推送的 unread_count 含 message 类型，
 *   无法拆分为互动四类，直接复用会失真）；
 * - 合并防抖：generation 计数 + 进行中补拉循环 —— 高频推送（对局聊天）合并为串行全量拉取，
 *   保证「最终一次拉取覆盖期间全部推送」且不并发（L1-011 高频回调不重建）。
 *
 * ✅ 符合 L1-014（状态提升全局容器）、L2-017（非阻塞协程 + IO 调度）、L2-011（提取公共逻辑）
 */
@Singleton
class UnreadBadgeStore @Inject constructor(
    private val messageRepository: MessageRepository,
    private val authRepository: AuthRepository,
) {

    /** 未读角标快照。 */
    data class Badge(
        /** 拉取进行中（用于刷新态 UI）。 */
        val isLoading: Boolean = false,
        /** 至少成功拉取过一次（区分「首次骨架」与「刷新中保留旧数据」）。 */
        val loaded: Boolean = false,
        /** 互动通知未读合计（对齐服务端 total；total 缺失时按类型求和兜底）。 */
        val total: Int = 0,
        val reply: Int = 0,
        val mention: Int = 0,
        val like: Int = 0,
        val follow: Int = 0,
        /** 私信未读数（GET /social/messages/unread-count → unread）。 */
        val conversationUnread: Int = 0,
        /** 官方消息未读数（GET /messages/official/unread-count → count）。 */
        val officialUnread: Int = 0,
        val error: String? = null,
    ) {
        /** 三块未读合计（主页消息入口角标用）。 */
        val grandTotal: Int get() = total + conversationUnread + officialUnread
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _badge = MutableStateFlow(Badge())
    val badge: StateFlow<Badge> = _badge.asStateFlow()

    /** 拉取进行中标志（合并并发触发的刷新）。 */
    @Volatile
    private var refreshing = false

    /** 最新刷新请求代号；每触发一次 +1，进行中的循环据此判断是否需补拉。 */
    private var generation = 0L

    /**
     * 全量刷新未读角标（未登录置空）。
     *
     * 可被 WS 推送 / 页面进入 / 清除后多次调用；内部合并为串行全量拉取，
     * 拉取期间到达的新请求由补拉循环覆盖（最终一次拉取 = 最新权威快照）。
     */
    fun refresh() {
        val token = authRepository.getAccessTokenValue()
        if (token.isNullOrBlank()) {
            _badge.value = Badge()
            return
        }
        generation++
        if (refreshing) return
        refreshing = true
        _badge.value = _badge.value.copy(isLoading = true, error = null)
        scope.launch {
            try {
                // 补拉循环：拉取期间若 generation 前进（期间有推送/进入），再拉一次覆盖到最新。
                var rounds = 0
                do {
                    val target = generation
                    try {
                        pull(token)
                    } catch (e: Exception) {
                        Log.e(TAG, "未读角标刷新失败: ${e.message}")
                        _badge.value = _badge.value.copy(isLoading = false, error = e.message)
                        break
                    }
                    if (target == generation) break
                    rounds++
                } while (rounds < MAX_COALESCE_ROUNDS)
            } finally {
                refreshing = false
            }
        }
    }

    /** 清除全部未读：POST 互动通知 + 官方消息已读 → 角标归零（对齐 Flutter 清除提醒语义）。 */
    fun markAllRead() {
        val token = authRepository.getAccessTokenValue() ?: return
        scope.launch {
            try {
                messageRepository.markAllNotificationsRead(token)
                messageRepository.markAllOfficialRead(token)
                _badge.value = Badge(isLoading = false, loaded = true)
            } catch (e: Exception) {
                Log.e(TAG, "清除未读失败: ${e.message}")
                _badge.value = _badge.value.copy(error = e.message)
            }
        }
    }

    /** 拉取三个未读端点并发布权威快照。 */
    private suspend fun pull(token: String) {
        val notif = messageRepository.getNotificationUnreadCount(token)
        val reply = notif.intOr("reply")
        val mention = notif.intOr("mention")
        val like = notif.intOr("like")
        val follow = notif.intOr("follow")
        val serverTotal = notif.intOr("total")
        // 服务端 total 缺失（0）但类型有值时按类型求和兜底（对齐 MessageCenter 既有逻辑）。
        val total = if (serverTotal == 0 && (reply + mention + like + follow) > 0) {
            reply + mention + like + follow
        } else {
            serverTotal
        }
        val conversation = messageRepository.getConversationUnreadCount(token)
        val official = messageRepository.getOfficialUnreadCount(token)
        _badge.value = Badge(
            isLoading = false,
            loaded = true,
            total = total,
            reply = reply,
            mention = mention,
            like = like,
            follow = follow,
            conversationUnread = conversation.intOr("unread"),
            officialUnread = official.intOr("count"),
        )
    }

    private fun JsonObject.intOr(key: String): Int =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }
            ?.let { runCatching { it.asInt }.getOrNull() } ?: 0

    companion object {
        private const val TAG = "UnreadBadgeStore"
        /** 补拉循环上限（防极端高频下饿死；正常频率 1 轮即收敛）。 */
        private const val MAX_COALESCE_ROUNDS = 5
    }
}
