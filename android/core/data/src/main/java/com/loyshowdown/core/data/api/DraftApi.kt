package com.loyshowdown.core.data.api

import com.google.gson.annotations.SerializedName
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Query

/**
 * ADR-113 选秀反制人机模式 API 层（P4 Android 批，2026-10-14）。
 *
 * 两个端点（服务端契约已定案，本接口照契约对接，字段 snake/camel 与服务端一致）：
 * - `POST /feature/draft/generate`：提交 ban（恰好 2 个 family_id）→ 服务端小轴池
 *   采样出 AI 三只（**只下发身份**：confId/formUid/petName/familyId，完整配装由客户端
 *   按 wiki 常见配装物化，与 Web draftMaterialize 同口径）+ draftToken（一次性）+
 *   coreId（小轴标识，素材链贯穿）+ modeRules（含 lives，规则数值唯一真相源在服务端
 *   下发侧，客户端透传不硬编码——L1-018）。需登录（Bearer）；feature_flags 'draft_battle'
 *   未开 403；池耗尽 409 body `{"error":"pool_exhausted"}`。
 * - `POST /match/report-draft`：对局结果上报（battle_uid 必须 `draft_` 前缀）；
 *   draftToken 一次性，重放 400（调用方不重试）。响应携带 coin_reward（胜 8/负 2，日限 20，
 *   服务端事务内发放）。
 *
 * 鉴权与既有 Retrofit 接口同构（@Header Authorization + "Bearer $token"，
 * token 取 AuthRepository.getAccessTokenValue()；401 刷新重试语义沿用 AuthRepository
 * 通道的说法不适用于 Retrofit 直连——本接口与 OnlineMatchApi 同口径：调用方前置判登录）。
 *
 * ✅ 符合 L1-002（API 收口在 core/data api 层）、L1-013（网络 IO 经数据层）、L2-011
 */
interface DraftApi {

    /**
     * 生成对面选秀阵容（盲选/ban 提交后调用）。
     *
     * 实际实现效果：入参 bans = 恰好 2 个 family_id（链级，与家族唯一同口径）；
     * 出参 team 固定 3 只（调用方校验 size==3，不符按生成失败处理）。
     */
    @POST("feature/draft/generate")
    suspend fun generateDraftTeam(
        @Body body: DraftGenerateRequest,
        @Header("Authorization") token: String,
    ): Response<DraftGenerateResponse>

    /**
     * 选秀对局结果上报（对局结束一次性调用；draftToken 一次性，400 不重试）。
     *
     * 响应 `DraftReportResponse`：match_id/match_uuid（服务端落库标识）、
     * is_idempotent（重复 battle_uid 命中幂等）、coin_reward（awarded>0 时客户端弹奖励提示）。
     */
    @POST("match/report-draft")
    suspend fun reportDraftMatch(
        @Body body: DraftReportRequest,
        @Header("Authorization") token: String,
    ): Response<DraftReportResponse>

    /** 3v3 选秀征召状态轮询（同步揭示 + 配装双盲；2026-10-15 蛇形征召阶段机）。 */
    @GET("match/draft/state")
    suspend fun getDraftLiveState(
        @Query("room_id") roomId: String,
        @Header("Authorization") token: String,
    ): Response<DraftLiveStateDto>

    /** 3v3 选秀征召提交（pick | ban | config，每阶段每方一次）。 */
    @POST("match/draft/action")
    suspend fun postDraftLiveAction(
        @Body body: DraftLiveActionRequest,
        @Header("Authorization") token: String,
    ): Response<DraftLiveActionResponse>
}

/** generate 请求体：`{"bans": ["family_x","family_y"]}`（恰好 2 个 family_id）。 */
data class DraftGenerateRequest(
    val bans: List<String>,
)

/** 服务端下发的单只 AI 选秀身份（完整配装不下发，客户端按 wiki 常见配装物化）。 */
data class DraftPoolPickDto(
    val confId: Long,
    val formUid: String,
    val petName: String,
    val familyId: String,
)

/** 模式规则（服务端唯一真相源，客户端透传；v1 仅 lives）。 */
data class DraftModeRulesDto(
    val lives: Int,
)

/** generate 响应（camelCase，与服务端定案契约一致）。 */
data class DraftGenerateResponse(
    val team: List<DraftPoolPickDto>,
    val poolVersion: String,
    val coreId: String,
    val draftToken: String,
    val modeRules: DraftModeRulesDto,
)

/**
 * report-draft 请求体（snake_case，与服务端定案契约一致）。
 * spec JSON 为可选字段（构建失败 null = 不上报伪造快照，L1-019）。
 */
data class DraftReportRequest(
    @SerializedName("battle_uid") val battleUid: String,
    @SerializedName("draft_token") val draftToken: String,
    @SerializedName("core_id") val coreId: String,
    /** win | loss | draw。 */
    val result: String,
    @SerializedName("total_turns") val totalTurns: Int,
    @SerializedName("player_team_spec_json") val playerTeamSpecJson: String? = null,
    @SerializedName("opponent_team_spec_json") val opponentTeamSpecJson: String? = null,
)

/** report-draft 响应内 coin_reward（awarded > 0 时客户端弹「洛奕币 +N」）。 */
data class DraftCoinRewardDto(
    val awarded: Int,
    val balance: Int,
)

/** report-draft 响应（snake_case）。 */
data class DraftReportResponse(
    @SerializedName("match_id") val matchId: Long,
    @SerializedName("match_uuid") val matchUuid: String,
    @SerializedName("is_idempotent") val isIdempotent: Boolean,
    @SerializedName("coin_reward") val coinReward: DraftCoinRewardDto?,
)

// ───────────────────────── 3v3 选秀征召阶段机（真人局；2026-10-15 二次拍板流程） ─────────────────────────

/** 征召已选身份（揭示卡消费；与服务端 DraftPick 同三字段，camelCase 契约）。 */
data class DraftLivePickDto(
    val formUid: String,
    val name: String,
    val familyId: String,
)

/** GET /match/draft/state 响应（同步揭示：进行中本轮对方内容不回传；配装双盲）。 */
data class DraftLiveStateDto(
    /** pick1 | pick2 | ban | pick3 | config | done。 */
    val phase: String,
    val seq: Long,
    @SerializedName("deadline_ms") val deadlineMs: Long,
    @SerializedName("now_ms") val nowMs: Long,
    @SerializedName("you_submitted") val youSubmitted: Boolean,
    @SerializedName("opponent_submitted") val opponentSubmitted: Boolean,
    @SerializedName("your_picks") val yourPicks: List<DraftLivePickDto> = emptyList(),
    @SerializedName("opponent_picks") val opponentPicks: List<DraftLivePickDto> = emptyList(),
    @SerializedName("your_ban") val yourBan: String? = null,
    @SerializedName("opponent_ban") val opponentBan: String? = null,
    @SerializedName("your_config_submitted") val yourConfigSubmitted: Boolean = false,
    val done: Boolean = false,
)

/**
 * POST /match/draft/action 请求体（每阶段每方一次）。
 * kind=pick：formUid/name/familyId；kind=ban：familyId；kind=config：team（TeamSpec JSON）。
 */
data class DraftLiveActionRequest(
    @SerializedName("room_id") val roomId: String,
    val kind: String,
    val formUid: String? = null,
    val name: String? = null,
    val familyId: String? = null,
    /** TeamSpec JSON（OnlineTeamSpecBuilder.build 产物；Gson 直透传对象）。 */
    val team: com.google.gson.JsonElement? = null,
)

/** POST /match/draft/action 响应。 */
data class DraftLiveActionResponse(
    val status: String,
    val phase: String,
    val seq: Long,
    @SerializedName("deadline_ms") val deadlineMs: Long,
    @SerializedName("you_submitted") val youSubmitted: Boolean,
)
