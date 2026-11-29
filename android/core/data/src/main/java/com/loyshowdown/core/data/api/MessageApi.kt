package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 消息 API（对齐 Flutter message_api_client，2026-08-23 对齐服务端全部端点）。
 *
 * 注意：`Map<String, Any?>` 型 `@Body` 的值类型带 `@JvmSuppressWildcards`——Kotlin 的
 * `Map<K, out V>` 编译成 Java `Map<String, ?>` 会被 Retrofit 方法校验拒绝（通配符型
 * 参数直接抛 IllegalArgumentException，请求发不出）。新增同类 @Body 时必须同样加注解。
 *
 * 端点族（全部需登录，Auth 头由调用方显式传 `@Header("Authorization") token`）：
 * - 私信（挂载 /social/messages，private_message_routes.dart）
 * - 互动通知（挂载 /social/notifications，notification_routes.dart）
 * - 官方消息（挂载 /api/messages，message_routes.dart）
 * - 消息提醒偏好 / 防骚扰设置（挂载 /social/message-settings、/social/interaction-settings）
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 Repository 层）、L2-017（suspend 非阻塞）
 */
interface MessageApi {

    // ═══════════════════════════════════════════════════════════════════
    // 私信（/social/messages，对齐 Flutter MessageApiClient 私信系列）
    // ═══════════════════════════════════════════════════════════════════

    /** GET /social/messages?page=&page_size= — 会话列表（置顶优先 + 最后消息时间倒序）。 */
    @GET("social/messages")
    suspend fun getConversations(
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/messages/unread-count — 未读私信总数（响应 {"unread": N}）。 */
    @GET("social/messages/unread-count")
    suspend fun getConversationUnreadCount(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/messages — 创建/获取会话（body: {"peerAccountId": "..."}，响应 {"conversation": {...}}）。 */
    @POST("social/messages")
    suspend fun startConversation(
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/messages/{conversationId}/messages?page=&page_size= — 会话消息列表（按 created_at DESC 返回，客户端反转为正序）。 */
    @GET("social/messages/{conversationId}/messages")
    suspend fun getConversationMessages(
        @Path("conversationId") conversationId: String,
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/messages/{conversationId}/messages — 发送消息（body: {"content": "..."}，响应 {"message": {...}}）。 */
    @POST("social/messages/{conversationId}/messages")
    suspend fun sendMessage(
        @Path("conversationId") conversationId: String,
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/messages/{conversationId}/read — 标记会话已读（清零当前用户未读计数）。 */
    @POST("social/messages/{conversationId}/read")
    suspend fun markConversationRead(
        @Path("conversationId") conversationId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** DELETE /social/messages/{conversationId} — 软删除会话（204 无响应体）。 */
    @DELETE("social/messages/{conversationId}")
    suspend fun deleteConversation(
        @Path("conversationId") conversationId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/messages/{conversationId}/pin — 切换置顶（body: {"pinned": true/false}）。 */
    @POST("social/messages/{conversationId}/pin")
    suspend fun pinConversation(
        @Path("conversationId") conversationId: String,
        @Body body: Map<String, Boolean>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/messages/messages/{messageId}/recall — 撤回消息（仅自己 2 分钟内）。 */
    @POST("social/messages/messages/{messageId}/recall")
    suspend fun recallMessage(
        @Path("messageId") messageId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    // ═══════════════════════════════════════════════════════════════════
    // 互动通知（/social/notifications，对齐 Flutter MessageApiClient 通知系列）
    // ═══════════════════════════════════════════════════════════════════

    /**
     * GET /social/notifications?type=&page=&page_size= — 通知列表（需登录）。
     *
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<Notification>>`（非 `{"notifications":[...]}` 包装对象）。
     */
    @GET("social/notifications")
    suspend fun listNotifications(
        @Query("type") type: String?,
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<com.google.gson.JsonArray>

    /** GET /social/notifications/unread-count — 未读计数按类型分组（{"total":N,"reply":N,"mention":N,"like":N,"follow":N}）。 */
    @GET("social/notifications/unread-count")
    suspend fun getNotificationUnreadCount(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/notifications/replies?filter=all|mention — 回复+@提及列表（响应键 "items"）。 */
    @GET("social/notifications/replies")
    suspend fun listReplies(
        @Query("filter") filter: String,
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/notifications/likes?page=&page_size= — 收到喜欢列表（12 小时分组，响应键 "groups"）。 */
    @GET("social/notifications/likes")
    suspend fun listLikes(
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/notifications/followers?page=&page_size= — 新增粉丝列表（响应键 "items"，含 is_mutual）。 */
    @GET("social/notifications/followers")
    suspend fun listFollowers(
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/notifications/{id}/read — 标记单条通知已读。 */
    @POST("social/notifications/{id}/read")
    suspend fun markNotificationRead(
        @Path("id") id: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/notifications/read-all — 标记全部通知已读。 */
    @POST("social/notifications/read-all")
    suspend fun markAllNotificationsRead(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/notifications/read-by-type — 按类型标记已读。
     *
     * 契约（2026-09-30 修复）：服务端 handler 提取 `Json<MarkReadByTypeRequest>`，
     * **必须发 JSON body** `{"type": "reply|mention|like|follow"}`；此前误用 `@Query("type")`
     * 裸 POST 无 body，被 axum 判 415/422 且 VM 静默吞掉，致互动通知已读从未写回服务端
     * （每次冷启动旧通知未读复现）。Web 客户端同为 body 形态，跨端同契约（L1-012）。
     */
    @POST("social/notifications/read-by-type")
    suspend fun markNotificationsReadByType(
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    // ═══════════════════════════════════════════════════════════════════
    // 官方消息（/messages/official，对齐 Rust battle-server 官方消息路由）
    // ═══════════════════════════════════════════════════════════════════

    /** GET /messages/official — 官方消息列表（响应为 JSON 数组）。 */
    @GET("messages/official")
    suspend fun getOfficialMessages(
        @Header("Authorization") token: String,
    ): Response<com.google.gson.JsonArray>

    /** GET /messages/official/unread-count — 官方消息未读计数（响应 {"count": N}）。 */
    @GET("messages/official/unread-count")
    suspend fun getOfficialUnreadCount(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /messages/official/read-all — 批量标记官方消息已读。 */
    @POST("messages/official/read-all")
    suspend fun markAllOfficialRead(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /messages/official/{id}/read — 标记单条官方消息已读。 */
    @POST("messages/official/{id}/read")
    suspend fun markOfficialRead(
        @Path("id") id: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /messages/official/{id}/claim — 领取消息币附件（B4-1 对齐 Web claimOfficialMessageCoin）。
     * 2xx → {"amount": N, "balance": M}；409 = 已领取（幂等）；400 = 无附件；404 = 非本人。
     */
    @POST("messages/official/{id}/claim")
    suspend fun claimOfficialCoin(
        @Path("id") id: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    // ═══════════════════════════════════════════════════════════════════
    // 通讯录（/social/profiles，对齐 Flutter MessageApiClient 社交关系系列）
    // ═══════════════════════════════════════════════════════════════════

    /** GET /social/profiles/{accountId}/following?page=&page_size= — 关注列表（通讯录数据源，响应键 "users"）。 */
    @GET("social/profiles/{accountId}/following")
    suspend fun getFollowing(
        @Path("accountId") accountId: String,
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/profiles/{accountId}/followers?page=&page_size= — 粉丝列表（响应键 "users"）。 */
    @GET("social/profiles/{accountId}/followers")
    suspend fun getFollowers(
        @Path("accountId") accountId: String,
        @Query("page") page: Int,
        @Query("page_size") pageSize: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    // ═══════════════════════════════════════════════════════════════════
    // 消息提醒偏好 / 防骚扰设置（/social/message-settings、/social/interaction-settings）
    // ═══════════════════════════════════════════════════════════════════

    /** GET /social/message-settings — 消息提醒偏好（不存在时服务端懒创建默认值）。 */
    @GET("social/message-settings")
    suspend fun getMessageSettings(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** PUT /social/message-settings — 更新消息提醒偏好（全量回传）。 */
    @PUT("social/message-settings")
    suspend fun putMessageSettings(
        @Body body: Map<String, @JvmSuppressWildcards Any?>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/interaction-settings — 防骚扰/互动人群设置。 */
    @GET("social/interaction-settings")
    suspend fun getInteractionSettings(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** PUT /social/interaction-settings — 更新防骚扰/互动人群设置。 */
    @PUT("social/interaction-settings")
    suspend fun putInteractionSettings(
        @Body body: Map<String, @JvmSuppressWildcards Any?>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
