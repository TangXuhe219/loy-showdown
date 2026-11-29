package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.AnalyticsApi
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 数据分析仓库 —— 赛季/总览/精灵/队伍统计。
 *
 * 实际实现效果（2026-08-15）：
 * - 所有网络请求在 Dispatchers.IO 执行。
 * - 非 2xx 响应统一抛 [AnalyticsException]（含服务端 message），由 ViewModel 捕获展示。
 * - 数据分析接口无需认证 token（公开统计）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 Repository 层）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class AnalyticsRepository @Inject constructor(
    private val analyticsApi: AnalyticsApi,
) {

    class AnalyticsException(message: String, cause: Throwable? = null) : Exception(message, cause)

    /**
     * 获取赛季列表。
     */
    suspend fun getSeasons(): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[AnalyticsRepository.getSeasons]")
        val response = analyticsApi.getSeasons()
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 获取赛季总览数据（胜率、使用率等）。
     * @param seasonId 赛季 ID（null=当前赛季）
     * @param timeRange 时间范围（"season"/"week"/"month"，null=season）
     */
    suspend fun getOverview(
        seasonId: Int? = null,
        timeRange: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[AnalyticsRepository.getOverview] seasonId=$seasonId, timeRange=$timeRange")
        val response = analyticsApi.getOverview(seasonId, timeRange)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 获取精灵使用率列表 GET /analytics/pets（返回 {"entries": [...]}）。
     * @param seasonId 赛季 ID（null=当前赛季）
     * @param limit 返回条数（默认 50）
     * @param timeRange 时间范围（null=season）
     */
    suspend fun getPetAnalytics(
        seasonId: Int? = null,
        limit: Int = 50,
        timeRange: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[AnalyticsRepository.getPetAnalytics] seasonId=$seasonId, limit=$limit")
        val response = analyticsApi.getPetAnalytics(seasonId, limit, timeRange)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 获取热门阵容列表 GET /analytics/teams（返回 {"entries": [...]}）。
     * @param seasonId 赛季 ID（null=当前赛季）
     * @param limit 返回条数（默认 50；0=全量，对齐 Flutter 梯度百分位语义）
     * @param timeRange 时间范围（null=season）
     * @param dataset 已退役参数（ADR-305 AD-1/AD-2）：服务端公开面恒按真实对局
     *   （`pvp_frames`）返回，自报 `uploaded` 已撤出公开页；保留形参仅为兼容旧调用点。
     */
    suspend fun getTeamAnalytics(
        seasonId: Int? = null,
        limit: Int = 50,
        timeRange: String? = null,
        dataset: String = "pvp_frames",
        includeSources: Boolean = false,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[AnalyticsRepository.getTeamAnalytics] seasonId=$seasonId, limit=$limit, dataset=$dataset, sources=$includeSources")
        val response = analyticsApi.getTeamAnalytics(
            seasonId,
            limit,
            timeRange,
            dataset,
            includeSources.takeIf { it },
        )
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 获取技能使用面排行 GET /analytics/skill-usage（ADR-305 AD-3；真实对局主口径）。
     *
     * 口径 = 出现局数（每局每技能 1 次、只计上传者本侧）；`skillId` 为协议原值，
     * `name=null` = 未识别（DBT-PROTO-019，原 id 可审计，不猜）。
     */
    suspend fun getSkillUsage(
        seasonId: Int? = null,
        limit: Int = 0,
        timeRange: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        val response = analyticsApi.getSkillUsage(seasonId, limit, timeRange)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 获取我方配置分布 GET /analytics/pet-config（ADR-305 AD-4）。
     *
     * 返回 `{natures[], carriedSkills[], countedGames, sampleSufficient, ...}`；
     * 无客户端上报（`myTeamConfig`）时两数组皆空 —— 诚实空态，不得当「无人使用」。
     */
    suspend fun getPetConfig(
        seasonId: Int? = null,
        limit: Int = 0,
        timeRange: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        val response = analyticsApi.getPetConfig(seasonId, limit, timeRange)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 获取精灵主流配装 GET /analytics/pet-builds（携带率 + 玩家口径胜率；DBT-STATS-009）。
     * @param petName 精灵名（必填）
     * @param seasonId 赛季 ID（缺省 1，服务端契约缺省档）
     * @param limit 返回条数（缺省 8，上限 50）
     */
    suspend fun getPetBuilds(
        petName: String,
        seasonId: Int? = 1,
        limit: Int = 8,
        timeRange: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[AnalyticsRepository.getPetBuilds] petName=$petName, seasonId=$seasonId")
        val response = analyticsApi.getPetBuilds(petName, seasonId, limit, timeRange)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 获取单精灵技能携带率 GET /analytics/pet-skill-usage（ADR-206 D7 第一级）。
     *
     * 消费方**必须**先看 `sample_sufficient`：false ⇒ 不展示百分比、回落 BWIKI/学习面（L1-019）。
     */
    suspend fun getPetSkillUsage(
        petName: String,
        seasonId: Int? = 1,
        timeRange: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        val response = analyticsApi.getPetSkillUsage(petName, seasonId, timeRange)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 获取对位胜率矩阵 GET /analytics/matchups（返回 {"entries": [...]}）。
     * @param petName 精灵名（必填，服务端按 pet_name 精确匹配）
     * @param seasonId 赛季 ID（null=当前赛季；ADR-303 D2：对位随数据页时间轴（time_range 可空 = 赛季））
     * @param limit 返回条数（默认 50）
     * @param minSamples 对阵次数下限（默认 3，低于该值不计入排名）
     * @param order 排序（"desc"/"asc"，按胜率）
     */
    suspend fun getMatchups(
        petName: String,
        seasonId: Int? = null,
        limit: Int = 50,
        minSamples: Int = 3,
        order: String = "desc",
        /** ADR-303 D2：对位随数据页时间轴（null = 赛季，兼容既有调用方）。 */
        timeRange: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d(
            "LoyShowdown",
            "[AnalyticsRepository.getMatchups] petName=$petName, seasonId=$seasonId, timeRange=$timeRange",
        )
        val response = analyticsApi.getMatchups(petName, seasonId, limit, minSamples, order, timeRange)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 属性环境指数 GET /analytics/type-meta（ADR-133）。
     * @param seasonId 赛季 ID（0=活跃赛季）
     * @param timeRange "season"/"7d"/"30d"
     * @param bandPolicy "high"（默认，只计名次 ≤1000 对局）/"all"
     */
    suspend fun getTypeMeta(
        seasonId: Int = 0,
        timeRange: String? = null,
        bandPolicy: String = "high",
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[AnalyticsRepository.getTypeMeta] seasonId=$seasonId, timeRange=$timeRange, band=$bandPolicy")
        val response = analyticsApi.getTypeMeta(seasonId, timeRange, bandPolicy)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    /**
     * 精灵梯度分时间序列 GET /analytics/tier-series（ADR-133 P6）。
     * @param timeRange "season"/"7d"/"30d"（粒度随切换：7d/30d=日、season=周）
     */
    suspend fun getTierSeries(
        seasonId: Int = 0,
        timeRange: String? = null,
    ): JsonObject = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[AnalyticsRepository.getTierSeries] seasonId=$seasonId, timeRange=$timeRange")
        val response = analyticsApi.getTierSeries(seasonId, timeRange)
        if (!response.isSuccessful) {
            val message = parseErrorMessage(response)
            throw AnalyticsException(message)
        }
        response.body() ?: throw AnalyticsException("空响应体")
    }

    // ── 辅助 ──

    private fun parseErrorMessage(response: retrofit2.Response<*>): String {
        return try {
            val errorBody = response.errorBody()?.string().orEmpty()
            JsonParser.parseString(errorBody).asJsonObject
                .get("message")?.asString
                ?: "HTTP ${response.code()}"
        } catch (_: Exception) {
            "HTTP ${response.code()}"
        }
    }
}