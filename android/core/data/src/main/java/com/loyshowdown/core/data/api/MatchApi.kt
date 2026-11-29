package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.Header
import retrofit2.http.POST

/**
 * 本地 AI 对局上报 API（2026-08-25 第四批清理后仅保留此接口）。
 *
 * 原 MatchApi 的「匹配挑战 / 在线对局上报」端点（match/challenge、match/challenges、
 * match/report、match/reports）已由 OnlineMatchApi 替代（match/queue 队列 +
 * match/challenge/accept 接受 + match/report 零信任上报），无调用方，已删除。
 */
interface MatchApi {

    /**
     * 本地 AI 对局结果上报（POST /match/report-ai-local，对齐 Flutter match_report_api_client.reportAiLocal）。
     *
     * 与 /match/report（在线对局零信任：只传 room_id）的差异：
     * - 本地 AI 对局全程客户端本地引擎结算，服务端无 Room/权威数据，MVP 信任客户端上报 result/turns
     * - 幂等：battle_uid（内容哈希 + 时间戳，'local_' 前缀）作为服务端幂等键
     * - 请求体：{battle_uid, result, total_turns, ai_difficulty, player_team_spec_json,
     *   opponent_team_spec_json, pack_family_id, pack_version}
     */
    @POST("match/report-ai-local")
    suspend fun reportAiLocal(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
