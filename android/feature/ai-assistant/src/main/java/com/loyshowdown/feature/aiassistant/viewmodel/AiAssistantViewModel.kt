package com.loyshowdown.feature.aiassistant.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.AiAssistantRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * 通用 AI 助手 ViewModel（ADR-045 AD-7 对齐批 2026-10-24 · 欠账 B2）。
 *
 * ## 实际实现效果
 * - **会话制对话**：新建/切换/重命名/置顶/软删会话；发送时带 `conversation_id` 续聊，
 *   首问无会话则消费流首事件 `meta` 认领会话 id（与 Web aiAssistantStore.ask 同语义）。
 * - **SSE 流式**：正文/思考分通道（AD-4 思考不落库、只在流内渲染）；`done.message_id`
 *   回填服务端消息 id 作为删除/反馈凭据（ADR-128）。
 * - **档案选择**：默认选 is_default 档案；切换档案时若已在会话中则同步换绑
 *   （PATCH conversations/{id}，服务端不刷新 updated_at）。
 * - **错误即失败**（L1-019）：不做本地伪回答；网络/鉴权错误经 error 呈现。
 * - 已知差距（登记欠账清单 B2 收尾项）：404 自愈重发、消息翻页加载、markdown 渲染、
 *   停止生成（服务端流取消）——均为 Web 已有、本批未含的细化项。
 */
@HiltViewModel
class AiAssistantViewModel @Inject constructor(
    private val repository: AiAssistantRepository,
) : ViewModel() {

    /** 对话消息 UI 模型（serverId 为落库凭据；流式中为 null）。 */
    data class ChatMessageUi(
        val localId: Long,
        val serverId: String?,
        val role: String,
        val content: String,
        val thinking: String?,
        val groundedWarning: List<String>?,
        val status: String, // streaming / done / error
        val error: String?,
        val feedback: String? = null, // like / dislike / null
    )

    data class UiState(
        val profiles: List<AiAssistantRepository.ModelProfile> = emptyList(),
        val selectedProfileId: String? = null,
        val conversations: List<AiAssistantRepository.ConversationSummary> = emptyList(),
        val conversationsLoading: Boolean = false,
        val currentConversationId: String? = null,
        val messages: List<ChatMessageUi> = emptyList(),
        val messagesLoading: Boolean = false,
        val streaming: Boolean = false,
        val input: String = "",
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    private var msgSeq = 0L

    init {
        refresh()
    }

    /** 首载：档案（默认选中）+ 会话列表首页。 */
    fun refresh() {
        viewModelScope.launch {
            runCatching { repository.listProfiles() }
                .onSuccess { profiles ->
                    _uiState.update {
                        it.copy(
                            profiles = profiles,
                            selectedProfileId = it.selectedProfileId
                                ?: profiles.firstOrNull { p -> p.isDefault }?.id
                                ?: profiles.firstOrNull()?.id,
                        )
                    }
                }
            loadConversations()
        }
    }

    private suspend fun loadConversations() {
        _uiState.update { it.copy(conversationsLoading = true) }
        val list = runCatching { repository.listConversations() }.getOrDefault(emptyList())
        _uiState.update {
            it.copy(conversationsLoading = false, conversations = list, error = null)
        }
    }

    /** 翻更早一页会话（keyset 三项游标取自当前末项；20 条/页）。 */
    fun loadMoreConversations() {
        val last = _uiState.value.conversations.lastOrNull() ?: return
        viewModelScope.launch {
            val more = runCatching {
                repository.listConversations(
                    cursorPinned = last.pinned,
                    cursorUpdatedAt = last.updatedAt,
                    cursorId = last.id,
                )
            }.getOrDefault(emptyList())
            if (more.isNotEmpty()) {
                _uiState.update { st ->
                    val known = st.conversations.map { c -> c.id }.toSet()
                    st.copy(conversations = st.conversations + more.filter { it.id !in known })
                }
            }
        }
    }

    /** 切换档案；已在会话中则同步换绑该会话。 */
    fun selectProfile(profileId: String) {
        _uiState.update { it.copy(selectedProfileId = profileId) }
        val convId = _uiState.value.currentConversationId ?: return
        viewModelScope.launch {
            runCatching { repository.updateConversation(convId, modelProfileId = profileId) }
                .onSuccess {
                    _uiState.update { st ->
                        st.copy(conversations = st.conversations.map { c ->
                            if (c.id == convId) c.copy(modelProfileId = profileId) else c
                        })
                    }
                }
        }
    }

    /** 新建会话并切入（绑定当前选中档案）。 */
    fun newConversation() {
        viewModelScope.launch {
            val conv = runCatching {
                repository.createConversation(_uiState.value.selectedProfileId)
            }.getOrNull() ?: return@launch
            _uiState.update {
                it.copy(
                    conversations = listOf(conv) + it.conversations,
                    currentConversationId = conv.id,
                    messages = emptyList(),
                    error = null,
                )
            }
        }
    }

    /** 切换会话：加载消息（契约倒序新→旧，界面按时间序展示 = 反转）。 */
    fun selectConversation(conversationId: String) {
        if (_uiState.value.streaming) return
        _uiState.update {
            it.copy(currentConversationId = conversationId, messagesLoading = true, messages = emptyList())
        }
        viewModelScope.launch {
            val msgs = runCatching { repository.listMessages(conversationId) }
                .getOrDefault(emptyList())
            _uiState.update {
                it.copy(
                    messagesLoading = false,
                    messages = msgs.asReversed().map { m ->
                        ChatMessageUi(
                            localId = ++msgSeq,
                            serverId = m.id,
                            role = m.role,
                            content = m.content,
                            thinking = null, // 思考不落库（AD-4），历史消息无思考通道
                            groundedWarning = null,
                            status = "done",
                            error = null,
                        )
                    },
                )
            }
        }
    }

    /** 重命名会话（服务端 title ≤30 字）。 */
    fun renameConversation(conversationId: String, title: String) {
        val t = title.trim().take(30)
        if (t.isEmpty()) return
        viewModelScope.launch {
            runCatching { repository.updateConversation(conversationId, title = t) }
                .onSuccess {
                    _uiState.update { st ->
                        st.copy(conversations = st.conversations.map { c ->
                            if (c.id == conversationId) c.copy(title = t) else c
                        })
                    }
                }
        }
    }

    /** 置顶切换。 */
    fun togglePinConversation(conversation: AiAssistantRepository.ConversationSummary) {
        viewModelScope.launch {
            runCatching {
                repository.updateConversation(conversation.id, pinned = !conversation.pinned)
            }.onSuccess {
                _uiState.update { st ->
                    st.copy(conversations = st.conversations.map { c ->
                        if (c.id == conversation.id) c.copy(pinned = !conversation.pinned) else c
                    })
                }
            }
        }
    }

    /** 软删会话；删除的是当前会话则清空消息面。 */
    fun deleteConversation(conversationId: String) {
        viewModelScope.launch {
            runCatching { repository.deleteConversation(conversationId) }
                .onSuccess {
                    _uiState.update { st ->
                        st.copy(
                            conversations = st.conversations.filter { it.id != conversationId },
                            currentConversationId =
                                if (st.currentConversationId == conversationId) null else st.currentConversationId,
                            messages =
                                if (st.currentConversationId == conversationId) emptyList() else st.messages,
                        )
                    }
                }
        }
    }

    fun setInput(text: String) {
        _uiState.update { it.copy(input = text) }
    }

    /** 发送提问（风格 fact；会话中续聊带历史 10 条，首问不带）。 */
    fun send() {
        val question = _uiState.value.input.trim()
        if (question.isEmpty() || _uiState.value.streaming) return
        val profileId = _uiState.value.selectedProfileId
        if (profileId == null) {
            _uiState.update { it.copy(error = "no_profile") }
            return
        }
        _uiState.update { it.copy(input = "") }
        viewModelScope.launch {
            streamQuestion(question, profileId, _uiState.value.currentConversationId)
        }
    }

    private suspend fun streamQuestion(
        question: String,
        profileId: String,
        conversationId: String?,
    ) {
        val userLocal = ++msgSeq
        val aiLocal = ++msgSeq
        _uiState.update {
            it.copy(
                messages = it.messages + listOf(
                    ChatMessageUi(userLocal, null, "user", question, null, null, "done", null),
                    ChatMessageUi(aiLocal, null, "assistant", "", "", null, "streaming", null),
                ),
                streaming = true,
                error = null,
            )
        }
        try {
            repository.ask(
                question = question,
                style = "fact",
                modelProfileId = profileId,
                contextBlocks = null,
                conversationId = conversationId,
                historyLimit = if (conversationId != null) 10 else 0,
            ) { ev -> applyStreamEvent(aiLocal, ev) }
        } catch (e: Exception) {
            applyStreamEvent(
                aiLocal,
                AiAssistantRepository.AiStreamEvent.Error(e.message ?: "网络错误"),
            )
        } finally {
            _uiState.update { st ->
                st.copy(
                    streaming = false,
                    messages = st.messages.map {
                        if (it.localId == aiLocal && it.status == "streaming") it.copy(status = "done") else it
                    },
                )
            }
        }
    }

    /** 单事件归并到当前 assistant 消息（正文/思考/告警分通道，语义对齐 Web）。 */
    private fun applyStreamEvent(assistantLocalId: Long, ev: AiAssistantRepository.AiStreamEvent) {
        _uiState.update { st ->
            st.copy(
                currentConversationId = when (ev) {
                    // 首问隐式新建：认领 meta 会话 id，后续提问自动续聊
                    is AiAssistantRepository.AiStreamEvent.Meta -> ev.conversationId
                    else -> st.currentConversationId
                },
                messages = st.messages.map { m ->
                    if (m.localId != assistantLocalId) m else when (ev) {
                        is AiAssistantRepository.AiStreamEvent.Delta ->
                            m.copy(content = m.content + ev.text)
                        is AiAssistantRepository.AiStreamEvent.Thinking ->
                            m.copy(thinking = (m.thinking ?: "") + ev.text)
                        is AiAssistantRepository.AiStreamEvent.GroundedWarning ->
                            m.copy(groundedWarning = ev.entities)
                        is AiAssistantRepository.AiStreamEvent.Done ->
                            m.copy(serverId = ev.messageId?.toString(), status = "done")
                        is AiAssistantRepository.AiStreamEvent.Error ->
                            m.copy(status = "error", error = ev.message)
                        else -> m
                    }
                },
            )
        }
    }

    /** 删除消息（仅服务端已落库消息可删——流式中/ephemeral 无凭据）。 */
    fun deleteMessage(message: ChatMessageUi) {
        val convId = _uiState.value.currentConversationId ?: return
        val serverId = message.serverId ?: return
        viewModelScope.launch {
            runCatching { repository.deleteMessage(convId, serverId) }
                .onSuccess {
                    _uiState.update { st ->
                        st.copy(messages = st.messages.filter { it.localId != message.localId })
                    }
                }
        }
    }

    /** 回答反馈（ADR-128 👍👎，锚 done.message_id）。 */
    fun sendFeedback(message: ChatMessageUi, verdict: String) {
        val convId = _uiState.value.currentConversationId ?: return
        val serverId = message.serverId ?: return
        viewModelScope.launch {
            runCatching { repository.sendFeedback(convId, serverId, verdict) }
                .onSuccess {
                    _uiState.update { st ->
                        st.copy(messages = st.messages.map {
                            if (it.localId == message.localId) it.copy(feedback = verdict) else it
                        })
                    }
                }
        }
    }

    /** 重新回答（ADR-128 retry 标记）：复用上一条用户提问。 */
    fun regenerate(message: ChatMessageUi) {
        if (_uiState.value.streaming) return
        val idx = _uiState.value.messages.indexOfFirst { it.localId == message.localId }
        if (idx <= 0) return
        val userMsg = _uiState.value.messages.subList(0, idx).lastOrNull { it.role == "user" } ?: return
        val profileId = _uiState.value.selectedProfileId ?: return
        viewModelScope.launch {
            _uiState.update { st ->
                st.copy(messages = st.messages.filter { it.localId != message.localId })
            }
            streamQuestion(userMsg.content, profileId, _uiState.value.currentConversationId)
        }
    }

    /** 清错误提示。 */
    fun clearError() {
        _uiState.update { it.copy(error = null) }
    }
}
