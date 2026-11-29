package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 社区提案（B4-6，对齐 Web Proposal 契约；与数据修正提案 ProposalSummary 分叉，勿混用）。
 *
 * 分类：balance（平衡性调整）/ feature（新功能）/ rule（规则建议）/ other（其他）。
 * 状态：draft（草稿，新建后服务端恒置）/ voting（投票中）/ approved / rejected / implemented。
 */
data class CommunityProposal(
    val id: String,
    val title: String,
    val content: String,
    val authorId: String,
    val authorName: String,
    val category: String,
    val status: String,
    val votesFor: Int,
    val votesAgainst: Int,
    val voteDeadline: String?,
    val createdAt: String,
    val updatedAt: String,
) {
    companion object {
        fun fromJson(o: JsonObject): CommunityProposal = CommunityProposal(
            id = o.getStringOrNull("id") ?: "",
            title = o.getStringOrEmpty("title"),
            content = o.getStringOrEmpty("content"),
            authorId = o.getStringOrEmpty("author_id"),
            authorName = o.getStringOrNull("author_name") ?: "匿名用户",
            category = o.getStringOrNull("category") ?: "other",
            status = o.getStringOrNull("status") ?: "draft",
            votesFor = o.getIntOr("votes_for", 0),
            votesAgainst = o.getIntOr("votes_against", 0),
            voteDeadline = o.getStringOrNull("vote_deadline"),
            createdAt = o.getStringOrEmpty("created_at"),
            updatedAt = o.getStringOrEmpty("updated_at"),
        )
    }
}

/** 社区提案时间线事件（event_type：created/vote/comment/status_change；服务端升序返回）。 */
data class CommunityTimelineEvent(
    val id: String,
    val proposalId: String,
    val eventType: String,
    val userName: String?,
    val content: String?,
    val createdAt: String,
) {
    companion object {
        fun fromJson(o: JsonObject): CommunityTimelineEvent = CommunityTimelineEvent(
            id = o.getStringOrNull("id") ?: "",
            proposalId = o.getStringOrEmpty("proposal_id"),
            eventType = o.getStringOrNull("event_type") ?: "created",
            userName = o.getStringOrNull("user_name"),
            content = o.getStringOrNull("content"),
            createdAt = o.getStringOrEmpty("created_at"),
        )
    }
}
