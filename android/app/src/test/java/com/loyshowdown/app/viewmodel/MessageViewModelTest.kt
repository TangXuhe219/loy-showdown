package com.loyshowdown.app.viewmodel

// 模块化迁移后 MessageViewModel 已移至 feature:message（2026-09-20 补导入，修复 :app 单测源集不可编译）
import com.loyshowdown.feature.message.viewmodel.MessageViewModel

import androidx.arch.core.executor.testing.InstantTaskExecutorRule
import com.google.gson.JsonParser
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.MessageRepository
import com.loyshowdown.core.data.service.MessageRealtimeBridge
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test

/**
 * MessageViewModel 单元测试。
 *
 * 测试会话加载、消息加载、发送消息、回复提及、官方消息、标记已读等核心功能。
 * Repository/Auth 以 mockk 打桩真实服务端 JSON（2026-08-23 接通真实服务端后）。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
@OptIn(ExperimentalCoroutinesApi::class)
class MessageViewModelTest {

    @get:Rule
    val instantRule = InstantTaskExecutorRule()

    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun teardown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `loadConversations - populates list`() = runTest(testDispatcher) {
        val viewModel = createViewModel()
        viewModel.loadConversations()
        advanceUntilIdle()
        assert(viewModel.uiState.value.conversations.isNotEmpty())
    }

    @Test
    fun `loadMessages - populates messages for conversation`() = runTest(testDispatcher) {
        val viewModel = createViewModel()
        viewModel.loadMessages("conv1")
        advanceUntilIdle()
        assert(viewModel.uiState.value.messages.isNotEmpty())
    }

    @Test
    fun `sendMessage - appends to messages`() = runTest(testDispatcher) {
        val viewModel = createViewModel()
        viewModel.loadMessages("conv1")
        advanceUntilIdle()
        val beforeCount = viewModel.uiState.value.messages.size
        viewModel.sendMessage("conv1", "hello")
        advanceUntilIdle()
        assert(viewModel.uiState.value.messages.size == beforeCount + 1)
        assert(viewModel.uiState.value.messages.last().text == "hello")
    }

    @Test
    fun `loadReplyMentions - populates list`() = runTest(testDispatcher) {
        val viewModel = createViewModel()
        viewModel.loadReplyMentions()
        advanceUntilIdle()
        assert(viewModel.uiState.value.replyMentions.isNotEmpty())
    }

    @Test
    fun `loadOfficialMessages - populates list`() = runTest(testDispatcher) {
        val viewModel = createViewModel()
        viewModel.loadOfficialMessages()
        advanceUntilIdle()
        assert(viewModel.uiState.value.officialMessages.isNotEmpty())
    }

    @Test
    fun `loadOfficialMessages - parses link fields`() = runTest(testDispatcher) {
        val viewModel = createViewModel()
        viewModel.loadOfficialMessages()
        advanceUntilIdle()
        val linked = viewModel.uiState.value.officialMessages.firstOrNull { it.linkType == "feedback" }
        assert(linked != null)
        assert(linked!!.linkId == "77")
    }

    @Test
    fun `markAsRead - updates isRead`() = runTest(testDispatcher) {
        val viewModel = createViewModel()
        viewModel.loadOfficialMessages()
        advanceUntilIdle()
        val msgId = "1"
        assert(!viewModel.uiState.value.officialMessages.first { it.id == msgId }.isRead)
        viewModel.markAsRead(msgId)
        advanceUntilIdle()
        assert(viewModel.uiState.value.officialMessages.first { it.id == msgId }.isRead)
    }

    private fun createViewModel(): MessageViewModel {
        val messageRepo = mockk<MessageRepository>(relaxed = true)
        val authRepo = mockk<AuthRepository>(relaxed = true)
        every { authRepo.getAccessTokenValue() } returns "test-token"

        // GET /social/messages — 会话列表。
        coEvery { messageRepo.getConversations(any(), any(), any()) } returns JsonParser.parseString(
            """
            {"conversations":[{"id":1,"participant_a_id":"me","participant_b_id":"peer1",
              "last_message_preview":"hi","last_message_sender_id":"peer1","last_message_at":"2026-08-01T10:00:00.000Z",
              "unread_count_a":0,"unread_count_b":1,"pinned_a":false,"pinned_b":false,
              "deleted_a":false,"deleted_b":false,"created_at":"2026-08-01T09:00:00.000Z","updated_at":"2026-08-01T10:00:00.000Z",
              "peer_account_id":"peer1","peer_nickname":"玩家A","peer_avatar_url":null}]}
            """.trimIndent(),
        ).asJsonObject

        // GET /social/messages/{id}/messages — 消息列表。
        coEvery { messageRepo.getConversationMessages(any(), any(), any(), any()) } returns JsonParser.parseString(
            """
            {"messages":[{"id":1,"conversation_id":1,"sender_id":"me","content":"你好",
              "message_type":"text","is_recalled":false,"recalled_at":null,"created_at":"2026-08-01T10:00:00.000Z"},
              {"id":2,"conversation_id":1,"sender_id":"peer1","content":"收到",
              "message_type":"text","is_recalled":false,"recalled_at":null,"created_at":"2026-08-01T10:01:00.000Z"}]}
            """.trimIndent(),
        ).asJsonObject

        // POST /social/messages/{id}/messages — 发送消息。
        coEvery { messageRepo.sendMessage(any(), any(), any()) } returns JsonParser.parseString(
            """{"message":{"id":3,"conversation_id":1,"sender_id":"me","content":"hello",
              "message_type":"text","is_recalled":false,"recalled_at":null,"created_at":"2026-08-01T10:02:00.000Z"}}""",
        ).asJsonObject

        // GET /social/notifications/replies — 回复与@。
        coEvery { messageRepo.listReplies(any(), any(), any(), any()) } returns JsonParser.parseString(
            """{"items":[{"id":11,"sender_id":"peer1","sender_name":"玩家B","sender_avatar_url":null,
              "type":"reply","source_type":"lineup","source_id":"l1","source_title":"我的阵容",
              "content_preview":"回复内容","is_read":false,"created_at":"2026-08-01T10:00:00.000Z"}]}""",
        ).asJsonObject

        // GET /api/messages — 官方消息（契约更新：仓库现直接返回 JSON 数组）。
        coEvery { messageRepo.getOfficialMessages(any()) } returns JsonParser.parseString(
            """[{"id":1,"type":"announcement","title":"版本更新","content":"v1.2.0 发布",
              "is_read":false,"created_at":"2026-08-01T10:00:00.000Z","read_at":null,
              "link_type":"feedback","link_id":"77"}]""",
        ).asJsonArray

        // 契约更新（2026-09）：MessageViewModel 新增 socialRepository 与 realtimeBridge 依赖。
        // VM init 会收集 presenceMessages，必须给真实 SharedFlow（relaxed mock 的 Flow 会让 collect 悬挂）。
        val realtimeBridge = mockk<MessageRealtimeBridge>()
        every { realtimeBridge.presenceMessages } returns MutableSharedFlow()

        return MessageViewModel(messageRepo, mockk(relaxed = true), authRepo, realtimeBridge)
    }
}
