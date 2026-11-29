/**
 * 数据修正提案 API（对齐 Rust battle-server /data-proposals 域，ADR-011）。
 *
 * 与社区提案（/proposals，ProposalPage）分域：本文件承载「数据修正提案」
 * （提交精灵/技能数据修正请求 → 人工评审 → 应用/回滚）。
 *
 * 端点契约（routes/data_proposals.rs）：
 * - POST   /data-proposals          — 提交提案（登录；author 服务端以 JWT 为准）
 * - GET    /data-proposals/mine     — 我的提案列表（created_at 倒序）
 * - GET    /data-proposals/{id}     — 详情（仅作者本人）
 * - DELETE /data-proposals/{id}     — 撤回（仅 pending + 作者本人）
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调用 API）
 */
import client from './client';

/** 字段变更条目（对齐服务端 field_changes 数组元素）。 */
export interface FieldChange {
  field: string;
  oldValue?: string | null;
  newValue?: string | null;
}

/** 数据修正提案（对齐服务端 DataProposal）。 */
export interface DataProposal {
  id: number;
  author_id: string;
  pack_family_id: string;
  pack_version: string;
  /** pet_form | skill | pet_form_skill */
  target_type: string;
  target_id: string;
  /** 字段变更数组（oldValue/newValue 可空）。 */
  field_changes: FieldChange[];
  /** ADR-011 diff（Android 提交侧为 null）。 */
  diff: unknown | null;
  reason: string;
  source_reference: string;
  /** draft → pending → reviewing → approved → applied → rolled_back / rejected / withdrawn */
  status: string;
  reviewer_account_id: string | null;
  review_comment: string | null;
  reviewed_at: string | null;
  applied_at: string | null;
  applied_release_id: number | null;
  created_at: string;
  updated_at: string;
}

export const dataProposalsApi = {
  /** 我的提案列表（登录） */
  listMine: async (): Promise<DataProposal[]> => {
    const { data } = await client.get('/data-proposals/mine');
    return (data.proposals ?? []) as DataProposal[];
  },

  /** 提案详情（登录 + 作者本人） */
  get: async (id: number): Promise<DataProposal> => {
    const { data } = await client.get(`/data-proposals/${id}`);
    return data.proposal as DataProposal;
  },

  /** 提交数据修正提案（登录；pack_family_id/version 由调用方传入，取自 manifest） */
  create: async (input: {
    packFamilyId: string;
    packVersion: string;
    targetType: string;
    targetId: string;
    fieldChanges: FieldChange[];
    reason: string;
    sourceReference: string;
  }): Promise<{ proposal_id: number; status: string }> => {
    const { data } = await client.post('/data-proposals', {
      pack_family_id: input.packFamilyId,
      pack_version: input.packVersion,
      target_type: input.targetType,
      target_id: input.targetId,
      field_changes: input.fieldChanges,
      reason: input.reason,
      source_reference: input.sourceReference,
    });
    return data as { proposal_id: number; status: string };
  },

  /** 撤回提案（仅 pending + 作者本人） */
  withdraw: async (id: number): Promise<void> => {
    await client.delete(`/data-proposals/${id}`);
  },
};
