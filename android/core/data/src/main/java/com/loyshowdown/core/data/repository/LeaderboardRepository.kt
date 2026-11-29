package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.LeaderboardApi
import com.loyshowdown.core.data.model.LeaderboardEntry
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 排行榜仓库 —— 玩家天梯排行（对齐 Rust battle-server /leaderboard 契约）。
 *
 * 实际实现效果（2026-08-31 契约修正）：
 * - 端点 GET /leaderboard（生产契约），返回**裸 JSON 数组**（非 `{entries:[...]}` 包装对象）
 * - 元素字段：rank/user_id/username/rating/wins/losses/win_rate/streak
 * - GET /leaderboard/me 未上榜（404 not_ranked）返回 null（正常业务状态，非错误）
 * - 排行榜列表无需认证 token（公开数据）；/me 需登录 token
 *
 * ✅ 符合 L1-013（网络 IO 收敛在 Repository 层）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class LeaderboardRepository @Inject constructor(
    private val leaderboardApi: LeaderboardApi,
) {

    class LeaderboardException(message: String, cause: Throwable? = null) : Exception(message, cause)

    /**
     * 获取排行榜列表 GET /leaderboard（服务端返回裸数组）。
     * @param page 页码（1 基，服务端 LeaderboardQuery.page）
     * @param pageSize 每页条数（默认 50，服务端上限 100）
     */
    suspend fun getLeaderboard(
        page: Int = 1,
        pageSize: Int = 50,
    ): List<LeaderboardEntry> = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[LeaderboardRepository.getLeaderboard] page=$page, pageSize=$pageSize")
        val response = leaderboardApi.getLeaderboard(page, pageSize)
        if (!response.isSuccessful) throw LeaderboardException(parseErrorMessage(response))
        val body = response.body() ?: throw LeaderboardException("空响应体")
        LeaderboardEntry.parseEntries(body)
    }

    /**
     * 获取我的排名 GET /leaderboard/me。
     * 404（not_ranked）视作正常：未上榜是业务状态（场次不足等），返回 null。
     */
    suspend fun getMyRank(
        token: String,
    ): LeaderboardEntry? = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[LeaderboardRepository.getMyRank]")
        val response = leaderboardApi.getMyRank(token)
        if (response.code() == 404) return@withContext null
        if (!response.isSuccessful) throw LeaderboardException(parseErrorMessage(response))
        val body = response.body() ?: throw LeaderboardException("空响应体")
        LeaderboardEntry.fromJson(body)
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
