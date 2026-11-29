package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.PUT
import retrofit2.http.Query

/**
 * 精灵盒子云端中转（ADR-295）。
 *
 * 契约见 `core/battle-server/src/routes/pet_box.rs`：
 * - `PUT /pet-box/snapshot` 整份追加（同 `content_hash` 幂等）；
 * - `GET /pet-box/snapshot` 只返回最新 `complete`，`has_newer_draft` 提示更新的草稿；
 * - `GET /pet-box/accounts` 账号下每个游戏角色的最新状态。
 *
 * 请求/响应都用 `JsonObject`：快照文档本身是版本化 JSON（`PetBoxSnapshot v1`），
 * 在 Kotlin 侧再定义一套 DTO 只会产生第二份契约（L1-016）。
 */
interface PetBoxApi {
    @GET("pet-box/accounts")
    suspend fun listAccounts(
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    @GET("pet-box/snapshot")
    suspend fun getSnapshot(
        @Query("game_uid") gameUid: String,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    @PUT("pet-box/snapshot")
    suspend fun upload(
        @Body body: JsonObject,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>
}
