package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 精灵配置云同步 API 接口（对齐 Flutter pet_build_sync_api）。
 *
 * 端点映射：
 * - GET  /pet-builds       — 拉取云端精灵配置列表
 * - POST /pet-builds/sync  — 全量上传覆盖
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
interface PetBuildApi {
    @GET("pet-builds")
    suspend fun getPetBuilds(@Header("Authorization") token: String): Response<JsonObject>

    @POST("pet-builds/sync")
    suspend fun syncPetBuilds(@Header("Authorization") token: String, @Body body: JsonObject): Response<JsonObject>
}