package com.loyshowdown.core.data.api

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 客户端错误批量上报 API（ADR-002 迁移到 Rust，对齐 Flutter error_report_service + 服务端契约）。
 *
 * 端点：`POST /client-errors/batch` — **匿名**（无需 token，账号追溯走 context_json.account_id）。
 * 请求体：JSON 数组 `[{fingerprint, level, event, message, stack_trace?, context_json}]`；
 * 响应 202：`{"accepted": N, "aggregated": N}`（fingerprint 5 分钟窗口聚合）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
interface ErrorReportApi {
    @POST("client-errors/batch")
    suspend fun submitBatch(
        @Body body: JsonArray,
    ): Response<JsonObject>
}
