package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.Header
import retrofit2.http.POST

/**
 * 天梯轻量同步 API（ADR-320 D10）。
 *
 * 只上报坐标：`{gameUin, matchKind, star, rankOrder?, masterScore?, seasonMaxStar?, battleId?, observedAt?}`；
 * 不带队伍 / 技能 / 回合。只收 `ranked_human` / `ranked_ai`；`ranked_ai` 只计 self，AI 不作 subject。
 *
 * 与 [PvpRecordApi] 解耦：排位 vs AI 的 `realPvp=false` 会被完整记录闸挡掉，由本接口单独进天梯；
 * **不进** ADR-091/305 的人工 PvP 统计池。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
interface LadderApi {

    /** POST /ladder/observe — 幂等键 = 账号 + battleId（缺则 observedAt）。 */
    @POST("ladder/observe")
    suspend fun observe(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
