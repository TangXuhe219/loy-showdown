package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import okhttp3.MultipartBody
import okhttp3.RequestBody
import retrofit2.Response
import retrofit2.http.Header
import retrofit2.http.Multipart
import retrofit2.http.POST
import retrofit2.http.Part

/**
 * 一键日志包上传（ADR-365，对齐 Rust `routes::log_uploads`）。
 *
 * 契约（与 Windows 端同名同义）：
 * - `POST log-uploads`（JWT + Beta 闸；multipart）
 * - `archive` = zip 本体（单包 ≤32MB）
 * - `meta` = JSON（schema=log_upload/v1、upload_id、note、platform、构建身份、includes）
 * - 成功响应：`{accepted, duplicate, uploadId, sha256, size, receivedAt}`
 *
 * 鉴权：调用方显式传 `Authorization: Bearer <token>`（与 [SamplesApi] 同口径——
 * 本项目的 OkHttp 只在 client 层补 `Bearer ` 前缀，不自动注入令牌）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）、L2-017（suspend 非阻塞）
 */
interface LogUploadApi {

    @Multipart
    @POST("log-uploads")
    suspend fun uploadLogBundle(
        @Part archive: MultipartBody.Part,
        @Part("meta") metaJson: RequestBody,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
