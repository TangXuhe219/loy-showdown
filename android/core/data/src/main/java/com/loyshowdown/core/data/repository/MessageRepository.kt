package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.MessageApi
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 消息仓库 —— 私信会话/消息、互动通知、官方消息、消息偏好设置。
 *
 * 实际实现效果（2026-08-23 对齐服务端契约）：
 * - 所有网络请求在 Dispatchers.IO 执行。
 * - 非 2xx 响应统一抛 [MessageException]（含服务端 message），由 ViewModel 捕获展示。
 * - DELETE /social/messages/{id} 服务端返回 204 无响应体，此处视为成功返回空 JsonObject。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 Repository 层）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class MessageRepository @Inject constructor(
    private val messageApi: MessageApi,
) {

    class MessageException(message: String, cause: Throwable? = null) : Exception(message, cause)

    // ═══════════════════════════════════════════════════════════════════
    // 私信 · 会话
    // ═══════════════════════════════════════════════════════════════════

    /** GET /social/messages — 会话列表（分页，置顶优先 + 最后消息倒序）。 */
    suspend fun getConversations(
        page: Int = 1,
        pageSize: Int = 20,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.getConversations] page=$page")
        request { messageApi.getConversations(page, pageSize, token) }
    }

    /** GET /social/messages/unread-count — 未读私信总数（响应 {"unread": N}）。 */
    suspend fun getConversationUnreadCount(token: String): JsonObject = withContext(Dispatchers.IO) {
        request { messageApi.getConversationUnreadCount(token) }
    }

    /** POST /social/messages — 创建/获取会话（body: {"peerAccountId": "..."}，响应 {"conversation": {...}}）。 */
    suspend fun startConversation(
        peerAccountId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.startConversation] peer=$peerAccountId")
        requestOrBlocked { messageApi.startConversation(mapOf("peerAccountId" to peerAccountId), token) }
    }

    /** GET /social/messages/{conversationId}/messages — 会话消息列表（分页）。 */
    suspend fun getConversationMessages(
        conversationId: String,
        page: Int = 1,
        pageSize: Int = 50,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.getConversationMessages] conv=$conversationId page=$page")
        request { messageApi.getConversationMessages(conversationId, page, pageSize, token) }
    }

    /** POST /social/messages/{conversationId}/messages — 发送消息（body: {"content": "..."}，响应 {"message": {...}}）。 */
    suspend fun sendMessage(
        conversationId: String,
        content: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.sendMessage] conv=$conversationId")
        requestOrBlocked { messageApi.sendMessage(conversationId, mapOf("content" to content), token) }
    }

    /** POST /social/messages/{conversationId}/read — 标记会话已读。 */
    suspend fun markConversationRead(
        conversationId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.markConversationRead] conv=$conversationId")
        request { messageApi.markConversationRead(conversationId, token) }
    }

    /** DELETE /social/messages/{conversationId} — 软删除会话（204 无响应体）。 */
    suspend fun deleteConversation(
        conversationId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.deleteConversation] conv=$conversationId")
        request { messageApi.deleteConversation(conversationId, token) }
    }

    /** POST /social/messages/{conversationId}/pin — 切换置顶（body: {"pinned": bool}）。 */
    suspend fun pinConversation(
        conversationId: String,
        pinned: Boolean,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.pinConversation] conv=$conversationId pinned=$pinned")
        request { messageApi.pinConversation(conversationId, mapOf("pinned" to pinned), token) }
    }

    /** POST /social/messages/messages/{messageId}/recall — 撤回消息（仅自己 2 分钟内）。 */
    suspend fun recallMessage(
        messageId: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.recallMessage] messageId=$messageId")
        request { messageApi.recallMessage(messageId, token) }
    }

    // ═══════════════════════════════════════════════════════════════════
    // 互动通知
    // ═══════════════════════════════════════════════════════════════════

    /**
     * GET /social/notifications — 通知列表（type 过滤 + 分页）。
     *
     * 2026-08-31 契约修正：服务端返回**裸 JSON 数组**（非 `{"notifications":[...]}` 包装对象）。
     */
    suspend fun listNotifications(
        type: String? = null,
        page: Int = 1,
        pageSize: Int = 20,
        token: String,
    ): com.google.gson.JsonArray = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.listNotifications] type=$type page=$page")
        requestArray { messageApi.listNotifications(type, page, pageSize, token) }
    }

    /** GET /social/notifications/unread-count — 未读计数按类型分组。 */
    suspend fun getNotificationUnreadCount(token: String): JsonObject = withContext(Dispatchers.IO) {
        request { messageApi.getNotificationUnreadCount(token) }
    }

    /** GET /social/notifications/replies — 回复+@提及列表（filter=all|mention）。 */
    suspend fun listReplies(
        filter: String = "all",
        page: Int = 1,
        pageSize: Int = 20,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.listReplies] filter=$filter page=$page")
        request { messageApi.listReplies(filter, page, pageSize, token) }
    }

    /** GET /social/notifications/likes — 收到喜欢列表（12 小时分组）。 */
    suspend fun listLikes(
        page: Int = 1,
        pageSize: Int = 20,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.listLikes] page=$page")
        request { messageApi.listLikes(page, pageSize, token) }
    }

    /** GET /social/notifications/followers — 新增粉丝列表（含 is_mutual）。 */
    suspend fun listFollowers(
        page: Int = 1,
        pageSize: Int = 20,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.listFollowers] page=$page")
        request { messageApi.listFollowers(page, pageSize, token) }
    }

    /** POST /social/notifications/{id}/read — 标记单条通知已读。 */
    suspend fun markNotificationRead(
        id: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.markNotificationRead] id=$id")
        request { messageApi.markNotificationRead(id, token) }
    }

    /** POST /social/notifications/read-all — 标记全部通知已读。 */
    suspend fun markAllNotificationsRead(token: String): JsonObject = withContext(Dispatchers.IO) {
        request { messageApi.markAllNotificationsRead(token) }
    }

    /** POST /social/notifications/read-by-type — 按类型标记已读（JSON body 契约，见 [MessageApi.markNotificationsReadByType]）。 */
    suspend fun markNotificationsReadByType(
        type: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.markNotificationsReadByType] type=$type")
        request { messageApi.markNotificationsReadByType(mapOf("type" to type), token) }
    }

    // ═══════════════════════════════════════════════════════════════════
    // 官方消息（/messages/official，C6 管理端数据源）
    // ═══════════════════════════════════════════════════════════════════

    /** GET /messages/official — 官方消息列表（响应为 JSON 数组）。 */
    suspend fun getOfficialMessages(
        token: String,
    ): com.google.gson.JsonArray = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.getOfficialMessages]")
        requestArray { messageApi.getOfficialMessages(token) }
    }

    /** GET /messages/official/unread-count — 官方消息未读计数（响应 {"count": N}）。 */
    suspend fun getOfficialUnreadCount(token: String): JsonObject = withContext(Dispatchers.IO) {
        request { messageApi.getOfficialUnreadCount(token) }
    }

    /** POST /messages/official/read-all — 批量标记官方消息已读。 */
    suspend fun markAllOfficialRead(token: String): JsonObject = withContext(Dispatchers.IO) {
        request { messageApi.markAllOfficialRead(token) }
    }

    /** POST /messages/official/{id}/read — 标记单条官方消息已读。 */
    suspend fun markOfficialRead(
        id: String,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.markOfficialRead] id=$id")
        request { messageApi.markOfficialRead(id, token) }
    }

    /** 领取结果（B4-1）：alreadyClaimed=true 为 409 幂等命中（amount/balance 不回传）。 */
    data class ClaimCoinResult(
        val alreadyClaimed: Boolean,
        val amount: Long?,
        val balance: Long?,
    )

    /**
     * 领取消息币附件 POST /messages/official/{id}/claim（B4-1 对齐 Web claimOfficialMessageCoin）。
     *
     * 实际实现效果：2xx →（alreadyClaimed=false, amount, balance）；**409=已领取作幂等成功**
     * （alreadyClaimed=true，UI 仅标记已领取不再发请求）；400=无附件 / 404=非本人 抛 [MessageException]。
     */
    suspend fun claimOfficialCoin(
        id: String,
        token: String,
    ): ClaimCoinResult = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.claimOfficialCoin] id=$id")
        val response = messageApi.claimOfficialCoin(id, token)
        when {
            response.isSuccessful -> {
                val body = response.body() ?: JsonObject()
                ClaimCoinResult(
                    alreadyClaimed = false,
                    amount = body.get("amount")?.takeIf { !it.isJsonNull }?.asLong,
                    balance = body.get("balance")?.takeIf { !it.isJsonNull }?.asLong,
                )
            }
            response.code() == 409 ->
                ClaimCoinResult(alreadyClaimed = true, amount = null, balance = null)
            else -> throw MessageException(parseErrorMessage(response))
        }
    }

    // ═══════════════════════════════════════════════════════════════════
    // 通讯录 / 关注
    // ═══════════════════════════════════════════════════════════════════

    /** GET /social/profiles/{accountId}/following — 关注列表（通讯录数据源，响应键 "users"）。 */
    suspend fun getFollowing(
        accountId: String,
        page: Int = 1,
        pageSize: Int = 20,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.getFollowing] accountId=$accountId page=$page")
        request { messageApi.getFollowing(accountId, page, pageSize, token) }
    }

    /** GET /social/profiles/{accountId}/followers — 粉丝列表（响应键 "users"）。 */
    suspend fun getFollowers(
        accountId: String,
        page: Int = 1,
        pageSize: Int = 20,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[MessageRepository.getFollowers] accountId=$accountId page=$page")
        request { messageApi.getFollowers(accountId, page, pageSize, token) }
    }

    // ═══════════════════════════════════════════════════════════════════
    // 消息提醒偏好 / 防骚扰设置
    // ═══════════════════════════════════════════════════════════════════

    /** GET /social/message-settings — 消息提醒偏好。 */
    suspend fun getMessageSettings(token: String): JsonObject = withContext(Dispatchers.IO) {
        request { messageApi.getMessageSettings(token) }
    }

    /** PUT /social/message-settings — 更新消息提醒偏好（全量回传）。 */
    suspend fun putMessageSettings(
        body: Map<String, Any?>,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        request { messageApi.putMessageSettings(body, token) }
    }

    /** GET /social/interaction-settings — 防骚扰/互动人群设置。 */
    suspend fun getInteractionSettings(token: String): JsonObject = withContext(Dispatchers.IO) {
        request { messageApi.getInteractionSettings(token) }
    }

    /** PUT /social/interaction-settings — 更新防骚扰/互动人群设置。 */
    suspend fun putInteractionSettings(
        body: Map<String, Any?>,
        token: String,
    ): JsonObject = withContext(Dispatchers.IO) {
        request { messageApi.putInteractionSettings(body, token) }
    }

    // ── 辅助 ──

    /** 统一请求包装：非 2xx 抛 [MessageException]，204/空响应体返回空 JsonObject。 */
    private inline fun request(block: () -> retrofit2.Response<JsonObject>): JsonObject {
        val response = block()
        if (!response.isSuccessful) {
            throw MessageException(parseErrorMessage(response))
        }
        return response.body() ?: JsonObject()
    }

    /**
     * 私信发送类请求包装（start/send 专用）：403 = 双向拉黑拦截。
     *
     * 服务端拉黑闸门返回**裸 403 无响应体**（private_messages.rs is_blacklisted →
     * StatusCode::FORBIDDEN），通用 parseErrorMessage 只能得到「HTTP 403」，
     * 用户无法理解被拒原因。此处按状态码映射为区分提示，文案对齐 Web 端
     * chat_send_blocked（W-M0-2「你已被对方拉黑，无法发送消息」）。
     */
    private inline fun requestOrBlocked(block: () -> retrofit2.Response<JsonObject>): JsonObject {
        val response = block()
        if (response.code() == 403) {
            throw MessageException(BLOCKED_BY_PEER_MESSAGE)
        }
        if (!response.isSuccessful) {
            throw MessageException(parseErrorMessage(response))
        }
        return response.body() ?: JsonObject()
    }

    /** 数组响应版本（官方消息列表等），响应体缺失时返回空数组。 */
    private inline fun requestArray(
        block: () -> retrofit2.Response<com.google.gson.JsonArray>,
    ): com.google.gson.JsonArray {
        val response = block()
        if (!response.isSuccessful) {
            throw MessageException(parseErrorMessage(response))
        }
        return response.body() ?: com.google.gson.JsonArray()
    }

    private fun parseErrorMessage(response: retrofit2.Response<*>): String {
        return try {
            val errorBody = response.errorBody()?.string().orEmpty()
            JsonParser.parseString(errorBody).asJsonObject
                .get("message")?.asString
                ?: "HTTP ${response.code()}"
        } catch (_: Exception) {
            "HTTP ${response.code()}"
        }
    }

    companion object {
        /** 双向拉黑拦截提示（对齐 Web chat_send_blocked / W-M0-2）。 */
        const val BLOCKED_BY_PEER_MESSAGE = "你已被对方拉黑，无法发送消息"
    }
}
