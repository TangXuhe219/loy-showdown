package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 鉴权 API（对齐 Flutter auth_api_client）。
 *
 * 端点映射：
 * - POST /auth/login          — 登录
 * - POST /auth/register       — 注册
 * - POST /auth/refresh        — 刷新 Token
 * - GET  /auth/me             — 当前账号信息
 * - POST /auth/logout         — 登出
 * - POST /auth/email/send-register-code — 发送注册验证码
 * - POST /auth/email/send-code — 发送邮箱验证码（绑定/换绑共用，需登录态，purpose: bind|change）
 * - POST /auth/email/bind     — 绑定邮箱（首次绑定，需登录态）
 * - POST /auth/email/change   — 换绑邮箱（需当前密码 + 登录态）
 * - POST /auth/password/send-reset-code — 发送密码重置验证码（公开）
 * - POST /auth/password/reset — 重置密码（公开）
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
interface AuthApi {
    @POST("auth/login")
    suspend fun login(@Body body: Map<String, String>): Response<JsonObject>

    @POST("auth/register")
    // Any：register 体含 privacy_consent / user_agreement_consent 布尔字段（ADR-027 /
    // migration035，服务端按 JSON boolean 落同意时间戳）——Map<String, String> 会把
    // Boolean 拒之门外（编译期类型不匹配，V42o 批遗留断裂，2026-09-24 修复）。
    // @JvmSuppressWildcards：否则 Kotlin 编译成 Map<String, ?>，Retrofit 校验拒绝通配符型
    // @Body（IllegalArgumentException，请求发不出）——与 SkillFeedbackApi.submit 同因，
    // 2026-10-18 一并修复（此前 Android 注册在真机上同样不可用）。
    suspend fun register(@Body body: Map<String, @JvmSuppressWildcards Any>): Response<JsonObject>

    @POST("auth/refresh")
    suspend fun refresh(@Body body: Map<String, String>): Response<JsonObject>

    @GET("auth/me")
    suspend fun me(@Header("Authorization") token: String): Response<JsonObject>

    @POST("auth/logout")
    suspend fun logout(@Header("Authorization") token: String): Response<JsonObject>

    @POST("auth/email/send-register-code")
    suspend fun sendRegisterCode(@Body body: Map<String, String>): Response<JsonObject>

    /**
     * POST /auth/email/send-code — 发送邮箱验证码（绑定/换绑共用，需登录态）。
     * body: {"email": "...", "purpose": "bind" | "change"}
     * 成功响应：{"sent": true}
     */
    @POST("auth/email/send-code")
    suspend fun sendEmailCode(
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    @POST("auth/email/bind")
    suspend fun bindEmail(
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /auth/email/change — 换绑邮箱（需当前密码 + 登录态）。
     * body: {"current_password": "...", "new_email": "...", "code": "..."}
     * 成功响应：{"changed": true}
     */
    @POST("auth/email/change")
    suspend fun changeEmail(
        @Body body: Map<String, String>,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /auth/password/send-reset-code — 发送密码重置验证码（公开，防枚举）。
     * body: {"email": "..."}
     * 成功响应：{"sent": true}
     */
    @POST("auth/password/send-reset-code")
    suspend fun sendResetCode(@Body body: Map<String, String>): Response<JsonObject>

    @POST("auth/password/reset")
    suspend fun resetPassword(@Body body: Map<String, String>): Response<JsonObject>
}