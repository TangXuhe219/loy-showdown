package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST

/**
 * 映射上报 API（阵容码自动修复闭环）。
 *
 * 端点：POST /api/mapping/report
 * 静默上报，失败不阻断阵容码导入主流程。
 *
 * ADR-057（2026-09-21）新增：
 * - POST /api/mapping/correction：用户手动补选后的映射更正上报（多方验证晋升域）
 * - GET /api/mapping/corrections：global+active 更正清单（启动拉取，冷启动消费）
 *
 * ✅ 符合 L1-013（统一经 API 接口上报，不直接操作服务端数据库）
 */
interface MappingReportApi {

    /**
     * 上报未知/错误映射。
     *
     * @param body 上报数据 JSON（格式见 UnknownMappingReport.toJson()）。
     * @param token 可选的认证 token（匿名上报时为 null）。
     * @return 服务端响应（成功时 body 含处理结果，失败时 HTTP 错误码）。
     */
    @POST("api/mapping/report")
    suspend fun reportMapping(
        @Body body: JsonObject,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /**
     * 上报一条用户手动更正的映射（ADR-057）。
     *
     * @param body 更正数据 JSON：{correction_type: pet|skill, game_id, target_form_uid?,
     *   target_skill_uid?, target_name, source_lineup_hash?}。
     * @param token 可选认证 token（匿名服务端照收但不计晋升票）。
     */
    @POST("api/mapping/correction")
    suspend fun submitCorrection(
        @Body body: JsonObject,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /**
     * 拉取更正清单（响应 {version, corrections:[global+active], mine:[登录时含本人 personal 票]}）。
     *
     * @param token 必须带：服务端 `OptionalAuthUser` 靠它返回 `mine`（分级生效与冲突询问的数据源）；
     *   不带 token 时 `mine` 恒空（2026-10-27 修：此前该端点漏 Header，Android 从未拿到本人票）。
     */
    @GET("api/mapping/corrections")
    suspend fun listCorrections(
        @Header("Authorization") token: String? = null,
    ): Response<JsonObject>

    /**
     * 撤销本人映射上报（ADR-066 D4）。
     *
     * @param body `{correction_ids: [Long], items: [{correction_type, game_id}]}`（并集生效；
     *   自动票按 (type, game_id) 键寻址）。服务端仅停用本人 personal 行，越权静默忽略。
     */
    @POST("api/mapping/correction/revoke")
    suspend fun revokeCorrection(
        @Body body: JsonObject,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    /**
     * 批量验证信号（ADR-066 D6）：命中且备注名一致的映射累加 verify_count / 刷新 last_verified_at。
     *
     * @param body `{items: [{correction_type, game_id, target_form_uid?/target_skill_uid?}]}`（≤64）。
     */
    @POST("api/mapping/corrections/verify")
    suspend fun verifyCorrections(
        @Body body: JsonObject,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>
}
