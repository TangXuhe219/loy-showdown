package com.loyshowdown.core.data.api

import com.google.gson.JsonArray
import retrofit2.Response
import retrofit2.http.*

/**
 * 版本调整 API（对齐 Rust battle-server version_adjustments 路由，2026-08-31 契约修正）。
 *
 * 服务端公开端点：
 * - GET /api/version-adjustments → 返回**裸数组** `Vec<PetAdjustmentSummary>`（实测 ARRAY）
 *   - 每项字段（models/version_adjustment.rs）：
 *     `pet_id/pet_name/latest_version/adjustments[]`
 *   - adjustments 每项（VersionAdjustment）：`id/version/pet_id/pet_name/field/old_value/new_value/reason/effective_date/created_at`（均 String）
 *   - 无分页参数、无 pokedex_no 筛选（旧 Dart 契约的 pokedex_no/offset/limit 已移除）
 *
 * 公开端无详情端点（详情仅管理端），故不声明 getAdjustmentDetail。
 */
interface VersionAdjustmentApi {

    /** GET /api/version-adjustments — 版本调整列表（公开，无参数，返回全部精灵的分组摘要）。 */
    @GET("api/version-adjustments")
    suspend fun getAdjustments(): Response<JsonArray>

    /**
     * GET /api/patch-notes/entries — 版本调整公告条目（ADR-056，公开，扁平列表）。
     *
     * 已发布公告的 visible 条目，每项字段（db::PatchEntryRow）：
     * `id/note_id/version/effective_date/entry_type/pet_uid/pet_name/form_name/skill_name/
     * trait_name/field/old_value/new_value/content/direction/direction_source/source_text/
     * review_status/sort_order/created_at`。
     * 呈现层规则（技能按学习面分散 / 精灵级汇总+形态备注）由客户端实现，与 Web 同口径。
     */
    @GET("api/patch-notes/entries")
    suspend fun getPatchEntries(): Response<JsonArray>
}
