package com.loyshowdown.core.data.repository

import android.util.Log
import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.CommunityProposalApi
import com.loyshowdown.core.data.model.CommunityProposal
import com.loyshowdown.core.data.model.CommunityTimelineEvent
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 社区提案仓库（B4-6，对齐 Web api/proposals.ts；逐行风格对齐 ProposalRepository）。
 *
 * 契约要点：
 * - 浏览匿名；创建/投票需登录（token 由 [AuthRepository] 提供，未登录抛「请先登录」由 VM 引导）；
 * - 投票语义 = 幂等改票（服务端 ON CONFLICT 覆盖 + 计数重算），客户端投后重拉详情即可；
 * - 身份字段服务端不信任 body（取 JWT），Android 只传 title/content/category 与 vote。
 */
@Singleton
class CommunityProposalRepository @Inject constructor(
    private val api: CommunityProposalApi,
    private val authRepository: AuthRepository,
) {

    class CommunityProposalException(message: String) : Exception(message)

    /** 提案列表（匿名可）。 */
    suspend fun listProposals(): List<CommunityProposal> = withContext(Dispatchers.IO) {
        val response = api.listProposals()
        if (!response.isSuccessful) throw CommunityProposalException(parseError(response.code()))
        response.body()
            ?.mapNotNull { if (it.isJsonObject) CommunityProposal.fromJson(it.asJsonObject) else null }
            .orEmpty()
    }

    /** 提案详情（匿名可）。 */
    suspend fun getProposal(id: String): CommunityProposal = withContext(Dispatchers.IO) {
        val response = api.getProposal(id)
        if (!response.isSuccessful) throw CommunityProposalException(parseError(response.code()))
        val body = response.body() ?: throw CommunityProposalException("空响应体")
        CommunityProposal.fromJson(body)
    }

    /** 新建提案（需登录；title/content/category，服务端以 JWT 定作者）。 */
    suspend fun createProposal(
        title: String,
        content: String,
        category: String,
    ): CommunityProposal = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue()
            ?: throw CommunityProposalException("请先登录后再发布提案")
        // author_id/author_name 字段必须存在（服务端 CreateProposalRequest 必填 String，
        // 值被忽略取 AuthUser；缺字段 422——B4-6 走查修正）。
        val response = api.createProposal(
            mapOf(
                "title" to title,
                "content" to content,
                "category" to category,
                "author_id" to "",
                "author_name" to "",
            ),
            "Bearer $token",
        )
        if (!response.isSuccessful) throw CommunityProposalException(parseError(response.code()))
        val body = response.body() ?: throw CommunityProposalException("空响应体")
        CommunityProposal.fromJson(body)
    }

    /**
     * 投票（需登录；幂等改票——服务端 upsert 覆盖后重算计数）。
     * @param vote true=赞成 / false=反对
     *
     * B4-6 走查修正：服务端 VoteRequest 的 user_id/user_name 为**必填 String**（无
     * serde default，缺字段 422）——虽然值被服务端忽略（身份取 AuthUser），body 仍须
     * 携带占位字段（对齐 Web 请求形态）。
     */
    suspend fun vote(id: String, vote: Boolean) = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue()
            ?: throw CommunityProposalException("请先登录后再投票")
        val body = JsonObject().apply {
            addProperty("vote", vote)
            addProperty("user_id", "")
            addProperty("user_name", "")
        }
        val response = api.vote(id, body, "Bearer $token")
        if (!response.isSuccessful) throw CommunityProposalException(parseError(response.code()))
        Unit
    }

    /** 时间线（匿名可，服务端升序）。 */
    suspend fun getTimeline(id: String): List<CommunityTimelineEvent> = withContext(Dispatchers.IO) {
        val response = api.getTimeline(id)
        if (!response.isSuccessful) throw CommunityProposalException(parseError(response.code()))
        response.body()
            ?.mapNotNull { if (it.isJsonObject) CommunityTimelineEvent.fromJson(it.asJsonObject) else null }
            .orEmpty()
    }

    private fun parseError(code: Int): String = when (code) {
        401 -> "请先登录"
        404 -> "提案不存在"
        else -> "请求失败($code)"
    }
}
