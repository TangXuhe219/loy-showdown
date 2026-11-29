package com.loyshowdown.core.data.api

import okhttp3.ResponseBody
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.HTTP
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

/**
 * 联机对战 REST API（对齐 Rust battle-server 冻结契约，
 * 依据《Android_联机客户端链路对齐检查表_20260824.md》§1.1）。
 *
 * 覆盖三块：
 * - 匹配队列：入队 / 长轮询等待 / 离开（66 单打在线匹配 + 本地 AI 回退）；
 * - 自建房间：创建 / 按码加入 / 房主开始 / 离开销毁 / 状态轮询；
 * - 神秘人挑战：接受（广播经 WS 接收，本接口仅「接受」）。
 *
 * 认证：全部需要 `Authorization: Bearer <access_token>`。
 *
 * 注意：响应体统一返回原始 JSON 字符串（Retrofit 内置 String converter），
 * 由 ViewModel 层用 org.json.JSONObject 解析（与对局 WS 解析同一套模型）。
 */
interface OnlineMatchApi {

    // ── 匹配队列 ──

    /** 加入匹配队列（body = {player_name, team:TeamSpec, pack_family_id?, allow_ai?, ai_only?}）。 */
    @POST("match/queue")
    suspend fun joinQueue(
        @Body body: String,
        @Header("Authorization") token: String,
    ): Response<String>

    /**
     * 长轮询等待匹配结果（单次最长 30s）。
     * 响应：{status:"matched", room_id, player_id, opponent_id} /
     * {status:"ai_fallback"} / {status:"queued"} / {status:"unmatched"}
     */
    @POST("match/queue/wait")
    suspend fun waitQueue(
        @Header("Authorization") token: String,
    ): Response<String>

    /** 离开匹配队列（撤销挑战广播 + 队列移除）。 */
    @POST("match/queue/leave")
    suspend fun leaveQueue(
        @Header("Authorization") token: String,
    ): Response<String>

    // ── 自建房间 ──

    /** 创建自建房间（body = {player_name, team:TeamSpec, client_player_id?, avatar_url?}）。 */
    @POST("rooms/custom")
    suspend fun createCustomRoom(
        @Body body: String,
        @Header("Authorization") token: String,
    ): Response<String>

    /** 按 6 位房间码加入（body = {room_code, player_name, team:TeamSpec, client_player_id?, avatar_url?}）。 */
    @POST("rooms/join-by-code")
    suspend fun joinRoomByCode(
        @Body body: String,
        @Header("Authorization") token: String,
    ): Response<String>

    /** 房主开始对战（body = {player_id}）。 */
    @POST("rooms/{roomId}/start")
    suspend fun startRoom(
        @Path("roomId") roomId: String,
        @Body body: String,
        @Header("Authorization") token: String,
    ): Response<String>

    /**
     * 离开/销毁房间（房主离开销毁整房）。
     *
     * 服务端 `leave_room` 用 axum `Json` extractor 解析 body，**必须携带 JSON body（{}）**
     * （Web `api/rooms.ts` 同契约）。Retrofit 的 `@DELETE` 不允许 @Body（非 body HTTP
     * 方法，方法解析期抛 IllegalArgumentException，请求发不出）⇒ 用 `@HTTP(hasBody = true)`。
     */
    @HTTP(method = "DELETE", path = "rooms/{roomId}/leave", hasBody = true)
    suspend fun leaveRoom(
        @Path("roomId") roomId: String,
        @Body body: String,
        @Header("Authorization") token: String,
    ): Response<String>

    /** 房间状态轮询（刷新在线活跃时间；200 含 {status:"not_found"} 表示房间不存在）。 */
    @GET("rooms/{roomId}/status")
    suspend fun roomStatus(
        @Path("roomId") roomId: String,
        @Query("player_id") playerId: String,
        @Header("Authorization") token: String,
    ): Response<String>

    // ── 神秘人挑战 ──

    /**
     * 接受神秘人挑战（body = {challenge_id, player_name?, pack_family_id?, pack_version?, team:TeamSpec}）。
     * 成功 {status:"matched", room_id, player_id:"p1", opponent_name, is_ai_opponent:false}；
     * 失败 {status:"error", error:code, message}，code ∈ challenge_not_found / challenge_taken /
     * self_challenge / pack_mismatch / challenge_expired。
     */
    @POST("match/challenge/accept")
    suspend fun acceptChallenge(
        @Body body: String,
        @Header("Authorization") token: String,
    ): Response<String>

    // ── 在线对局上报 ──

    /**
     * 在线对局零信任上报（body 仅 {room_id}；winner/turns/team 由服务端权威判定）。
     * 幂等：同 room_id 重复上报返回已有 match_id + is_idempotent=true。
     */
    @POST("match/report")
    suspend fun reportMatch(
        @Body body: String,
        @Header("Authorization") token: String,
    ): Response<String>
}
