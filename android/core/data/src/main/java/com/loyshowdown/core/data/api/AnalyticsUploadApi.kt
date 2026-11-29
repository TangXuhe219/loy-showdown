package com.loyshowdown.core.data.api

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 对局数据上传 API（ADR-027，与 Web analyticsUpload.ts 同一服务端契约）。
 *
 * 端点：
 * - POST /analytics/upload  — 脱敏对局统计行（单条对象或批量数组 ≤50；battle_uid 幂等）
 * - POST /analytics/turns   — 逐回合过程数据（{meta, turns}，≤50 行/请求；(battle_uid, turn_no) 幂等）
 *
 * 服务端（core/battle-server/src/routes/match_report.rs）：
 * - 白名单校验（stats: {assistant_sim, manual_record}；turns: {assistant_sim, manual_record,
 *   pvp_human, pvp_ai, local_sim}；result ∈ {win, loss, draw}）；
 * - 未同意隐私政策 → 403（ADR-027 服务端强制兜底）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）、L2-017（suspend 非阻塞）
 */
interface AnalyticsUploadApi {
    @POST("analytics/upload")
    suspend fun uploadStats(
        @Body body: JsonElement,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * PVE 推算样本（ADR-311 · B49-b）：计算器点「推算」时采集的实测观测。
     *
     * 服务端：POST /samples/damage-observations（登录 + 隐私同意；sample_uid 幂等；
     * 载荷带预测字段会被拒收）。请求体为 samples 数组，单批上限 100 条。
     */
    @POST("samples/damage-observations")
    suspend fun uploadDamageSamples(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    @POST("analytics/turns")
    suspend fun uploadTurns(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
