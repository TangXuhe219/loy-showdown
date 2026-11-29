package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.Header
import retrofit2.http.POST

/**
 * 运营埋点上报 API（ADR-048 §四 4.1，波次 2 K-1）。
 *
 * 端点：`POST /update-events/batch` — **统一客户端事件流**（热更新事件 + 行为埋点同表）。
 * 服务端为 public 段 + `OptionalAuthUser`：**有无 token 都收**，有 token 时以其判定
 * `account_id`（客户端声明值仅在无 token 时兜底）。
 *
 * 请求体：`{client_id, context:{platform, app_version, session_id, account_id?}, events:[{event_type, timestamp, page_key?, payload?}]}`
 * 响应 200：`{received, inserted, deduplicated, rejected}`
 *
 * 鉴权：token 由调用方逐次传入（本项目无 auth 拦截器，惯例同 [BattleUploadApi]）；
 * 未登录时传 null 亦可上报。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）、L1-012（契约与服务端 handler 逐字段对齐）
 */
interface EventTrackApi {
    @POST("update-events/batch")
    suspend fun uploadEvents(
        @Body body: JsonObject,
        @Header("Authorization") token: String? = null,
    ): Response<JsonObject>
}
