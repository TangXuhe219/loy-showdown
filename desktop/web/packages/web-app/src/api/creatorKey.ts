/**
 * 创作者密钥申请 API（ADR-563，对齐服务端 routes/creator_key_apply.rs）。
 *
 * - applyCreatorKey：POST /creator-key/apply（JWT；consent 必填；
 *   pending/approved 重复提交 → 409 附现状，rejected/revoked 自动重置重提）
 * - getMyCreatorKeyApplication：GET /creator-key/my-application（无申请 → application: null）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-015（契约先行：字段对齐服务端投影）
 */
import client from './client';

/** 申请状态（服务端状态机 pending/approved/rejected/revoked）。 */
export type CreatorKeyApplicationStatus = 'pending' | 'approved' | 'rejected' | 'revoked';

/** 我的申请（用户端投影：不含 key_id / reviewed_by）。 */
export interface CreatorKeyApplication {
  id: number;
  name: string;
  contact: string;
  purpose: string;
  /** 创作平台标识（bilibili/douyin/…；创作者≠开发者，2026-12-26 用户口径）。 */
  platform: string;
  /** 平台主页链接（http/https，提交时已校验）。 */
  platform_url: string;
  status: CreatorKeyApplicationStatus;
  status_label: string;
  admin_note: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreatorKeyApplyPayload {
  name: string;
  contact: string;
  purpose: string;
  /** 创作平台标识（必填；创作者身份核对依据）。 */
  platform: string;
  /** 平台主页链接（必填，http/https）。 */
  platform_url: string;
  /** 必须为 true：同意非商用 + 禁止用于 AI 训练（ADR-396 口径）。 */
  consent: boolean;
}

/** 提交/重提申请；409（重复）时 error 携带服务端附带的现状 application。 */
export async function applyCreatorKey(
  payload: CreatorKeyApplyPayload,
): Promise<{ application: CreatorKeyApplication }> {
  const response = await client.post<{ application: CreatorKeyApplication }>(
    '/creator-key/apply',
    payload,
  );
  return response.data;
}

/** 我的申请状态（无申请时 application 为 null）。 */
export async function getMyCreatorKeyApplication(): Promise<{
  application: CreatorKeyApplication | null;
}> {
  const response = await client.get<{ application: CreatorKeyApplication | null }>(
    '/creator-key/my-application',
  );
  return response.data;
}
