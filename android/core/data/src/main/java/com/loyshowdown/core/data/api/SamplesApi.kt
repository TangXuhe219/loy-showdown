package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import okhttp3.MultipartBody
import okhttp3.RequestBody
import retrofit2.Response
import retrofit2.http.*

/**
 * 样本管线 API（ADR-028）。
 *
 * 端点映射（与 Rust battle-server 同一契约）：
 * - GET api/config            — 应用配置下发（样本管线字段；公开，无需登录）
 * - POST floating/samples     — 统一样本上传（推送标识：识别结果 + 截图 → 服务器，需登录）
 *
 * A8 样本贡献（战斗画面 → Cloudflare Worker / R2）不走本接口：
 * 目标为主服务器之外的 Worker 域名，由 [SampleContributor] 用 OkHttp 直发
 * （multipart zip + meta + X-Signature HMAC），对齐旧 Dart `uploadSampleBatch` 契约。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）、L2-017（suspend 非阻塞）
 */
interface SamplesApi {

    /** GET api/config — 下发样本管线配置（公开）。 */
    @GET("api/config")
    suspend fun getAppConfig(): Response<JsonObject>

    /** POST floating/samples — 统一样本批量上传（批量 ZIP，Bearer）。 */
    @Multipart
    @POST("floating/samples")
    suspend fun uploadFloatingSamples(
        @Part zip: MultipartBody.Part,
        @Part("meta") metaJson: RequestBody,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
