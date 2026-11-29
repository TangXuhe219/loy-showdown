package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 队伍云同步 API 接口（对齐 Flutter team_sync_api_client）。
 *
 * 端点映射：
 * - GET  /teams             — 拉取云端队伍列表
 * - POST /teams/sync        — 全量上传覆盖
 * - POST /teams/incremental — 增量上传（upserts + deletes）
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
interface TeamApi {
    @GET("teams")
    suspend fun getTeams(@Header("Authorization") token: String): Response<JsonObject>

    @POST("teams/sync")
    suspend fun syncTeams(@Header("Authorization") token: String, @Body body: JsonObject): Response<JsonObject>

    @POST("teams/incremental")
    suspend fun incrementalSync(@Header("Authorization") token: String, @Body body: JsonObject): Response<JsonObject>
}