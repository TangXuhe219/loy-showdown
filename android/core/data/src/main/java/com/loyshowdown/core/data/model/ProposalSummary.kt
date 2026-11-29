package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 数据修正提案摘要（我的提交统一时间线消费，对齐 Flutter DataProposal 核心字段）。
 *
 * 数据源：GET /data-proposals/mine（服务端返回 {"proposals": [...]}，按 created_at 倒序）。
 * 与 feature/social ProposalViewModel.ProposalUi 的关系：
 * - 本模型为**时间线展示**的轻量摘要（字段/状态/目标/理由），供 feature/account 的
 *   「我的提交」统一时间线合并反馈+提案使用（P0-8，2026-09-01）；
 * - ProposalUi 为提案管理场景（MyProposalsScreen/提交表单）的完整模型，暂并行存在；
 *   后续统一迁移方向：ProposalUi 改为复用本模型的解析 + 补充管理字段。
 */
data class ProposalSummary(
    val id: Int,
    /** 目标类型中文名（精灵形态/技能/精灵技能池，对齐 ProposalTargetType.label）。 */
    val targetTypeLabel: String,
    val targetId: String,
    val fieldChangeCount: Int,
    val reason: String,
    /** 服务端状态存储值（pending/approved/rejected/applied/withdrawn）。 */
    val status: String,
    /** 状态中文名（待审核/已通过/已拒绝/已应用/已撤回，对齐 ProposalStatus.label）。 */
    val statusLabel: String,
    val createdAt: String,
) {
    companion object {
        /** 从服务端提案 JSON 解析（字段对齐 /data-proposals 响应）。 */
        fun fromJson(json: JsonObject): ProposalSummary = ProposalSummary(
            id = json.getIntOr("id", 0),
            targetTypeLabel = targetTypeLabel(json.getStringOrNull("target_type")),
            targetId = json.getStringOrNull("target_id") ?: "",
            fieldChangeCount = json.getAsJsonArrayOrNull("field_changes")?.size() ?: 0,
            reason = json.getStringOrNull("reason") ?: "",
            status = json.getStringOrNull("status") ?: "pending",
            statusLabel = statusLabel(json.getStringOrNull("status")),
            createdAt = json.getStringOrEmpty("created_at"),
        )

        /** 目标类型英文 → 中文（对齐 ProposalTargetType.label）。 */
        fun targetTypeLabel(value: String?): String = when (value) {
            "pet_form" -> "精灵形态"
            "pet_form_skill" -> "精灵技能池"
            else -> "技能"
        }

        /** 提案状态英文 → 中文（对齐 ProposalStatus.label；B4-8 补 reviewing/rolled_back）。 */
        fun statusLabel(value: String?): String = when (value) {
            "reviewing" -> "审核中"
            "approved" -> "已通过"
            "rejected" -> "已拒绝"
            "applied" -> "已应用"
            "withdrawn" -> "已撤回"
            "rolled_back" -> "已回滚"
            else -> "待审核"
        }
    }
}
