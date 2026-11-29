package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/** 服务端 API（数据更新/APK 更新/全局配置，对齐 Flutter server_api_client）。 */
interface ServerApi {
    @POST("check-update")
    suspend fun checkUpdate(@Body body: Map<String, String>): Response<JsonObject>

    @GET("data/active")
    suspend fun getActiveDataVersion(): Response<JsonObject>

    @GET("api/config")
    suspend fun getServerConfig(): Response<JsonObject>

    @GET("app/latest")
    suspend fun getLatestAppVersion(): Response<JsonObject>
}