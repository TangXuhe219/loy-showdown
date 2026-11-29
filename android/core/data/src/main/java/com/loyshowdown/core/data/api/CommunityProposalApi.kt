package com.loyshowdown.core.data.api

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 社区提案 API（B4-6，对齐 Web api/proposals.ts；与数据修正提案 [ProposalApi] 的
 * `/data-proposals` 域完全分叉，命名加 Community 前缀防撞）。
 *
 * 鉴权分层（对齐 Rust lib.rs）：GET 列表/详情/时间线匿名可读；POST 创建/投票需 JWT
 * （服务端以 AuthUser 为准，body 的 author_id/author_name/user_id/user_name 均忽略不信任）。
 */
interface CommunityProposalApi {

    /** GET /proposals — 提案列表（匿名可，响应为 JSON 数组）。 */
    @GET("proposals")
    suspend fun listProposals(): Response<JsonArray>

    /** GET /proposals/{id} — 提案详情（匿名可）。 */
    @GET("proposals/{id}")
    suspend fun getProposal(@Path("id") id: String): Response<JsonObject>

    /** POST /proposals — 新建提案（需登录；status 服务端硬编码 draft，计数归零）。 */
    @POST("proposals")
    suspend fun createProposal(
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /proposals/{id}/vote — 投票（需登录；{vote: true=赞成/false=反对}；幂等改票，200 空体）。 */
    @POST("proposals/{id}/vote")
    suspend fun vote(
        @Path("id") id: String,
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /proposals/{id}/timeline — 时间线（匿名可，升序）。 */
    @GET("proposals/{id}/timeline")
    suspend fun getTimeline(@Path("id") id: String): Response<JsonArray>
}
