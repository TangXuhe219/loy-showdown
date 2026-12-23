package com.loyshowdown.feature.message.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonObject
import com.loyshowdown.core.data.model.online.OnlineServerMessage
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.MessageRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.service.MessageRealtimeBridge
import dagger.hilt.android.lifecycle.HiltViewModel
import java.time.Instant
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 消息/会话 ViewModel —— 私信会话、聊天消息、回复提及、官方消息、点赞/粉丝通知。
 *
 * 实际实现效果（2026-08-23 接通真实服务端）：
 * - 会话列表：GET /social/messages（分页，服务端置顶优先 + 最后消息倒序）
 * - 聊天消息：GET/POST /social/messages/{id}/messages；撤回 POST messages/{messageId}/recall；
 *   进入会话 POST /social/messages/{id}/read 标记已读
 * - 回复与@：GET /social/notifications/replies?filter=all|mention
 * - 官方消息：GET /api/messages；单条已读 POST /api/messages/{id}/read；批量已读 read-all
 * - 收到喜欢：GET /social/notifications/likes（12 小时分组聚合）
 * - 新增粉丝：GET /social/notifications/followers
 * - [C6-WS]：实时收发经 OnlineBattleWsClient 在场连接（evt_new_message）——聊天中实时追加 +
 *   已读；其他会话刷新列表未读；进入页面拉取 + 下拉刷新兜底（双通道）。
 * - 未登录时各列表返回空并置 error「请先登录」。
 *
 * ✅ 符合 L1-003（UI 零业务）、L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class MessageViewModel @Inject constructor(
    private val messageRepository: MessageRepository,
    private val socialRepository: SocialRepository,
    private val authRepository: AuthRepository,
    /** 在场 WS 实时消息桥（P3-5 契约化：app 壳委托 OnlineBattleWsClient，feature 不感知 app）。 */
    private val realtimeBridge: MessageRealtimeBridge,
) : ViewModel() {

    /** 当前打开的会话（loadMessages 设置；WS 实时消息据此判断「聊天中」追加 or 会话刷新）。 */
    private var activeConversationId: String? = null

    init {
        // C6：订阅在场 WS 实时消息（evt_new_message）→ 聊天中实时追加，否则会话列表刷新未读。
        viewModelScope.launch {
            realtimeBridge.presenceMessages.collect { msg ->
                if (msg is OnlineServerMessage.EvtNewMessage) onRealtimeMessage(msg)
            }
        }
    }

    /**
     * C6：实时消息到达。
     * - 自己发送的服务端回显 → 跳过（sendMessage 已本地追加）；
     * - 当前聊天中（activeConversationId 匹配）→ 追加到消息列表并标记已读；
     * - 其他会话 → 刷新会话列表（未读 +1 / 预览更新）。
     */
    private fun onRealtimeMessage(msg: OnlineServerMessage.EvtNewMessage) {
        val myId = authRepository.localSession()?.account?.id
        if (myId != null && msg.senderId == myId) return
        if (activeConversationId != null && msg.conversationId == activeConversationId) {
            val ui = MessageUi(
                id = msg.messageId,
                senderId = msg.senderId,
                senderName = msg.senderName,
                text = msg.content,
                timestamp = parseIsoMillis(msg.createdAt),
                isSelf = msg.senderId == myId,
            )
            _uiState.value = _uiState.value.copy(
                messages = _uiState.value.messages + ui,
                error = null,
            )
            markConversationRead(activeConversationId!!)
        } else {
            viewModelScope.launch { loadConversations(refresh = true) }
        }
    }

    // ── UI 数据类 ──

    /** 会话列表 UI 模型（对齐 Flutter Conversation）。 */
    data class ConversationUi(
        val id: String,
        val username: String,
        val peerAccountId: String,
        val avatarUrl: String?,
        val lastMessage: String,
        val timestamp: Long,
        val unreadCount: Int,
        val isPinned: Boolean,
        val isLastMessageFromMe: Boolean,
    )

    /** 聊天消息 UI 模型。 */
    data class MessageUi(
        val id: String,
        val senderId: String,
        val senderName: String,
        val text: String,
        val timestamp: Long,
        val isSelf: Boolean,
        val isRecalled: Boolean = false,
    )

    /** 回复与@通知 UI 模型（对齐 Flutter ReplyMentionItem）。 */
    data class NotificationUi(
        val id: String,
        val username: String,
        val avatarUrl: String?,
        val text: String,
        val timestamp: Long,
        val sourceTitle: String,
        val sourceType: String,
        val sourceId: String,
        /**
         * B4-8 `?comment=` 深链（对齐 Web commentId → ?replyTo= 用途的定位子集）：
         * 通知指向的具体评论 id；null = 服务端未带（跳详情页不定位）。
         */
        val commentId: String? = null,
        val isRead: Boolean,
        val type: String,
    )

    /** 官方消息 UI 模型。 */
    data class OfficialMessageUi(
        val id: String,
        val title: String,
        val body: String,
        val type: String, // announcement / system / event
        val timestamp: Long,
        val isRead: Boolean,
        /** 币附件（B4-1）：null=普通消息；领取语义对齐 Web coin_grant_amount/coin_claimed_at。 */
        val coinGrantAmount: Long? = null,
        val coinClaimedAt: String? = null,
        /** ADR-523：结构化跳转关联（link_type='feedback' + link_id=反馈 id）。 */
        val linkType: String? = null,
        val linkId: String? = null,
    ) {
        val hasGrant: Boolean get() = coinGrantAmount != null
        val isClaimed: Boolean get() = coinClaimedAt != null
    }

    /** 收到喜欢聚合组 UI 模型（对齐 Flutter LikeGroupItem）。 */
    data class LikeGroupUi(
        val id: String,
        val sourceType: String,
        val sourceId: String,
        val sourceTitle: String,
        val likeCount: Int,
        val representativeUsers: List<LikeUserUi>,
        val latestCreatedAt: Long,
    )

    data class LikeUserUi(
        val accountId: String,
        val nickname: String?,
        val avatarUrl: String?,
    )

    /** 新增粉丝通知 UI 模型（对齐 Flutter FollowerItem）。 */
    data class FollowerUi(
        val id: String,
        val followerId: String,
        val username: String,
        val avatarUrl: String?,
        val timestamp: Long,
        val isRead: Boolean,
        val isMutual: Boolean,
    )

    // ── UI 状态 ──

    data class UiState(
        val isLoading: Boolean = false,
        val isRefreshing: Boolean = false,
        val isLoadingMore: Boolean = false,
        val conversations: List<ConversationUi> = emptyList(),
        val messages: List<MessageUi> = emptyList(),
        val replyMentions: List<NotificationUi> = emptyList(),
        val officialMessages: List<OfficialMessageUi> = emptyList(),
        val likesReceived: List<LikeGroupUi> = emptyList(),
        val newFollowers: List<FollowerUi> = emptyList(),
        val conversationUnread: Int = 0,
        val hasMoreConversations: Boolean = false,
        val hasMoreMessages: Boolean = false,
        val hasMoreReplies: Boolean = false,
        val hasMoreOfficial: Boolean = false,
        val hasMoreLikes: Boolean = false,
        val hasMoreFollowers: Boolean = false,
        /** 币领取进行中的消息 id / 领取失败提示（B4-1，单次性；claimErrorId 定位失败卡片）。 */
        val claimingMessageId: String? = null,
        val claimError: String? = null,
        val claimErrorId: String? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    // ── 内部分页游标（全部运行在主线程，无需并发同步） ──
    private var conversationPage = 1
    private var messagePage = 1
    private var replyPage = 1
    private var officialPage = 1
    private var likesPage = 1
    private var followerPage = 1

    /** 当前登录用户账号 ID（isSelf / 「我: 」前缀判断用）。 */
    private val myAccountId: String? = authRepository.localSession()?.account?.id

    // ═══════════════════════════════════════════════════════════════════
    // 私信 · 会话列表
    // ═══════════════════════════════════════════════════════════════════

    /**
     * 加载会话列表。
     *
     * @param refresh true=重新拉第一页（下拉刷新）；false=由 [loadMoreConversations] 使用。
     */
    fun loadConversations(refresh: Boolean = true) {
        viewModelScope.launch {
            val token = requireToken() ?: run {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, isRefreshing = false, conversations = emptyList(),
                    error = "请先登录",
                )
                return@launch
            }
            if (refresh) {
                conversationPage = 1
                val hasData = _uiState.value.conversations.isNotEmpty()
                // 已有数据 → 下拉刷新态（isRefreshing）；无数据 → 首屏加载态（isLoading）。
                _uiState.value = _uiState.value.copy(
                    isLoading = !hasData, isRefreshing = hasData, error = null,
                )
            } else {
                _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            }
            try {
                val body = messageRepository.getConversations(page = conversationPage, token = token)
                val list = parseConversations(body)
                val hasMore = list.size >= PAGE_SIZE_CONVERSATIONS
                _uiState.value = if (refresh) {
                    _uiState.value.copy(
                        isRefreshing = false, isLoading = false,
                        conversations = list, hasMoreConversations = hasMore, error = null,
                    )
                } else {
                    _uiState.value.copy(
                        isLoading = false,
                        conversations = _uiState.value.conversations + list,
                        hasMoreConversations = hasMore, error = null,
                    )
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] loadConversations 失败: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false, isRefreshing = false, error = e.message,
                )
            }
        }
    }

    /** 分页加载更多会话（底部 footer 触发）。 */
    fun loadMoreConversations() {
        if (!_uiState.value.hasMoreConversations || _uiState.value.isLoadingMore) return
        conversationPage += 1
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoadingMore = true, error = null)
            try {
                val token = authRepository.getAccessTokenValue() ?: return@launch
                val body = messageRepository.getConversations(page = conversationPage, token = token)
                val list = parseConversations(body)
                _uiState.value = _uiState.value.copy(
                    isLoadingMore = false,
                    conversations = _uiState.value.conversations + list,
                    hasMoreConversations = list.size >= PAGE_SIZE_CONVERSATIONS,
                )
            } catch (e: Exception) {
                conversationPage -= 1
                _uiState.value = _uiState.value.copy(isLoadingMore = false, error = e.message)
            }
        }
    }

    /**
     * 发起私信 POST /social/messages（body: peerAccountId）。
     * @param onSuccess 回调会话 ID（UI 跳转 Chat 用）。
     */
    fun startConversation(peerAccountId: String, onSuccess: (String) -> Unit) {
        viewModelScope.launch {
            try {
                val token = requireToken() ?: return@launch
                val body = messageRepository.startConversation(peerAccountId.trim(), token)
                val conversation = body.getAsJsonObjectOrNull("conversation")
                val conversationId = conversation?.get("id")
                    ?.takeIf { !it.isJsonNull }?.asString
                if (conversationId.isNullOrEmpty()) {
                    _uiState.value = _uiState.value.copy(error = "发起失败：会话 ID 为空")
                } else {
                    Log.d("LoyShowdown", "[MessageVM] startConversation 成功 convId=$conversationId")
                    onSuccess(conversationId)
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] startConversation 失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    /** 切换置顶 POST /social/messages/{id}/pin（乐观更新 + 失败回滚）。 */
    fun togglePinConversation(conversationId: String, pinned: Boolean) {
        val previous = _uiState.value.conversations
        _uiState.value = _uiState.value.copy(
            conversations = previous.map {
                if (it.id == conversationId) it.copy(isPinned = pinned) else it
            },
            error = null,
        )
        viewModelScope.launch {
            try {
                val token = requireToken() ?: return@launch
                messageRepository.pinConversation(conversationId, pinned, token)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] togglePinConversation 失败: $e")
                // 失败回滚原状态。
                _uiState.value = _uiState.value.copy(conversations = previous, error = e.message)
            }
        }
    }

    /** 删除会话 DELETE /social/messages/{id}，成功后从列表移除。 */
    fun deleteConversation(conversationId: String, onSuccess: (() -> Unit)? = null) {
        viewModelScope.launch {
            try {
                val token = requireToken() ?: return@launch
                messageRepository.deleteConversation(conversationId, token)
                _uiState.value = _uiState.value.copy(
                    conversations = _uiState.value.conversations.filterNot { it.id == conversationId },
                    error = null,
                )
                onSuccess?.invoke()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] deleteConversation 失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    /** 拉取未读私信总数 GET /social/messages/unread-count（消息中心角标用）。 */
    fun loadConversationUnreadCount() {
        viewModelScope.launch {
            val token = requireToken() ?: return@launch
            try {
                val body = messageRepository.getConversationUnreadCount(token)
                val unread = body.get("unread")?.takeIf { !it.isJsonNull && it.isJsonPrimitive }
                    ?.let { runCatching { it.asInt }.getOrNull() } ?: 0
                _uiState.value = _uiState.value.copy(conversationUnread = unread)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] loadConversationUnreadCount 失败: $e")
            }
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    // 私信 · 聊天消息
    // ═══════════════════════════════════════════════════════════════════

    /**
     * 加载会话消息。
     *
     * @param refresh true=重新拉第一页（进入页面/手动刷新）；false=由 [loadMoreMessages] 使用。
     */
    fun loadMessages(conversationId: String, refresh: Boolean = true) {
        activeConversationId = conversationId
        viewModelScope.launch {
            val token = requireToken() ?: run {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, messages = emptyList(), error = "请先登录",
                )
                return@launch
            }
            if (refresh) {
                messagePage = 1
                _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            } else {
                _uiState.value = _uiState.value.copy(isLoadingMore = true, error = null)
            }
            try {
                val body = messageRepository.getConversationMessages(
                    conversationId, page = messagePage, pageSize = PAGE_SIZE_MESSAGES, token = token,
                )
                // 服务端按 created_at DESC 返回，反转为正序（最早在前）。
                val list = parseMessages(body).reversed()
                val hasMore = list.size >= PAGE_SIZE_MESSAGES
                _uiState.value = if (refresh) {
                    _uiState.value.copy(
                        isLoading = false, isLoadingMore = false,
                        messages = list, hasMoreMessages = hasMore, error = null,
                    )
                } else {
                    _uiState.value.copy(
                        isLoadingMore = false,
                        // 加载历史：新（更早）的消息插到最前，保持滚动位置。
                        messages = list + _uiState.value.messages,
                        hasMoreMessages = hasMore, error = null,
                    )
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] loadMessages 失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, isLoadingMore = false, error = e.message)
            }
        }
    }

    /** 向上加载更早的历史消息（滚动到顶部触发）。 */
    fun loadMoreMessages(conversationId: String) {
        if (!_uiState.value.hasMoreMessages || _uiState.value.isLoadingMore) return
        messagePage += 1
        loadMessages(conversationId, refresh = false)
    }

    /**
     * 发送消息 POST /social/messages/{id}/messages。
     * 服务端返回新消息后追加到列表尾部。
     */
    fun sendMessage(conversationId: String, text: String) {
        viewModelScope.launch {
            try {
                val token = requireToken() ?: return@launch
                val body = messageRepository.sendMessage(conversationId, text.trim(), token)
                val message = body.getAsJsonObjectOrNull("message")
                val ui = message?.let { parseMessage(it, myAccountId) }
                if (ui != null) {
                    _uiState.value = _uiState.value.copy(
                        messages = _uiState.value.messages + ui,
                        error = null,
                    )
                } else {
                    _uiState.value = _uiState.value.copy(error = "发送失败：服务端未返回消息")
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] sendMessage 失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    /**
     * 撤回消息 POST /social/messages/messages/{messageId}/recall（仅自己 2 分钟内）。
     * 成功后本地将消息标记为已撤回（居中显示「消息已撤回」）。
     */
    fun recallMessage(conversationId: String, messageId: String) {
        viewModelScope.launch {
            try {
                val token = requireToken() ?: return@launch
                messageRepository.recallMessage(messageId, token)
                _uiState.value = _uiState.value.copy(
                    messages = _uiState.value.messages.map {
                        if (it.id == messageId) it.copy(isRecalled = true, text = "") else it
                    },
                    error = null,
                )
                Log.d("LoyShowdown", "[MessageVM] recallMessage 成功 messageId=$messageId")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] recallMessage 失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    /** 进入会话标记已读 POST /social/messages/{id}/read。 */
    fun markConversationRead(conversationId: String) {
        viewModelScope.launch {
            val token = requireToken() ?: return@launch
            try {
                messageRepository.markConversationRead(conversationId, token)
                _uiState.value = _uiState.value.copy(
                    conversations = _uiState.value.conversations.map {
                        if (it.id == conversationId) it.copy(unreadCount = 0) else it
                    },
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] markConversationRead 失败: $e")
            }
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    // 回复与@（GET /social/notifications/replies?filter=all|mention）
    // ═══════════════════════════════════════════════════════════════════

    /**
     * 加载回复与@列表。
     * @param filter 'all'（回复+@）或 'mention'（仅@我），对齐 Flutter ReplyMentionFilter。
     */
    fun loadReplyMentions(filter: String = "all", refresh: Boolean = true) {
        viewModelScope.launch {
            val token = requireToken() ?: run {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, replyMentions = emptyList(), error = "请先登录",
                )
                return@launch
            }
            if (refresh) {
                replyPage = 1
                val hasData = _uiState.value.replyMentions.isNotEmpty()
                _uiState.value = _uiState.value.copy(
                    isLoading = !hasData, isRefreshing = hasData, error = null,
                )
            } else {
                _uiState.value = _uiState.value.copy(isLoadingMore = true, error = null)
            }
            try {
                val body = messageRepository.listReplies(filter = filter, page = replyPage, token = token)
                val list = parseNotifications(body.getAsJsonArrayOrNull("items"))
                _uiState.value = if (refresh) {
                    _uiState.value.copy(
                        isLoading = false, isLoadingMore = false,
                        replyMentions = list, hasMoreReplies = list.size >= PAGE_SIZE_NOTIFICATIONS,
                        error = null,
                    )
                } else {
                    _uiState.value.copy(
                        isLoadingMore = false,
                        replyMentions = _uiState.value.replyMentions + list,
                        hasMoreReplies = list.size >= PAGE_SIZE_NOTIFICATIONS, error = null,
                    )
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] loadReplyMentions 失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, isLoadingMore = false, error = e.message)
            }
        }
    }

    /** 分页加载更多回复与@。 */
    fun loadMoreReplyMentions() {
        if (!_uiState.value.hasMoreReplies || _uiState.value.isLoadingMore) return
        replyPage += 1
        loadReplyMentions(refresh = false)
    }

    /** 标记单条通知已读 POST /social/notifications/{id}/read（点击/展开时）。 */
    fun markNotificationRead(id: String) {
        viewModelScope.launch {
            val token = requireToken() ?: return@launch
            try {
                messageRepository.markNotificationRead(id, token)
                _uiState.value = _uiState.value.copy(
                    replyMentions = _uiState.value.replyMentions.map {
                        if (it.id == id) it.copy(isRead = true) else it
                    },
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] markNotificationRead 失败: $e")
            }
        }
    }

    /** 进入回复与@页时按类型批量已读（reply + mention 两个类型）。 */
    fun markReplyMentionsRead() {
        viewModelScope.launch {
            val token = requireToken() ?: return@launch
            try {
                messageRepository.markNotificationsReadByType("reply", token)
                messageRepository.markNotificationsReadByType("mention", token)
                _uiState.value = _uiState.value.copy(
                    replyMentions = _uiState.value.replyMentions.map { it.copy(isRead = true) },
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] markReplyMentionsRead 失败: $e")
            }
        }
    }

    /**
     * 按类型批量标记通知已读 POST /social/notifications/read-by-type?type=。
     * 供通知列表页进入时调用（如新增粉丝页 type=follow、收到喜欢页 type=like）。
     */
    fun markNotificationsReadByType(type: String) {
        viewModelScope.launch {
            val token = requireToken() ?: return@launch
            try {
                messageRepository.markNotificationsReadByType(type, token)
                // 同步本地列表已读状态。
                when (type) {
                    "follow" -> _uiState.value = _uiState.value.copy(
                        newFollowers = _uiState.value.newFollowers.map { it.copy(isRead = true) },
                    )
                    "like" -> Unit // 喜欢列表为聚合组，无单条 isRead 展示。
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] markNotificationsReadByType 失败: $e")
            }
        }
    }

    /** 本地乐观更新：回关后把新增粉丝标记为已互粉（配合本 VM 的 [followUser]）。 */
    fun markFollowerMutual(notificationId: String) {
        _uiState.value = _uiState.value.copy(
            newFollowers = _uiState.value.newFollowers.map {
                if (it.id == notificationId) it.copy(isMutual = true, isRead = true) else it
            },
        )
    }

    // ═══════════════════════════════════════════════════════════════════
    // 官方消息（GET /api/messages）
    // ═══════════════════════════════════════════════════════════════════

    /**
     * 加载官方消息列表。
     * @param refresh true=重新拉第一页；false=由 [loadMoreOfficialMessages] 使用。
     */
    fun loadOfficialMessages(refresh: Boolean = true) {
        viewModelScope.launch {
            val token = requireToken() ?: run {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, officialMessages = emptyList(), error = "请先登录",
                )
                return@launch
            }
            if (refresh) {
                officialPage = 1
                val hasData = _uiState.value.officialMessages.isNotEmpty()
                _uiState.value = _uiState.value.copy(
                    isLoading = !hasData, isRefreshing = hasData, error = null,
                )
            } else {
                _uiState.value = _uiState.value.copy(isLoadingMore = true, error = null)
            }
            try {
                val body = messageRepository.getOfficialMessages(token = token)
                val list = parseOfficialMessages(body)
                _uiState.value = if (refresh) {
                    _uiState.value.copy(
                        isLoading = false, isLoadingMore = false,
                        officialMessages = list, hasMoreOfficial = list.size >= PAGE_SIZE_OFFICIAL,
                        error = null,
                    )
                } else {
                    _uiState.value.copy(
                        isLoadingMore = false,
                        officialMessages = _uiState.value.officialMessages + list,
                        hasMoreOfficial = list.size >= PAGE_SIZE_OFFICIAL, error = null,
                    )
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] loadOfficialMessages 失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, isLoadingMore = false, error = e.message)
            }
        }
    }

    /** 分页加载更多官方消息。 */
    fun loadMoreOfficialMessages() {
        if (!_uiState.value.hasMoreOfficial || _uiState.value.isLoadingMore) return
        officialPage += 1
        loadOfficialMessages(refresh = false)
    }

    /**
     * 标记单条官方消息已读 POST /api/messages/{id}/read。
     * 本地同步更新 isRead。
     */
    fun markAsRead(messageId: String) {
        viewModelScope.launch {
            try {
                val token = requireToken() ?: return@launch
                messageRepository.markOfficialRead(messageId, token)
                _uiState.value = _uiState.value.copy(
                    officialMessages = _uiState.value.officialMessages.map { msg ->
                        if (msg.id == messageId) msg.copy(isRead = true) else msg
                    },
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] markAsRead 失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    /** 批量标记官方消息已读 POST /api/messages/read-all。 */
    fun markAllOfficialRead() {
        viewModelScope.launch {
            try {
                val token = requireToken() ?: return@launch
                messageRepository.markAllOfficialRead(token)
                _uiState.value = _uiState.value.copy(
                    officialMessages = _uiState.value.officialMessages.map { it.copy(isRead = true) },
                    error = null,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] markAllOfficialRead 失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    // 收到喜欢（GET /social/notifications/likes，12 小时分组）
    // ═══════════════════════════════════════════════════════════════════

    /** 加载收到喜欢列表（聚合分组）。 */
    fun loadLikesReceived(refresh: Boolean = true) {
        viewModelScope.launch {
            val token = requireToken() ?: run {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, likesReceived = emptyList(), error = "请先登录",
                )
                return@launch
            }
            if (refresh) {
                likesPage = 1
                val hasData = _uiState.value.likesReceived.isNotEmpty()
                _uiState.value = _uiState.value.copy(
                    isLoading = !hasData, isRefreshing = hasData, error = null,
                )
            } else {
                _uiState.value = _uiState.value.copy(isLoadingMore = true, error = null)
            }
            try {
                val body = messageRepository.listLikes(page = likesPage, token = token)
                val list = parseLikeGroups(body.getAsJsonArrayOrNull("groups"))
                _uiState.value = if (refresh) {
                    _uiState.value.copy(
                        isLoading = false, isLoadingMore = false,
                        likesReceived = list, hasMoreLikes = list.size >= PAGE_SIZE_NOTIFICATIONS,
                        error = null,
                    )
                } else {
                    _uiState.value.copy(
                        isLoadingMore = false,
                        likesReceived = _uiState.value.likesReceived + list,
                        hasMoreLikes = list.size >= PAGE_SIZE_NOTIFICATIONS, error = null,
                    )
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] loadLikesReceived 失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, isLoadingMore = false, error = e.message)
            }
        }
    }

    /** 分页加载更多收到喜欢。 */
    fun loadMoreLikesReceived() {
        if (!_uiState.value.hasMoreLikes || _uiState.value.isLoadingMore) return
        likesPage += 1
        loadLikesReceived(refresh = false)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 新增粉丝（GET /social/notifications/followers）
    // ═══════════════════════════════════════════════════════════════════

    /** 加载新增粉丝列表。 */
    fun loadNewFollowers(refresh: Boolean = true) {
        viewModelScope.launch {
            val token = requireToken() ?: run {
                _uiState.value = _uiState.value.copy(
                    isLoading = false, newFollowers = emptyList(), error = "请先登录",
                )
                return@launch
            }
            if (refresh) {
                followerPage = 1
                val hasData = _uiState.value.newFollowers.isNotEmpty()
                _uiState.value = _uiState.value.copy(
                    isLoading = !hasData, isRefreshing = hasData, error = null,
                )
            } else {
                _uiState.value = _uiState.value.copy(isLoadingMore = true, error = null)
            }
            try {
                val body = messageRepository.listFollowers(page = followerPage, token = token)
                val list = parseFollowers(body.getAsJsonArrayOrNull("items"))
                _uiState.value = if (refresh) {
                    _uiState.value.copy(
                        isLoading = false, isLoadingMore = false,
                        newFollowers = list, hasMoreFollowers = list.size >= PAGE_SIZE_NOTIFICATIONS,
                        error = null,
                    )
                } else {
                    _uiState.value.copy(
                        isLoadingMore = false,
                        newFollowers = _uiState.value.newFollowers + list,
                        hasMoreFollowers = list.size >= PAGE_SIZE_NOTIFICATIONS, error = null,
                    )
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] loadNewFollowers 失败: $e")
                _uiState.value = _uiState.value.copy(isLoading = false, isLoadingMore = false, error = e.message)
            }
        }
    }

    /** 分页加载更多新增粉丝。 */
    fun loadMoreNewFollowers() {
        if (!_uiState.value.hasMoreFollowers || _uiState.value.isLoadingMore) return
        followerPage += 1
        loadNewFollowers(refresh = false)
    }

    /**
     * 回关 POST /social/profiles/{userId}/follow（P3-5 由 SocialViewModel 迁入）。
     *
     * 实际实现效果（2026-08-23）：NewFollowersScreen 的「回关」按钮原走 SocialViewModel，
     * feature 拆分后 SocialViewModel 属 social 域、MessageViewModel 属 message 域，
     * 两者不得跨 feature 互引，故把 followUser 委托下沉到本 VM（注入 SocialRepository）。
     * UI 侧点击后紧跟 [markFollowerMutual] 本地把按钮切换为「已互粉」。
     */
    fun followUser(userId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再关注")
                socialRepository.followUser(userId, token)
                Log.d("LoyShowdown", "[MessageVM] 回关成功: userId=$userId")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] 回关失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    // 消息中心「清除提醒」（互动通知 read-all + 官方消息 read-all）
    // ═══════════════════════════════════════════════════════════════════

    /**
     * 清除全部消息提醒：POST /social/notifications/read-all + POST /api/messages/read-all。
     * 对齐 Flutter _clearAllNotifications（先批量已读再刷新未读数）。
     */
    fun clearAllNotifications(onDone: (() -> Unit)? = null) {
        viewModelScope.launch {
            val token = requireToken() ?: return@launch
            try {
                messageRepository.markAllNotificationsRead(token)
                messageRepository.markAllOfficialRead(token)
                _uiState.value = _uiState.value.copy(
                    officialMessages = _uiState.value.officialMessages.map { it.copy(isRead = true) },
                    error = null,
                )
                onDone?.invoke()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[MessageVM] clearAllNotifications 失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
            }
        }
    }

    // ── 辅助 ──

    private fun requireToken(): String? {
        val token = authRepository.getAccessTokenValue()
        if (token.isNullOrBlank()) {
            Log.w("LoyShowdown", "[MessageVM] 未登录，无法访问消息服务")
        }
        return token
    }

    // ── JSON 解析（对齐 Flutter Conversation/PrivateMessage/Notification 模型） ──

    private fun parseConversations(body: JsonObject): List<ConversationUi> {
        return body.getAsJsonArrayOrNull("conversations")
            ?.mapNotNull { elem ->
                if (!elem.isJsonObject) return@mapNotNull null
                val obj = elem.asJsonObject
                val id = obj.get("id")?.takeIf { !it.isJsonNull }?.asString ?: return@mapNotNull null
                val participantA = obj.get("participant_a_id")?.takeIf { !it.isJsonNull }?.asString ?: ""
                val participantB = obj.get("participant_b_id")?.takeIf { !it.isJsonNull }?.asString ?: ""
                val iAmA = myAccountId != null && myAccountId == participantA
                val unread = if (iAmA) {
                    obj.intOr("unread_count_a")
                } else {
                    obj.intOr("unread_count_b")
                }
                val pinned = if (iAmA) obj.boolOr("pinned_a") else obj.boolOr("pinned_b")
                val lastSenderId = obj.get("last_message_sender_id")?.takeIf { !it.isJsonNull }?.asString
                val lastPreview = obj.get("last_message_preview")?.takeIf { !it.isJsonNull }?.asString ?: ""
                val fromMe = myAccountId != null && lastSenderId == myAccountId
                val display = if (fromMe) "我: $lastPreview" else lastPreview
                ConversationUi(
                    id = id,
                    username = obj.get("peer_nickname")?.takeIf { !it.isJsonNull }?.asString
                        ?: obj.get("peer_account_id")?.takeIf { !it.isJsonNull }?.asString
                        ?: "未知用户",
                    peerAccountId = obj.get("peer_account_id")?.takeIf { !it.isJsonNull }?.asString ?: "",
                    avatarUrl = obj.get("peer_avatar_url")?.takeIf { !it.isJsonNull }?.asString,
                    lastMessage = display,
                    timestamp = obj.get("last_message_at")?.takeIf { !it.isJsonNull }?.asString
                        ?.let { parseIsoMillis(it) } ?: 0L,
                    unreadCount = unread,
                    isPinned = pinned,
                    isLastMessageFromMe = fromMe,
                )
            }
            ?: emptyList()
    }

    private fun parseMessages(body: JsonObject): List<MessageUi> {
        return body.getAsJsonArrayOrNull("messages")
            ?.mapNotNull { elem ->
                if (elem.isJsonObject) parseMessage(elem.asJsonObject, myAccountId) else null
            }
            ?: emptyList()
    }

    private fun parseMessage(obj: JsonObject, myId: String?): MessageUi {
        val senderId = obj.get("sender_id")?.takeIf { !it.isJsonNull }?.asString ?: ""
        return MessageUi(
            id = obj.get("id")?.takeIf { !it.isJsonNull }?.asString ?: "",
            senderId = senderId,
            senderName = "用户",
            text = obj.get("content")?.takeIf { !it.isJsonNull }?.asString ?: "",
            timestamp = obj.get("created_at")?.takeIf { !it.isJsonNull }?.asString
                ?.let { parseIsoMillis(it) } ?: 0L,
            isSelf = myId != null && senderId == myId,
            isRecalled = obj.boolOr("is_recalled"),
        )
    }

    private fun parseNotifications(list: com.google.gson.JsonArray?): List<NotificationUi> {
        return list?.mapNotNull { elem ->
            if (!elem.isJsonObject) return@mapNotNull null
            val obj = elem.asJsonObject
            val id = obj.get("id")?.takeIf { !it.isJsonNull }?.asString ?: return@mapNotNull null
            NotificationUi(
                id = id,
                username = obj.get("sender_name")?.takeIf { !it.isJsonNull }?.asString ?: "匿名用户",
                avatarUrl = obj.get("sender_avatar_url")?.takeIf { !it.isJsonNull }?.asString,
                text = obj.get("content_preview")?.takeIf { !it.isJsonNull }?.asString ?: "",
                timestamp = obj.get("created_at")?.takeIf { !it.isJsonNull }?.asString
                    ?.let { parseIsoMillis(it) } ?: 0L,
                sourceTitle = obj.get("source_title")?.takeIf { !it.isJsonNull }?.asString ?: "",
                sourceType = obj.get("source_type")?.takeIf { !it.isJsonNull }?.asString ?: "",
                sourceId = obj.get("source_id")?.takeIf { !it.isJsonNull }?.asString ?: "",
                commentId = obj.get("comment_id")?.takeIf { !it.isJsonNull }?.asString,
                isRead = obj.boolOr("is_read"),
                type = obj.get("type")?.takeIf { !it.isJsonNull }?.asString ?: "reply",
            )
        } ?: emptyList()
    }

    /**
     * 领取消息币附件（B4-1 对齐 Web claimOfficialMessageCoin）。
     *
     * 实际实现效果：仅对「有附件且未领取」的消息生效；成功或 409 幂等命中都把本地
     * `coinClaimedAt` 置为已领取（按钮翻「已领取」，不再重复请求）；失败置 [UiState.claimError]
     * 由卡片行内提示，不打断列表。
     */
    fun claimOfficialCoin(message: OfficialMessageUi) {
        if (!message.hasGrant || message.isClaimed) return
        viewModelScope.launch {
            val token = requireToken() ?: run {
                _uiState.value = _uiState.value.copy(claimError = "请先登录")
                return@launch
            }
            _uiState.value = _uiState.value.copy(claimingMessageId = message.id, claimError = null)
            try {
                messageRepository.claimOfficialCoin(message.id, token)
                val now = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", java.util.Locale.US)
                    .format(java.util.Date())
                _uiState.value = _uiState.value.copy(
                    claimingMessageId = null,
                    officialMessages = _uiState.value.officialMessages.map {
                        if (it.id == message.id) it.copy(coinClaimedAt = now) else it
                    },
                )
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[MessageVM] 领取消息币失败: $e")
                _uiState.value = _uiState.value.copy(
                    claimingMessageId = null,
                    claimError = e.message,
                    claimErrorId = message.id,
                )
            }
        }
    }

    /** 清除领取失败提示（卡片行内一次性）。 */
    fun clearClaimError() {
        _uiState.value = _uiState.value.copy(claimError = null, claimErrorId = null)
    }

    private fun parseOfficialMessages(list: com.google.gson.JsonArray?): List<OfficialMessageUi> {
        return list?.mapNotNull { elem ->
            if (!elem.isJsonObject) return@mapNotNull null
            val obj = elem.asJsonObject
            val id = obj.get("id")?.takeIf { !it.isJsonNull }?.asString ?: return@mapNotNull null
            OfficialMessageUi(
                id = id,
                title = obj.get("title")?.takeIf { !it.isJsonNull }?.asString ?: "",
                body = obj.get("content")?.takeIf { !it.isJsonNull }?.asString ?: "",
                type = obj.get("type")?.takeIf { !it.isJsonNull }?.asString ?: "system",
                timestamp = obj.get("created_at")?.takeIf { !it.isJsonNull }?.asString
                    ?.let { parseIsoMillis(it) } ?: 0L,
                isRead = obj.boolOr("is_read"),
                coinGrantAmount = obj.get("coin_grant_amount")?.takeIf { !it.isJsonNull }?.asLong,
                coinClaimedAt = obj.get("coin_claimed_at")?.takeIf { !it.isJsonNull }?.asString,
                linkType = obj.get("link_type")?.takeIf { !it.isJsonNull }?.asString,
                linkId = obj.get("link_id")?.takeIf { !it.isJsonNull }?.asString,
            )
        } ?: emptyList()
    }

    private fun parseLikeGroups(list: com.google.gson.JsonArray?): List<LikeGroupUi> {
        return list?.mapNotNull { elem ->
            if (!elem.isJsonObject) return@mapNotNull null
            val obj = elem.asJsonObject
            val sourceType = obj.get("source_type")?.takeIf { !it.isJsonNull }?.asString ?: ""
            val sourceId = obj.get("source_id")?.takeIf { !it.isJsonNull }?.asString ?: ""
            if (sourceId.isEmpty()) return@mapNotNull null
            val users = obj.getAsJsonArrayOrNull("representative_users")
                ?.mapNotNull { u ->
                    if (!u.isJsonObject) return@mapNotNull null
                    val uObj = u.asJsonObject
                    LikeUserUi(
                        accountId = uObj.get("account_id")?.takeIf { !it.isJsonNull }?.asString ?: "",
                        nickname = uObj.get("nickname")?.takeIf { !it.isJsonNull }?.asString,
                        avatarUrl = uObj.get("avatar_url")?.takeIf { !it.isJsonNull }?.asString,
                    )
                }
                ?: emptyList()
            LikeGroupUi(
                id = "$sourceType|$sourceId",
                sourceType = sourceType,
                sourceId = sourceId,
                sourceTitle = obj.get("source_title")?.takeIf { !it.isJsonNull }?.asString ?: "",
                likeCount = obj.intOr("like_count"),
                representativeUsers = users,
                latestCreatedAt = obj.get("latest_created_at")?.takeIf { !it.isJsonNull }?.asString
                    ?.let { parseIsoMillis(it) } ?: 0L,
            )
        } ?: emptyList()
    }

    private fun parseFollowers(list: com.google.gson.JsonArray?): List<FollowerUi> {
        return list?.mapNotNull { elem ->
            if (!elem.isJsonObject) return@mapNotNull null
            val obj = elem.asJsonObject
            val id = obj.get("id")?.takeIf { !it.isJsonNull }?.asString ?: return@mapNotNull null
            FollowerUi(
                id = id,
                followerId = obj.get("sender_id")?.takeIf { !it.isJsonNull }?.asString ?: "",
                username = obj.get("sender_name")?.takeIf { !it.isJsonNull }?.asString ?: "匿名用户",
                avatarUrl = obj.get("sender_avatar_url")?.takeIf { !it.isJsonNull }?.asString,
                timestamp = obj.get("created_at")?.takeIf { !it.isJsonNull }?.asString
                    ?.let { parseIsoMillis(it) } ?: 0L,
                isRead = obj.boolOr("is_read"),
                isMutual = obj.boolOr("is_mutual"),
            )
        } ?: emptyList()
    }

    private fun JsonObject.getAsJsonArrayOrNull(key: String) =
        if (has(key) && get(key).isJsonArray) getAsJsonArray(key) else null

    private fun JsonObject.getAsJsonObjectOrNull(key: String): JsonObject? =
        if (has(key) && get(key).isJsonObject) getAsJsonObject(key) else null

    private fun JsonObject.intOr(key: String): Int =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive }
            ?.let { runCatching { it.asInt }.getOrNull() } ?: 0

    private fun JsonObject.boolOr(key: String): Boolean =
        get(key)?.takeIf { !it.isJsonNull }?.let {
            if (it.isJsonPrimitive && it.asJsonPrimitive.isBoolean) {
                it.asBoolean
            } else {
                runCatching { it.asInt == 1 }.getOrElse { false }
            }
        } ?: false

    /** 解析 ISO-8601 时间字符串为 epoch millis（解析失败返回 0）。 */
    private fun parseIsoMillis(iso: String): Long = try {
        Instant.parse(iso).toEpochMilli()
    } catch (_: Exception) {
        0L
    }

    companion object {
        private const val PAGE_SIZE_CONVERSATIONS = 20
        private const val PAGE_SIZE_MESSAGES = 50
        private const val PAGE_SIZE_NOTIFICATIONS = 20
        private const val PAGE_SIZE_OFFICIAL = 20
    }
}
