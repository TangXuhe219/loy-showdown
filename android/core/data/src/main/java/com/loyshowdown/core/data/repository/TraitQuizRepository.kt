package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.TraitQuizApi
import com.loyshowdown.core.data.model.TraitQuizToday
import com.loyshowdown.core.data.model.TraitRateResult
import com.loyshowdown.core.data.model.TraitDimScore
import com.loyshowdown.core.data.model.TraitRatingDetail
import com.loyshowdown.core.data.model.TraitRatingRow
import com.loyshowdown.core.data.model.TraitRatingsList
import com.loyshowdown.core.data.model.TraitTierLabel
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 特性评级共创仓库（ADR-075）—— 每日一问 + 社区评级浏览/改票。
 *
 * 实际实现效果（照 SocialRepository 模式）：
 * - 所有网络请求在 Dispatchers.IO 执行（L2-017 非阻塞）；
 * - 非 2xx 统一抛 [TraitQuizException]（含服务端 error 短码，如 `already_answered`）；
 * - [fetchToday] 对未登录（401）与网络失败返回 null（弹窗静默契约，对齐 Web fetchTraitQuizToday）。
 *
 * ✅ 符合 L1-013（IO 收敛仓库层）、L2-017（suspend + Dispatchers.IO）、L1-016（契约单一实现）
 */
@Singleton
class TraitQuizRepository @Inject constructor(
    private val traitQuizApi: TraitQuizApi,
) {

    /** 特性快评域统一业务异常（[errorCode] 为服务端 error 短码，如 already_answered，可空）。 */
    class TraitQuizException(
        message: String,
        val errorCode: String? = null,
    ) : Exception(message)

    /**
     * 拉当日题目。未登录（token=null）/ 401 / 网络失败一律返回 null（不弹窗、不打扰）。
     * 有明确调用语义的 POST/PUT 失败则抛错由调用方提示（对齐 Web：answer 不静默吞）。
     */
    suspend fun fetchToday(token: String?): TraitQuizToday? = withContext(Dispatchers.IO) {
        if (token.isNullOrBlank()) return@withContext null
        Log.d("LoyShowdown", "[TraitQuizRepository.fetchToday]")
        try {
            val response = traitQuizApi.getToday(authHeader(token) ?: return@withContext null)
            if (!response.isSuccessful) {
                Log.d("LoyShowdown", "[TraitQuizRepository.fetchToday] HTTP ${response.code()}（未登录/失败静默）")
                return@withContext null
            }
            response.body()?.let { TraitQuizToday.fromJson(it) }
        } catch (e: Exception) {
            Log.d("LoyShowdown", "[TraitQuizRepository.fetchToday] 网络失败静默: ${e.message}")
            null
        }
    }

    /** 提交当日作答（登录必需）。首答发币见返回 [TraitRateResult.awarded]；失败抛 [TraitQuizException]。 */
    suspend fun answer(tier: Int, token: String): TraitRateResult = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[TraitQuizRepository.answer] tier=$tier")
        val response = traitQuizApi.answer(mapOf("tier" to tier), authHeader(token) ?: throw TraitQuizException("未登录"))
        if (!response.isSuccessful) throw toException(response)
        val body = response.body() ?: throw TraitQuizException("空响应体")
        TraitRateResult.fromJson(body)
    }

    /** 全量特性评级分布（公开可读；登录传 token 自动回填 my_tier）。失败抛 [TraitQuizException]。 */
    suspend fun listRatings(token: String?): TraitRatingsList = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[TraitQuizRepository.listRatings]")
        val response = traitQuizApi.listRatings(authHeader(token))
        if (!response.isSuccessful) throw toException(response)
        val body = response.body() ?: throw TraitQuizException("空响应体")
        TraitRatingsList.fromJson(body)
    }

    /**
     * 单特性细节（公开可读；图鉴评级雷达特性维 ADR-111 + 特性行评级引导 ADR-408 AD-2）。
     *
     * 传 [token] 时服务端按登录态回填 `my_tier`（未传 / 匿名 = null），并同一响应内下发
     * `tier_labels`（档位文案单一真相源）。无票/未知特性/网络失败/旧服务端一律返回 null
     * （雷达特性维灰态、图鉴不浮评级引导——对齐 Web fetchTraitRatingDetail 静默契约）。
     */
    suspend fun ratingDetail(traitName: String, token: String? = null): TraitRatingDetail? =
        withContext(Dispatchers.IO) {
            Log.d("LoyShowdown", "[TraitQuizRepository.ratingDetail] trait=$traitName")
            try {
                val response = traitQuizApi.getRating(traitName, authHeader(token))
                if (!response.isSuccessful) return@withContext null
                val body = response.body() ?: return@withContext null
                val score = body.get("consensus_score")?.takeIf { it.isJsonNull.not() }?.asInt
                TraitRatingDetail(
                    score = score?.let {
                        TraitDimScore(
                            consensusScore = it,
                            votes = body.getAsJsonObject("trait")
                                ?.get("total_votes")?.takeIf { it.isJsonNull.not() }?.asInt ?: 0,
                            confidence = body.get("confidence")?.takeIf { it.isJsonNull.not() }?.asString,
                        )
                    },
                    // 我的评级（登录态回填；匿名/未评 null）
                    myTier = body.get("my_tier")?.takeIf { it.isJsonNull.not() }?.asInt,
                    // 档位文案（服务端 tier_labels 单点下发，客户端禁自造）
                    tierLabels = body.getAsJsonArray("tier_labels")
                        ?.mapNotNull { if (it.isJsonObject) TraitTierLabel.fromJson(it.asJsonObject) else null }
                        ?: emptyList(),
                )
            } catch (e: Exception) {
                Log.d("LoyShowdown", "[TraitQuizRepository.ratingDetail] 失败静默: ${e.message}")
                null
            }
        }

    /** 改票（任意时刻，永不发币；traitName URL encode 由 Retrofit @Path 完成）。失败抛 [TraitQuizException]。 */
    suspend fun putRating(traitName: String, tier: Int, token: String): TraitRateResult =
        withContext(Dispatchers.IO) {
            Log.d("LoyShowdown", "[TraitQuizRepository.putRating] trait=$traitName tier=$tier")
            val header = authHeader(token) ?: throw TraitQuizException("未登录")
            val response = traitQuizApi.putRating(traitName, mapOf("tier" to tier), header)
            if (!response.isSuccessful) throw toException(response)
            val body = response.body() ?: throw TraitQuizException("空响应体")
            TraitRateResult.fromJson(body)
        }

    /**
     * 首评奖励批量结算（幂等；ADR-130 口径④）。putRating 首评只落 pending 标记，由
     * 本方法批量转正——此前只有 Web 刷卡弹窗调 settle，Android 列表直评/指定评价的
     * 首评奖励会滞留到用户下次在 Web 进刷卡才补发（既有账，本批起即时结算）。失败
     * 静默：奖励留 pending，下次结算补上，不阻断评价主链路。
     */
    suspend fun flashSettle(token: String) = withContext(Dispatchers.IO) {
        try {
            val header = authHeader(token) ?: return@withContext
            traitQuizApi.flashSettle(header)
            Log.d("LoyShowdown", "[TraitQuizRepository.flashSettle] 已结算")
        } catch (e: Exception) {
            Log.d("LoyShowdown", "[TraitQuizRepository.flashSettle] 失败静默: ${e.message}")
        }
    }

    /** 错误体解析：优先 `error` 短码（如 already_answered），兜底 `message`，再兜底 HTTP 码。 */
    private fun toException(response: retrofit2.Response<*>): TraitQuizException {
        val errorJson = try {
            response.errorBody()?.string()?.let { JsonParser.parseString(it).asJsonObject }
        } catch (_: Exception) {
            null
        }
        val errorCode = errorJson?.get("error")?.takeIf { it.isJsonPrimitive }?.asString
        val message = errorCode
            ?: errorJson?.get("message")?.takeIf { it.isJsonPrimitive }?.asString
            ?: "HTTP ${response.code()}"
        return TraitQuizException(message, errorCode = errorCode)
    }

    /**
     * Authorization 头归一：本仓 `getAccessTokenValue()` 返回**裸 JWT**，服务端
     * auth_middleware 强制 `strip_prefix("Bearer ")`（缺前缀恒 401）。既有调用点由
     * 调用方各自补前缀（如 TeamEditViewModel `"Bearer $it"`，易漏）——本仓库收口为
     * **入参裸 token、仓库层统一补 Bearer**（L1-016 单一实现），调用方不得再自行拼接。
     */
    private fun authHeader(token: String?): String? =
        token?.takeIf { it.isNotBlank() }?.let { "Bearer $it" }
}
