package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.SkillFeedbackApi
import com.loyshowdown.core.data.constants.SkillNameFixes
import com.loyshowdown.core.data.model.SkillFeedbackSubmitResult
import com.loyshowdown.core.data.model.SkillFeedbackSummaryResult
import com.loyshowdown.core.data.model.SkillFeedbackToday
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 技能综合分众包校准仓库（ADR-115 + ADR-462 D5/D7）—— 每日 2 题分配 + 三态反馈提交
 * + 综合分/聚合读取 + 自发入口日额度。
 *
 * 实际实现效果（照 TraitQuizRepository 模式）：
 * - 所有网络请求在 Dispatchers.IO 执行（L2-017 非阻塞）；
 * - [fetchToday] 对未登录（401）与网络失败返回 null（弹窗静默契约）；
 * - [fetchSummary] 公开读（自发入口综合分 8 字段 + 三态文案），失败 null（离线回退）；
 * - [submit] 有明确用户意图，失败抛 [SkillFeedbackException]；响应带发币结果与
 *   综合分（揭晓面 + toast + 剩余额度刷新一次拿全）；
 * - [fetchCounts] 公开批量读，失败返回空 Map（图鉴徽章静默降级不显）。
 *
 * ✅ 符合 L1-013（IO 收敛仓库层）、L2-017（suspend + Dispatchers.IO）、L1-016（契约单一实现）
 */
@Singleton
class SkillFeedbackRepository @Inject constructor(
    private val api: SkillFeedbackApi,
) {

    /** 技能反馈域统一业务异常（[errorCode] 为服务端 error 短码，如 invalid_verdict）。 */
    class SkillFeedbackException(
        message: String,
        val errorCode: String? = null,
    ) : Exception(message)

    /** 拉当日技能题（ADR-462 D3：新分配 2 条 / 旧 3 槽日 N 条）。未登录 / 401 / 网络失败一律 null。 */
    suspend fun fetchToday(token: String?): SkillFeedbackToday? = withContext(Dispatchers.IO) {
        if (token.isNullOrBlank()) return@withContext null
        Log.d("LoyShowdown", "[SkillFeedbackRepository.fetchToday]")
        try {
            val response = api.getToday("Bearer $token")
            if (!response.isSuccessful) {
                Log.d("LoyShowdown", "[SkillFeedbackRepository.fetchToday] HTTP ${response.code()}（未登录/失败静默）")
                return@withContext null
            }
            response.body()?.let { SkillFeedbackToday.fromJson(it) }
        } catch (e: Exception) {
            Log.d("LoyShowdown", "[SkillFeedbackRepository.fetchToday] 网络失败静默: ${e.message}")
            null
        }
    }

    /**
     * 单技能聚合 + 综合分 8 字段（公开读；自发入口主数字/组合锚/三态文案数据源）。
     * 失败返回 null（调用方回退本地合模分 + 「校正需联网」，票不进校正样本——L1-019）。
     */
    suspend fun fetchSummary(skillId: Long, token: String?): SkillFeedbackSummaryResult? =
        withContext(Dispatchers.IO) {
            try {
                // 服务端技能反馈库仍按旧 7999xxx 建键（DBT-DATA-086 B2 数据迁移待落）→ 协议 id 映回旧 id
                val apiId = SkillNameFixes.legacyApiId(skillId.toInt()).toLong()
                val response = api.getSummary(apiId, authHeader(token))
                if (!response.isSuccessful) return@withContext null
                response.body()?.let { SkillFeedbackSummaryResult.fromJson(it) }
            } catch (e: Exception) {
                Log.d("LoyShowdown", "[SkillFeedbackRepository.fetchSummary] 失败静默: ${e.message}")
                null
            }
        }

    /**
     * 提交三态反馈（upsert 改票），回揭晓聚合。
     * [seenScore]/[seenVersion] = 版本锚定（调用方从本地 skill_scores.json 产物读取）。
     */
    suspend fun submit(
        skillId: Long,
        verdict: String,
        reason: String?,
        seenScore: Int,
        seenVersion: String,
        source: String,
        token: String,
    ): SkillFeedbackSubmitResult = withContext(Dispatchers.IO) {
        val apiId = SkillNameFixes.legacyApiId(skillId.toInt()).toLong()
        Log.d("LoyShowdown", "[SkillFeedbackRepository.submit] skill=$skillId api=$apiId verdict=$verdict source=$source")
        val body = buildMap<String, Any> {
            // 服务端仍按旧 id 建键 → 协议 id 映回旧 id（每日推题条目本身是旧 id，原样返回）
            put("skill_id", apiId)
            put("verdict", verdict)
            if (!reason.isNullOrBlank()) put("reason", reason.take(200))
            put("seen_score", seenScore)
            put("seen_version", seenVersion)
            put("source", source)
        }
        val response = api.submit(body, "Bearer $token")
        if (!response.isSuccessful) throw toException(response)
        val raw = response.body() ?: throw SkillFeedbackException("空响应体")
        SkillFeedbackSubmitResult.fromJson(raw)
    }

    /** 批量技能反馈总数（公开；失败返回空 Map = 图鉴徽章静默不显）。 */
    suspend fun fetchCounts(skillIds: List<Long>): Map<Long, Int> = withContext(Dispatchers.IO) {
        if (skillIds.isEmpty()) return@withContext emptyMap()
        try {
            // 服务端按旧 id 建键：请求映回旧 id，响应键映回协议 id（调用方按 Skill.id 查）。
            val ids = skillIds.take(100).joinToString(",") { SkillNameFixes.legacyApiId(it.toInt()).toString() }
            val response = api.getCounts(ids)
            if (!response.isSuccessful) return@withContext emptyMap()
            val raw = response.body() ?: return@withContext emptyMap()
            val counts = raw.getAsJsonObject("counts") ?: return@withContext emptyMap()
            buildMap {
                for ((k, v) in counts.entrySet()) {
                    k.toLongOrNull()?.let { id ->
                        val canonical = SkillNameFixes.canonicalGameId(id.toInt()).toLong()
                        put(if (canonical > 0L) canonical else id, v.asInt)
                    }
                }
            }
        } catch (e: Exception) {
            Log.d("LoyShowdown", "[SkillFeedbackRepository.fetchCounts] 失败静默: ${e.message}")
            emptyMap()
        }
    }

    private fun authHeader(token: String?): String? =
        token?.takeIf { it.isNotBlank() }?.let { "Bearer $it" }

    private fun toException(response: retrofit2.Response<*>): SkillFeedbackException {
        val code = try {
            response.errorBody()?.string()?.let { JsonParser.parseString(it).asJsonObject?.get("error")?.asString }
        } catch (_: Exception) {
            null
        }
        return SkillFeedbackException("HTTP ${response.code()}", code)
    }
}
