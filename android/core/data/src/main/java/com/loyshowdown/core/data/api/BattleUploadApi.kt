package com.loyshowdown.core.data.api

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 对局统计上传 API（对齐 Flutter battle_upload_api_client + 服务端 /analytics 契约）。
 *
 * 端点映射（服务端 battle-server /analytics 路由族）：
 * - POST /analytics/upload — 脱敏对局统计行（requireAuth，单条对象或批量数组 ≤50，battle_uid 幂等）
 * - POST /analytics/turns   — 逐回合过程数据（requireAuth，body {meta:{battle_uid,...}, turns:[...]}，
 *                             (battle_id, turn_no) upsert 幂等，重传覆盖）
 *
 * 说明（2026-08-24）：原 `/battles/upload|/battles/history|/battles/{id}` 端点在服务端不存在，
 * 已废弃；对局历史读取走本地 BattleHistoryRepository。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 API 层）
 */
interface BattleUploadApi {

    /**
     * POST /analytics/upload — 上传脱敏对局统计行。
     *
     * 请求体：单条对象或批量数组（≤50），字段白名单：battle_uid/match_type/result/total_turns/
     * end_reason/season_id/started_at/ended_at/my_team_spec_json/opponent_team_spec_json/
     * recognition_confidence/pack_id/pack_version/is_ai_opponent/assistant_guided/ai_source。
     * 幂等：battle_uid 主键，已存在返回 is_idempotent=true。
     * B1（2026-10-27）：返回改 **JsonElement**——单条=对象、批量=数组（此前声明 JsonObject，
     * 批量响应是数组从未被读过所以没炸；逐条结果解析需要真实类型）。
     */
    @POST("analytics/upload")
    suspend fun uploadAnalytics(
        @Body body: JsonElement,
        @Header("Authorization") token: String,
    ): Response<JsonElement>

    /**
     * POST /analytics/turns — 上传一局的逐回合过程数据（BattleTurns 统一上传）。
     *
     * 请求体：`{meta: {battle_uid, match_type, result, total_turns, ...}, turns: [{...}]}`，
     * battle_uid 必填、turns ≤ 200；服务端按 (battle_id, turn_no) upsert 幂等。
     */
    @POST("analytics/turns")
    suspend fun uploadTurns(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
