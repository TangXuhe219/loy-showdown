package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Header
import retrofit2.http.Path
import retrofit2.http.Query

/**
 * 技能公式分众包校准 API（ADR-115 · 服务端 routes/skill_feedback.rs 四端点）。
 *
 * 契约要点（对齐 Web skillFeedback.ts，同名同义）：
 * - GET  /social/skill-feedback/today —— 登录必需（未登录 401，调用方静默不弹窗）；
 * - POST /social/skill-feedback —— 登录必需；三态反馈（verdict ∈ low/ok/high）upsert
 *   改票，回单技能揭晓聚合；seen_score/seen_version = 版本锚定（客户端上报）；
 * - GET  /social/skill-feedback/{skillId}/summary —— 公开读（揭晓面/深层浮窗）；
 * - GET  /social/skill-feedback/counts?ids= —— 公开读（图鉴中性计数徽章批量拉取，≤100）。
 *
 * token 注入方式与 TraitQuizApi 一致：调用方显式传 `@Header("Authorization") token`。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-012（record 契约）、L1-013（网络 IO 收敛仓库层）
 */
interface SkillFeedbackApi {

    /** GET /social/skill-feedback/today — 当日技能题题面（ADR-462 D3：1 特性 + 2 技能；401 = 未登录）。 */
    @GET("social/skill-feedback/today")
    suspend fun getToday(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /social/skill-feedback — 提交三态反馈（登录必需；upsert 改票回揭晓聚合）。
     *
     * **`@JvmSuppressWildcards` 不可删**：Kotlin 的 `Map<K, out V>` 会把 `Map<String, Any>`
     * 编译成 Java `Map<String, ?>`，Retrofit 方法校验对通配符型 @Body 直接抛
     * `IllegalArgumentException: Parameter type must not include a type variable or wildcard`
     * ——请求根本发不出（2026-10-18 实机取证：每日技能反馈提交恒失败即此因，服务端从未
     * 收到请求）。加注解后签名为 `Map<String, Object>`，Retrofit 正常放行。
     */
    @POST("social/skill-feedback")
    suspend fun submit(
        @Body body: Map<String, @JvmSuppressWildcards Any>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /social/skill-feedback/{skillId}/summary — 单技能聚合（公开读）。 */
    @GET("social/skill-feedback/{skillId}/summary")
    suspend fun getSummary(
        @Path("skillId") skillId: Long,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /** GET /social/skill-feedback/counts — 批量反馈总数（公开读；ids 逗号分隔 ≤100）。 */
    @GET("social/skill-feedback/counts")
    suspend fun getCounts(
        @Query("ids") ids: String,
    ): Response<JsonObject>
}
