package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

/**
 * PVP 对局记录 API（ADR-246 D14 上传 + ADR-293 读面）。
 *
 * 上传契约（ADR-091 §1.1，与桌面 `web-app/src/api/pvpRecords.ts` 同形）：
 * `{battleId, resultCode, resultName, rounds, seconds, isSurrender, realPvp,
 *   myPlayerId, rankStars, matchRoster, skillUsage, effectUsage, pets, clientTimestamp}`。
 *
 * 服务端闸（二道防线）：`realPvp=true` + `battleId>0` + pets 非空；归属由
 * `attribution_status` 判定（观战/停车场只存不聚合）。幂等键 `(account_id, battle_id)`。
 *
 * 读面（ADR-293）：`GET /pvp-battle-records/mine` 由服务端从 JWT 取账号，返回**已投影**的
 * 逐槽名单（随机位 `isRandom` + 抽到的真实形态 `confId`/`petName`/`formName`）；
 * 客户端不再比对哨兵字面量（L1-016）。
 *
 * 鉴权：token 由调用方逐次传入（本项目惯例同 [BattleUploadApi]）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
interface PvpRecordApi {

    /** POST /pvp-battle-records — 上报一局 PVP 记录；返回 `{stored, aggregated, duplicateOf}`。 */
    @POST("pvp-battle-records")
    suspend fun upload(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * GET /pvp-battle-records/mine — 本人云端对局记录（DESC 时间序 + keyset 分页）。
     *
     * `beforeTs` + `beforeId` 必须同时给或同时省略（服务端半截游标 → 400）。
     */
    @GET("pvp-battle-records/mine")
    suspend fun listMine(
        @Query("limit") limit: Int,
        @Query("beforeTs") beforeTs: String?,
        @Query("beforeId") beforeId: Long?,
        /** ADR-343：按游戏号（协议 uin）筛选；null = 全部。 */
        @Query("myPlayerId") myPlayerId: Long? = null,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /pvp-battle-records/accounts — ADR-343：本平台账号下的游戏号列表（多账号查看）。 */
    @GET("pvp-battle-records/accounts")
    suspend fun listAccounts(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /pvp-battle-records/mine/{battleId} — 本人单条（详情深链；他人/不存在 → 404）。 */
    @GET("pvp-battle-records/mine/{battleId}")
    suspend fun getMine(
        @Path("battleId") battleId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /player-identity/observe —— ADR-333 P1：上报我方身份观测（`uid → 昵称`）。
     *
     * 契约（与桌面 `web-app/src/api/playerIdentity.ts` 同形，L1-012）：
     * `{uid, nickname, source}`；`source` 只接受 `protocol_0x0102_profile`
     * （协议 `0x0102` 玩家档案）。**视觉/OCR 名称一律被服务端 400**（L1-020 零权级）。
     */
    @POST("player-identity/observe")
    suspend fun observePlayerIdentity(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * GET /battle-replay-facts/{battleId} — ADR-333 真值回放事实（`replay_facts/v1`）。
     *
     * 404 = 该局无回放数据（旧局 / 非协议局）⇒ **正常空态**，调用方不得当错误弹窗。
     */
    @GET("battle-replay-facts/{battleId}")
    suspend fun getReplayFacts(
        @Path("battleId") battleId: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
