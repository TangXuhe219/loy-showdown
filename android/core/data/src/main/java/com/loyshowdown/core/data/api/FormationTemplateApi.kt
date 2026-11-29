package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/** 阵容模板 API（广场阵容，对齐 Flutter formation_template_api_client）。 */
interface FormationTemplateApi {
    /** L1 整队匹配（悬浮助手敌方数据匹配）：按 form_uids 模糊匹配社区模板。 */
    @POST("formation-templates/match")
    suspend fun matchTemplates(@Body body: JsonObject): Response<JsonObject>

    /**
     * 广场「常见」热门模板（GET /formation-templates/popular，匿名可访问；
     * 对齐 Web plazaFormation.fetchPopularPlazaTemplates / Flutter fetchPopularTemplates）。
     *
     * @param packFamilyId 数据包族（必填，服务端 400 校验；取 ServerConfig.PACK_FAMILY_ID）
     * @param limit 返回条数上限（服务端钳制 1-100）
     * @param timeRange 时间筛选：season（默认，按赛季日期范围）/ 7d / 30d
     * @param seasonId 赛季 ID（仅 timeRange=season 时生效；null = 服务端回退当前活跃赛季）
     */
    @GET("formation-templates/popular")
    suspend fun getPopularTemplates(
        @Query("pack_family_id") packFamilyId: String,
        @Query("limit") limit: Int = 20,
        @Query("time_range") timeRange: String = "season",
        @Query("season_id") seasonId: Int? = null,
    ): Response<JsonObject>

    /**
     * 模板关联分享阵容（POST /formation-templates/related-lineups，匿名可访问）。
     * body = {pet_identity_key: 6 精灵名排序后 '|' 拼接}；返回 {lineups: [...]}。
     */
    @POST("formation-templates/related-lineups")
    suspend fun fetchRelatedLineups(@Body body: JsonObject): Response<JsonObject>

    /** L2 单精灵配置聚合（悬浮助手敌方数据匹配）：按 pet_form_uid 返回最高频配置。 */
    @POST("formation-templates/match-pet-config")
    suspend fun matchPetConfig(@Body body: JsonObject): Response<JsonObject>

    /**
     * 批量常见配置（B4-3 实战模式对位，对齐 Web api/commonBuilds.ts；需 JWT）。
     * body = {pack_family_id, time_range: "30d", forms: [{pet_form_uid, base_stats{hp..speed}}]}；
     * 响应 {configs: [{pet_form_uid, source(share|template), nature_name, nature{increased,decreased},
     * ivs{hp..speed}, skill_names, trait_name, bloodline_type, bloodline_element, usage_count}]}。
     */
    @POST("formation-templates/common-builds")
    suspend fun fetchCommonBuilds(
        @Body body: JsonObject,
        @Header("Authorization") token: String?,
    ): Response<JsonObject>

    @GET("formation-templates")
    suspend fun getTemplates(
        @Query("search") search: String?,
        @Query("tag") tag: String?,
        @Query("sort") sort: String?,
        @Query("page") page: Int = 1,
    ): Response<JsonObject>

    @GET("formation-templates/{id}")
    suspend fun getTemplateDetail(
        @Path("id") id: String,
    ): Response<JsonObject>

    @POST("formation-templates")
    suspend fun createTemplate(
        @Body body: JsonObject,
        @Header("Authorization") token: String,
    ): Response<JsonObject>

    @POST("formation-templates/{id}/like")
    suspend fun toggleLike(
        @Path("id") id: String,
        @Header("Authorization") token: String,
    ): Response<JsonObject>
}