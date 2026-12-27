package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 用户设置 API（对齐 Web settingsApi · ADR-027）。
 *
 * 端点映射（与 Web 端同一服务端路径）：
 * - GET /settings/privacy-consent  — 查询隐私政策同意状态（需登录）
 * - PUT /settings/privacy-consent  — 同意 / 撤回隐私政策（consented=false 撤回，需登录）
 * - GET /settings/privacy          — 查询排行榜隐私设置（需登录）
 * - PUT /settings/privacy          — 更新排行榜隐私设置（需登录）
 *
 * 服务端契约（core/battle-server/src/routes/settings.rs）：
 * 响应 `{"consented": bool, "consented_at": string|null, "policy_version": string|null}`；
 * 未同意时服务端对 /analytics/upload、/analytics/turns 强制返回 403（上传闸门）。
 * 隐私设置响应 `{"hide_leaderboard": bool}`（服务端 users.hide_leaderboard 权威）。
 *
 * ADR-568（账号级版本）：GET 回 `policy_version`（旧服务端不回该字段 = 键缺席）；
 * PUT 同意时携带 `policy_version`（当前版本常量，见 [com.loyshowdown.core.data.constants.PrivacyPolicy]），
 * 撤回时服务端清空时间与版本。同意但不携带版本（旧客户端）→ 服务端保留原值。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）、L2-017（suspend 非阻塞）
 */
interface SettingsApi {
    @GET("settings/privacy-consent")
    suspend fun getPrivacyConsent(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * PUT /settings/privacy-consent — 同意 / 撤回（ADR-027 + ADR-568）。
     * body：`{"consented": bool, "policy_version": string?}`（同意时携带版本；Any 以兼容字符串值）。
     */
    @PUT("settings/privacy-consent")
    suspend fun updatePrivacyConsent(
        @Body body: Map<String, @JvmSuppressWildcards Any>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /settings/privacy — 查询排行榜隐私设置（需登录），响应 {"hide_leaderboard": bool}。 */
    @GET("settings/privacy")
    suspend fun getPrivacy(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** PUT /settings/privacy — 更新排行榜隐私设置（需登录），body {"hide_leaderboard": bool}，响应返回更新后值。 */
    @PUT("settings/privacy")
    suspend fun updatePrivacy(
        @Body body: Map<String, Boolean>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /settings/data-training — 查询云同步阵容训练贡献开关（ADR-089 opt-out；需登录），响应 {"opt_out": bool}。 */
    @GET("settings/data-training")
    suspend fun getDataTraining(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** PUT /settings/data-training — 更新训练贡献开关（ADR-089），body {"opt_out": bool}（true=拒绝训练导出）。 */
    @PUT("settings/data-training")
    suspend fun updateDataTraining(
        @Body body: Map<String, Boolean>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
