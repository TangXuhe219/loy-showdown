package com.loyshowdown.core.data.api

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

/**
 * 全模式对局记录同步 API（ADR-296；对齐服务端 `/battle-records`）。
 *
 * 与 [PvpRecordApi] 分通道：本接口收本地 AI / 左右互搏 / 选秀 / 在线对战的**摘要**，
 * 不参与统计/聚合/训练；幂等键 `recordUid` = 本机记录 id；删除为本人单条硬删。
 *
 * 鉴权：token 由调用方逐次传入（本项目惯例同 [BattleUploadApi]）。
 */
interface ClientBattleRecordApi {

    /** POST /battle-records — 单条或批量（≤50）；返回 `{stored, duplicates, skipped}`。 */
    @POST("battle-records")
    suspend fun upload(
        @Body body: JsonElement,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /battle-records/mine — 本人全模式记录（DESC keyset）。 */
    @GET("battle-records/mine")
    suspend fun listMine(
        @Query("limit") limit: Int,
        @Query("beforeTs") beforeTs: String?,
        @Query("beforeId") beforeId: Long?,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /battle-records/mine/{recordUid} — 本人单条（他人/不存在 → 404）。 */
    @GET("battle-records/mine/{recordUid}")
    suspend fun getMine(
        @Path("recordUid") recordUid: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** DELETE /battle-records/mine/{recordUid} — 删除本人单条（幂等）。 */
    @DELETE("battle-records/mine/{recordUid}")
    suspend fun deleteMine(
        @Path("recordUid") recordUid: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
