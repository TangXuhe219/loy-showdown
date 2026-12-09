package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 反馈 API（对齐 Flutter feedback_api_client）。
 *
 * 端点映射（服务端 battle-server /feedback 路由族）：
 * - POST /feedback             — 提交用户反馈（requireAuth，body: feedback_type/description/env_info/screenshots[]）
 * - GET  /feedback/mine        — 我的反馈列表（requireAuth，分页 page/page_size）
 * - PUT  /feedback/{id}/confirm — 确认已解决（pending_verification → closed）
 * - PUT  /feedback/{id}/reopen  — 反馈未解决（pending_verification → in_progress）
 * - GET  /feedback/{id}/messages — 会话线程（ADR-461，requireAuth，仅作者）
 * - POST /feedback/{id}/messages — 作者追加回复（ADR-461，body: {content}）
 * - GET  /feedback/files/{id}/{filename} — 截图服务（Coil 直连，无需本接口）
 *
 * Auth 头注入方式与 SocialApi 一致：调用方显式传 `@Header("Authorization") token`。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
interface FeedbackApi {

    /** POST /feedback — 提交反馈（requireAuth，201 Created 视为成功）。 */
    @POST("feedback")
    suspend fun submitFeedback(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * GET /feedback/mine?page=N&page_size=M — 我的反馈列表（requireAuth，按创建时间倒序）。
     * 响应：{"feedbacks": [...], "page": 1, "page_size": 20}
     */
    @GET("feedback/mine")
    suspend fun getMyFeedback(
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** PUT /feedback/{id}/confirm — 确认反馈已解决（pending_verification → closed）。 */
    @PUT("feedback/{id}/confirm")
    suspend fun confirmFeedback(
        @Path("id") id: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** PUT /feedback/{id}/reopen — 反馈问题未解决（pending_verification → in_progress）。 */
    @PUT("feedback/{id}/reopen")
    suspend fun reopenFeedback(
        @Path("id") id: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /feedback/{id}/messages — 会话线程（ADR-461，按 id 升序；仅作者）。 */
    @GET("feedback/{id}/messages")
    suspend fun getMessages(
        @Path("id") id: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /feedback/{id}/messages — 作者追加回复（ADR-461；服务端可能推进状态）。 */
    @POST("feedback/{id}/messages")
    suspend fun reply(
        @Path("id") id: Int,
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
