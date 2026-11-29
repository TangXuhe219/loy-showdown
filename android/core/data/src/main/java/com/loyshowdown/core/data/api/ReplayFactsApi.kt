package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import okhttp3.RequestBody
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.Header
import retrofit2.http.POST

/**
 * 对局回放事实上传 API（ADR-333 P2，对齐 Rust `routes::replay_facts`）。
 *
 * 契约（与 Windows 端 `replayFactsUpload.ts` 同名同义）：
 * - `POST battle-replay-facts`（JWT；**body = facts JSON 原文**，服务端只做形状校验 +
 *   容量控制，不解释回合语义——载荷由 Rust `battle_core::replay_facts` 单一实现序列化）；
 * - 幂等键 `(account_id, battle_id)`：重传覆盖同局（采集端帧重解是常态）；
 * - 成功响应：`{stored, battleId, turns, dropped}`。
 *
 * 鉴权：调用方显式传 `Authorization: Bearer <token>`（与 [LogUploadApi] 同口径）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）、L2-017（suspend 非阻塞）
 */
interface ReplayFactsApi {

    /** POST battle-replay-facts — 上传一局 `replay_facts/v1`；返回 `{stored, battleId, turns, dropped}`。 */
    @POST("battle-replay-facts")
    suspend fun uploadFacts(
        @Body body: RequestBody,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
