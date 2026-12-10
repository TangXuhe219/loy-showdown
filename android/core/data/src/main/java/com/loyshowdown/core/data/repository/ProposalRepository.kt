package com.loyshowdown.core.data.repository

import android.util.Log
import com.loyshowdown.core.data.api.ProposalApi
import com.loyshowdown.core.data.model.ProposalSummary
import com.loyshowdown.core.data.model.getAsJsonArrayOrNull
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 数据修正提案仓库 —— 我的提案列表 / 撤回（时间线消费，对齐 ProposalApi）。
 *
 * 实际实现效果（2026-09-01，P0-8 我的提交统一时间线）：
 * - 我的提案 GET /data-proposals/mine（响应 {"proposals": [...]}，按 created_at 倒序）
 * - 撤回 DELETE /data-proposals/{id}（仅 pending 可撤回，服务端校验）
 * - 与 feature/social ProposalViewModel 并行（该 VM 走 ProposalApi 直接调用，
 *   保留提案管理完整场景；本仓库面向「我的提交」时间线的摘要消费）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class ProposalRepository @Inject constructor(
    private val proposalApi: ProposalApi,
) {

    /** 我的提案列表（时间线摘要，按服务端 created_at 倒序）。 */
    suspend fun getMyProposalSummaries(token: String): List<ProposalSummary> =
        withContext(Dispatchers.IO) {
            Log.d("LoyShowdown", "[ProposalRepository.getMyProposalSummaries]")
            val response = proposalApi.getMyProposals(token)
            if (!response.isSuccessful) throw SocialRepository.SocialException(
                response.errorBody()?.string()?.let { body ->
                    runCatching {
                        com.google.gson.JsonParser.parseString(body).asJsonObject
                            .get("message")?.asString
                    }.getOrNull()
                } ?: "加载失败（HTTP ${response.code()}）"
            )
            val json = response.body() ?: throw SocialRepository.SocialException("空响应体")
            json.getAsJsonArrayOrNull("proposals")
                ?.mapNotNull { if (it.isJsonObject) ProposalSummary.fromJson(it.asJsonObject) else null }
                .orEmpty()
        }

    /** 撤回提案（仅 pending 可撤回，服务端校验；非 pending 抛错）。 */
    suspend fun withdrawProposal(id: Int, token: String) = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ProposalRepository.withdrawProposal] id=$id")
        val response = proposalApi.withdrawProposal(id, token)
        if (!response.isSuccessful) throw SocialRepository.SocialException(
            response.errorBody()?.string()?.let { body ->
                runCatching {
                    com.google.gson.JsonParser.parseString(body).asJsonObject
                        .get("message")?.asString
                }.getOrNull()
            } ?: "撤回失败（HTTP ${response.code()}）"
        )
    }

    /**
     * 提交公式提案（ADR-462 D6 · S1b；与数据修正提案共用收件箱按 target_type 分）。
     * 成功回 `proposal_id`；失败抛 [SocialRepository.SocialException]（调用方提示重试）。
     */
    suspend fun submitFormulaProposal(
        proposalType: String,
        anchor: String,
        target: String,
        currentValue: String,
        proposedValue: String,
        reason: String,
        evidence: String,
        token: String,
    ): Long = withContext(Dispatchers.IO) {
        Log.d("LoyShowdown", "[ProposalRepository.submitFormulaProposal] type=$proposalType target=$target")
        val body = com.google.gson.JsonObject().apply {
            addProperty("proposal_type", proposalType)
            addProperty("anchor", anchor)
            addProperty("target", target)
            addProperty("current_value", currentValue)
            addProperty("proposed_value", proposedValue)
            addProperty("reason", reason)
            addProperty("evidence", evidence)
        }
        val response = proposalApi.submitFormulaProposal(body, token)
        if (!response.isSuccessful) throw SocialRepository.SocialException(
            response.errorBody()?.string()?.let { raw ->
                runCatching {
                    com.google.gson.JsonParser.parseString(raw).asJsonObject
                        .get("error")?.asString
                }.getOrNull()
            } ?: "提交失败（HTTP ${response.code()}）"
        )
        val json = response.body() ?: throw SocialRepository.SocialException("空响应体")
        json.get("proposal_id")?.takeIf { !it.isJsonNull }?.asLong
            ?: throw SocialRepository.SocialException("响应缺 proposal_id")
    }
}
