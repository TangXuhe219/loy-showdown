package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.FeedbackApi
import com.loyshowdown.core.data.model.FeedbackItem
import com.loyshowdown.core.data.model.FeedbackMessage
import com.loyshowdown.core.data.model.FeedbackSubmitRequest
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 反馈仓库 —— 提交反馈 / 我的反馈列表 / confirm / reopen。
 *
 * 实际实现效果（2026-08-23，对齐 Flutter feedback_api_client）：
 * - 所有网络请求在 Dispatchers.IO 执行；
 * - 非 2xx 响应统一抛 [FeedbackException]（含服务端 message），由 ViewModel 捕获展示；
 * - submitFeedback 响应 {"id", "message", "possible_duplicate_of"?}（201/200 视为成功）；
 * - getMyFeedbacks 响应 {"feedbacks": [FeedbackItem 列表], "page", "page_size"}；
 * - confirm/reopen 响应 {"feedback": FeedbackItem}。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 Repository 层）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class FeedbackRepository @Inject constructor(
    private val feedbackApi: FeedbackApi,
) {

    class FeedbackException(message: String, cause: Throwable? = null) : Exception(message, cause)

    /** 提交反馈结果（对齐 Flutter FeedbackSubmitResult）。 */
    data class SubmitResult(
        /** 服务端分配的反馈 ID。 */
        val id: Int,
        /** 展示给用户的成功提示消息。 */
        val message: String,
        /** 可能重复的反馈 ID（可空，服务端相似度去重标记）。 */
        val possibleDuplicateOf: Int?,
    )

    /** ADR-461：回复结果（新消息 + 状态可能已变化的反馈条目）。 */
    data class ReplyResult(
        val message: FeedbackMessage,
        val feedback: FeedbackItem,
    )

    /**
     * 提交反馈（POST /feedback，requireAuth）。
     *
     * @param request 请求体（feedback_type / description / env_info / screenshots，字段 snake_case）
     * @param token 认证 token
     */
    suspend fun submitFeedback(request: FeedbackSubmitRequest, token: String): SubmitResult =
        withContext(Dispatchers.IO) {
            Log.i("LoyShowdown", "[FeedbackRepository.submit] type=${request.feedbackType.apiValue}")
            val response = feedbackApi.submitFeedback(request.toJson(), token)
            if (!response.isSuccessful) throw FeedbackException(parseErrorMessage(response))
            val json = response.body() ?: throw FeedbackException("空响应体")
            SubmitResult(
                id = json.get("id")?.takeIf { !it.isJsonNull }?.asInt ?: 0,
                message = json.get("message")?.takeIf { !it.isJsonNull }?.asString
                    ?: "已提交，感谢您的反馈",
                possibleDuplicateOf = json.get("possible_duplicate_of")
                    ?.takeIf { !it.isJsonNull }?.asInt,
            )
        }

    /**
     * 我的反馈列表（GET /feedback/mine，requireAuth，按创建时间倒序）。
     *
     * @param token 认证 token
     * @param page 页码（1 起始）
     * @param pageSize 每页条数
     */
    suspend fun getMyFeedbacks(
        token: String,
        page: Int = 1,
        pageSize: Int = 50,
    ): List<FeedbackItem> = withContext(Dispatchers.IO) {
        Log.i("LoyShowdown", "[FeedbackRepository.getMyFeedbacks] page=$page, pageSize=$pageSize")
        val response = feedbackApi.getMyFeedback(page, pageSize, token)
        if (!response.isSuccessful) throw FeedbackException(parseErrorMessage(response))
        val json = response.body() ?: throw FeedbackException("空响应体")
        val arr = json.getAsJsonArray("feedbacks") ?: throw FeedbackException("响应缺少 feedbacks 字段")
        arr.mapNotNull { element ->
            if (element.isJsonObject) FeedbackItem.fromJson(element.asJsonObject) else null
        }
    }

    /**
     * 确认反馈已解决（PUT /feedback/{id}/confirm，pending_verification → closed）。
     *
     * @param id 反馈 ID
     * @param token 认证 token
     * @return 更新后的反馈条目（响应 feedback 字段）
     */
    suspend fun confirmFeedback(id: Int, token: String): FeedbackItem =
        feedbackAction(id, action = "confirm", token = token)

    /**
     * 反馈问题未解决（PUT /feedback/{id}/reopen，pending_verification → in_progress）。
     *
     * @param id 反馈 ID
     * @param token 认证 token
     * @return 更新后的反馈条目（响应 feedback 字段）
     */
    suspend fun reopenFeedback(id: Int, token: String): FeedbackItem =
        feedbackAction(id, action = "reopen", token = token)

    /**
     * 读取整段反馈会话线程（GET /feedback/{id}/messages，ADR-461）。
     *
     * @return 按 id 升序的消息列表（append-only，服务端已排序）
     */
    suspend fun getMessages(id: Int, token: String): List<FeedbackMessage> =
        withContext(Dispatchers.IO) {
            Log.i("LoyShowdown", "[FeedbackRepository.getMessages] id=$id")
            val response = feedbackApi.getMessages(id, token)
            if (!response.isSuccessful) throw FeedbackException(parseErrorMessage(response))
            val json = response.body() ?: throw FeedbackException("空响应体")
            val arr = json.getAsJsonArray("messages")
                ?: throw FeedbackException("响应缺少 messages 字段")
            arr.mapNotNull { element ->
                if (element.isJsonObject) FeedbackMessage.fromJson(element.asJsonObject) else null
            }
        }

    /**
     * 追加一条反馈回复（POST /feedback/{id}/messages，ADR-461）。
     *
     * 服务端可能按 D2 自动推进状态（closed→pending / pending_verification→in_progress），
     * 因此响应同时返回新消息与更新后的反馈条目。
     *
     * @param token 认证 token（保持第三位置参数——既有 FeedbackViewModel 位置调用不破坏）
     * @param tags 问题标签（可选；悬浮助手局末补充反馈，服务端去重合并挂到父条目
     *   feedback_tags join 表，管理端据此筛选——老服务端忽略未知字段，向后兼容）。
     */
    suspend fun reply(
        id: Int,
        content: String,
        token: String,
        tags: List<String> = emptyList(),
    ): ReplyResult =
        withContext(Dispatchers.IO) {
            Log.i("LoyShowdown", "[FeedbackRepository.reply] id=$id, len=${content.length}, tags=${tags.size}")
            val body = JsonObject().apply {
                addProperty("content", content)
                if (tags.isNotEmpty()) {
                    add("tags", JsonArray().apply { tags.forEach { add(it) } })
                }
            }
            val response = feedbackApi.reply(id, body, token)
            if (!response.isSuccessful) throw FeedbackException(parseErrorMessage(response))
            val json = response.body() ?: throw FeedbackException("空响应体")
            val messageJson = json.get("message")?.takeIf { it.isJsonObject }?.asJsonObject
                ?: throw FeedbackException("响应缺少 message 字段")
            val feedbackJson = json.get("feedback")?.takeIf { it.isJsonObject }?.asJsonObject
                ?: throw FeedbackException("响应缺少 feedback 字段")
            ReplyResult(
                message = FeedbackMessage.fromJson(messageJson),
                feedback = FeedbackItem.fromJson(feedbackJson),
            )
        }

    /** 通用 confirm/reopen 请求（对齐 Flutter _feedbackActionRequest）。 */
    private suspend fun feedbackAction(id: Int, action: String, token: String): FeedbackItem =
        withContext(Dispatchers.IO) {
            Log.i("LoyShowdown", "[FeedbackRepository.$action] id=$id")
            val response = if (action == "confirm") {
                feedbackApi.confirmFeedback(id, token)
            } else {
                feedbackApi.reopenFeedback(id, token)
            }
            if (!response.isSuccessful) throw FeedbackException(parseErrorMessage(response))
            val json = response.body() ?: throw FeedbackException("空响应体")
            val feedbackJson = json.get("feedback")?.takeIf { it.isJsonObject }?.asJsonObject
                ?: throw FeedbackException("响应缺少 feedback 字段")
            FeedbackItem.fromJson(feedbackJson)
        }

    /** 从错误响应体提取服务端 message（对齐 SocialRepository.parseErrorMessage）。 */
    private fun parseErrorMessage(response: retrofit2.Response<*>): String {
        val body = response.errorBody()?.string().orEmpty()
        val message = try {
            JsonParser.parseString(body).asJsonObject.get("message")?.asString
        } catch (_: Exception) { null }
        return message ?: "HTTP ${response.code()}"
    }
}
