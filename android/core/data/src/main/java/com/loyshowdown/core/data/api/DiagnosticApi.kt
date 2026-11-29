package com.loyshowdown.core.data.api

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.Header
import retrofit2.http.POST

/**
 * 自动诊断批量上报 API（ADR-199 §4）。
 *
 * 端点：`POST /diagnostics/reports`（JWT + Beta 闸；批量 ≤50）。
 * 与 `/client-errors/batch`（匿名、无状态/版本列）区分：本端点账号只认 JWT，
 * 服务端按 fingerprint 窗口聚合，管理端「诊断汇总」页据此处理。
 */
interface DiagnosticApi {
    @POST("diagnostics/reports")
    suspend fun submitBatch(
        @Body items: JsonArray,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>
}
