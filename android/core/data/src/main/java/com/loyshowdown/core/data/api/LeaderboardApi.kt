package com.loyshowdown.core.data.api

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/** 排行榜 API（对齐 Rust battle-server /leaderboard 契约，2026-08-31 修正）。 */
interface LeaderboardApi {

    /**
     * GET /leaderboard — 排行榜（page/page_size 分页）。
     *
     * 实际实现效果（2026-08-31 契约修正）：服务端返回**裸 JSON 数组**
     * `Json<Vec<LeaderboardEntry>>`（对齐 Web 端 `data as LeaderboardEntry[]`），
     * 并非 `{"entries":[...]}` 包装对象；分页参数为 `page/page_size`（非 season_id/offset/limit），
     * 元素字段：rank/user_id/username/rating/wins/losses/win_rate/streak。
     */
    @GET("leaderboard")
    suspend fun getLeaderboard(
        @Query("page") page: Int = 1,
        @Query("page_size") pageSize: Int = 50,
    ): Response<JsonArray>

    /** GET /leaderboard/me — 当前玩家排名（未上榜返回 404 not_ranked，非错误）。 */
    @GET("leaderboard/me")
    suspend fun getMyRank(
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
