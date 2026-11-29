package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path

/**
 * 特性评级共创「每日一问」API（ADR-075 · 服务端 routes/trait_quiz.rs 五端点）。
 *
 * 契约要点（对齐 Web traitQuiz.ts，同名同义）：
 * - GET  /social/trait-quiz/today —— 登录必需（未登录 401，调用方静默不弹窗）；
 * - POST /social/trait-quiz/answer —— 登录必需；当日首答 +N 洛奕币，改票/复评不发；
 * - GET  /social/trait-ratings —— 公开可读（登录态由服务端按 Authorization 自动回填 my_tier）；
 * - PUT  /social/trait-ratings/{traitName} —— 登录必需；改票永不发币，以最后一次为准。
 *   单特性详情 GET /{traitName} 为图鉴评级雷达特性维消费面（ADR-111，2026-10-13 起有消费方）。
 *
 * token 注入方式与 SocialApi 一致：调用方显式传 `@Header("Authorization") token`。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-012（record 契约）、L1-013（网络 IO 收敛仓库层）
 */
interface TraitQuizApi {

    /** GET /social/trait-quiz/today — 当日题目（登录必需；401 = 未登录）。 */
    @GET("social/trait-quiz/today")
    suspend fun getToday(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** POST /social/trait-quiz/answer — 提交当日作答（body {"tier":1..5}，登录必需）。 */
    @POST("social/trait-quiz/answer")
    suspend fun answer(
        @Body body: Map<String, Int>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/trait-ratings — 全量特性评级分布（公开可读；登录态附 my_tier）。 */
    @GET("social/trait-ratings")
    suspend fun listRatings(
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /**
     * GET /social/trait-ratings/{traitName} — 单特性聚合分（公开可读；图鉴评级雷达
     * 特性维消费面，ADR-111）。聚合 v2 字段 consensus_score/confidence 不受盲评门控。
     */
    @GET("social/trait-ratings/{traitName}")
    suspend fun getRating(
        @Path("traitName") traitName: String,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /** PUT /social/trait-ratings/{traitName} — 改票（body {"tier":1..5}，登录必需，永不发币）。 */
    @PUT("social/trait-ratings/{traitName}")
    suspend fun putRating(
        @Path("traitName") traitName: String,
        @Body body: Map<String, Int>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/trait-ratings/flash-settle — 首评奖励批量结算（幂等，ADR-075 AD-14）。
     * put_rating 首评只落 pending 标记，由本端点批量转正（每首评 +N 币）；改票/复评不发。
     */
    @POST("social/trait-ratings/flash-settle")
    suspend fun flashSettle(
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
