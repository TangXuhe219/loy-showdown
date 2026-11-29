package com.loyshowdown.core.data.api

import com.google.gson.JsonObject
import retrofit2.Response
import retrofit2.http.*

/** 数据分析 API（对齐 Flutter analytics_api_client + 生产 Dart 服务端契约）。 */
interface AnalyticsApi {
    /** GET /analytics/seasons — 赛季列表。 */
    @GET("analytics/seasons")
    suspend fun getSeasons(): Response<JsonObject>

    /** GET /analytics/overview — 总览统计（season_id + time_range）。 */
    @GET("analytics/overview")
    suspend fun getOverview(
        @Query("season_id") seasonId: Int?,
        @Query("time_range") timeRange: String?,
    ): Response<JsonObject>

    /** GET /analytics/pets — 精灵使用率 Top N（返回 {"entries": [...]}）。 */
    @GET("analytics/pets")
    suspend fun getPetAnalytics(
        @Query("season_id") seasonId: Int?,
        @Query("limit") limit: Int = 50,
        @Query("time_range") timeRange: String?,
    ): Response<JsonObject>

    /**
     * GET /analytics/teams — 热门阵容 Top N（返回 {"entries": [...]}；limit=0 全量）。
     * ADR-305 AD-1/AD-2：公开面主口径恒 `pvp_frames`（真实对局帧）；`dataset` 参数已退役
     * （服务端忽略旧值，自报 `uploaded` 撤出公开页）。`resonance_magic_name` 在该口径恒 null。
     */
    @GET("analytics/teams")
    suspend fun getTeamAnalytics(
        @Query("season_id") seasonId: Int?,
        @Query("limit") limit: Int = 50,
        @Query("time_range") timeRange: String?,
        @Query("dataset") dataset: String = "pvp_frames",
        /** ADR-251：附带组成键与广场公开来源（服务端 bool 只认 true/false）。 */
        @Query("include_sources") includeSources: Boolean? = null,
    ): Response<JsonObject>

    /**
     * GET /analytics/skill-usage — 技能使用面排行（ADR-305 AD-3；真实对局主口径）。
     * 返回 `{entries:[{skillId,name,battles,win,loss,uniqueUsers,pickRate,winRate,
     * winRatePlayer,winRateSufficient,resolved}], countedGames, sampleSufficient,
     * unresolvedEntries, skillMapSize, ...}`。`name=null` = 未识别（DBT-PROTO-019）。
     */
    @GET("analytics/skill-usage")
    suspend fun getSkillUsage(
        @Query("season_id") seasonId: Int?,
        @Query("limit") limit: Int = 0,
        @Query("time_range") timeRange: String?,
    ): Response<JsonObject>

    /**
     * GET /analytics/pet-config — 我方配置分布（ADR-305 AD-4）。
     * 返回 `{natures[], carriedSkills[], countedGames, activeUsers, sampleSufficient, ...}`；
     * 无客户端 `myTeamConfig` 上报时两数组皆空（诚实空态）。
     */
    @GET("analytics/pet-config")
    suspend fun getPetConfig(
        @Query("season_id") seasonId: Int?,
        @Query("limit") limit: Int = 0,
        @Query("time_range") timeRange: String?,
    ): Response<JsonObject>

    /**
     * GET /analytics/pet-builds — 精灵主流配装（携带率 + 胜率；DBT-STATS-009 配装胜率面）。
     * 返回 {"entries": [{skills[], nature_name, usage_count, share, win_rate,
     * win_rate_player, win_rate_sufficient, win_rate_decided, unique_decided_users, ...}]}。
     */
    @GET("analytics/pet-builds")
    suspend fun getPetBuilds(
        @Query("pet_name") petName: String,
        @Query("season_id") seasonId: Int? = 1,
        @Query("limit") limit: Int = 8,
        @Query("time_range") timeRange: String? = null,
    ): Response<JsonObject>

    /**
     * GET /analytics/pet-skill-usage — 单精灵技能携带率（ADR-206 D7 第一级 / S1-E10）。
     *
     * 返回 `{pet_name, season_id, dataset, accounts, sample_sufficient, min_players, min_games,
     * entries:[{skill_name, carried_users, share, decided}]}`。**`sample_sufficient=false` 时
     * 调用方不得展示百分比**（阈值以下百分比比「没有」更误导，L1-019）。
     */
    @GET("analytics/pet-skill-usage")
    suspend fun getPetSkillUsage(
        @Query("pet_name") petName: String,
        @Query("season_id") seasonId: Int? = 1,
        @Query("time_range") timeRange: String? = null,
    ): Response<JsonObject>

    /**
     * GET /analytics/matchups — 对位胜率矩阵（pet_name + 赛季维度，C2 决策仅支持赛季查询）。
     * 返回 {"pet_name", "season_id", "entries": [{"opponent_name", "win_count",
     * "loss_count", "total_matches", "win_rate", ...}]}。
     */
    @GET("analytics/matchups")
    suspend fun getMatchups(
        @Query("pet_name") petName: String,
        @Query("season_id") seasonId: Int?,
        @Query("limit") limit: Int = 50,
        @Query("min_samples") minSamples: Int = 3,
        @Query("order") order: String = "desc",
        /** ADR-303 D2：对位随数据页时间轴（缺省 null = 服务端按赛季，兼容旧行为）。 */
        @Query("time_range") timeRange: String? = null,
    ): Response<JsonObject>

    /**
     * GET /analytics/type-meta — 属性环境指数（ADR-133）：窗口环境分布（上场口径 +
     * 高段位加权）→ 双指数排行 + 代表精灵 + 时间序列。band_policy=high（默认）/all；
     * 样本不足 → sufficient=false（消费端整区隐藏）。
     */
    @GET("analytics/type-meta")
    suspend fun getTypeMeta(
        @Query("season_id") seasonId: Int? = 0,
        @Query("time_range") timeRange: String?,
        @Query("band_policy") bandPolicy: String? = "high",
    ): Response<JsonObject>

    /**
     * GET /analytics/tier-series — 精灵梯度分时间序列（ADR-133 P6）：每桶全量精灵计数行，
     * 梯度分/档位由端侧 [com.loyshowdown.core.data.model.AnalyticsTierCalculator] 逐桶计算。
     */
    @GET("analytics/tier-series")
    suspend fun getTierSeries(
        @Query("season_id") seasonId: Int? = 0,
        @Query("time_range") timeRange: String?,
    ): Response<JsonObject>
}
