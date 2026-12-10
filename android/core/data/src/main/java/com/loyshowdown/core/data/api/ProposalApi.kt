package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/**
 * 提案 API（对齐 Flutter proposal_api_client，数据修正提案语义）。
 *
 * 服务端实际端点（2026-08-25 · 服务端对齐检查表第三批补）：
 * 与 Rust 既有社区提案（/proposals，Web 端用）语义分叉，按用户决策「拆分路径」，
 * 数据修正提案挂载 `/data-proposals`（requireAuth 全部）：
 * - POST   /data-proposals    → 提交新提案（响应 {"proposal_id": N, "status": "pending"}）
 * - GET    /data-proposals/mine → 我的提案列表（响应 {"proposals": [...]}）
 * - GET    /data-proposals/{id} → 提案详情（响应 {"proposal": {...}}）
 * - DELETE /data-proposals/{id} → 撤回提案（pending→withdrawn，响应 {"withdrawn": true}）
 *
 * 请求体契约（ProposalSubmitRequest，对齐 Flutter data_proposal.dart）：
 * ```json
 * {
 *   "pack_family_id": "com.loyshowdown.official",
 *   "pack_version": "1.0.0",
 *   "target_type": "pet_form" | "skill" | "pet_form_skill",
 *   "target_id": "123",
 *   "field_changes": [{"field": "power", "oldValue": "80", "newValue": "90"}],
 *   "reason": "...",
 *   "source_reference": "https://wiki.biligame.com/..."
 * }
 * ```
 * 注：field_changes 项字段名为 camelCase `oldValue`/`newValue`
 * （服务端 proposal_service._validateFieldChanges 校验 item['newValue']）。
 * Auth 头注入方式与其他 API 一致：调用方显式传 `@Header("Authorization") token`。
 */
interface ProposalApi {

    /** POST /data-proposals — 提交新提案（需登录）。 */
    @POST("data-proposals")
    suspend fun submitProposal(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /data-proposals/mine — 我的提案列表（按 created_at 倒序，需登录）。 */
    @GET("data-proposals/mine")
    suspend fun getMyProposals(
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** GET /data-proposals/{id} — 提案详情（本人或管理员，需登录）。 */
    @GET("data-proposals/{id}")
    suspend fun getProposal(
        @Path("id") id: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /** DELETE /data-proposals/{id} — 撤回提案（仅 pending 可撤回，需登录）。 */
    @DELETE("data-proposals/{id}")
    suspend fun withdrawProposal(
        @Path("id") id: Int,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    /**
     * POST /data-proposals/formula — 公式提案（ADR-462 D6 · S1b）。
     *
     * 与数据修正提案**共用** `data_proposals` 收件箱按 `target_type` 分
     * （`skill_formula` / `aggregation_formula`）；列表/详情/撤回复用上方既有端点。
     * 请求体：`{proposal_type, anchor, target, current_value, proposed_value, reason, evidence}`
     * ——`anchor` = 组合版本锚 `{score_version}:{correction_version}`（服务端校验 `^\d+:\d+$`）。
     * 提案不改分：入库即 pending，采纳才升版本重算。
     */
    @POST("data-proposals/formula")
    suspend fun submitFormulaProposal(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}
