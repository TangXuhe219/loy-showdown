/**
 * 对局总结上传 / 公开分享 快照 API（ADR-493 P3/P4）
 *
 * - `POST /battle-reviews`：原样上传 `battle_review_upload/v1`（服务端双门：隐私同意 + 专项 opt-in）；
 * - `DELETE /battle-reviews/mine/{recordUid}`：删除本人该局上传（删除对局联动）；
 * - `POST /battle-shares`：生成公开分享快照（返回 token/url/expires_at；服务端脱敏展示快照）；
 * - `GET /battle-shares/{token}`：匿名只读快照（404 不存在 / 410 已过期或已撤销）；
 * - `DELETE /battle-shares/{token}`：归属账号撤销分享。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-013（网络 IO 收敛 api/）
 */
import client from './client';

export interface BattleShareCreateResult {
  token: string;
  url: string;
  expires_at: string;
}

/** 生成公开分享快照（需登录；用户显式操作）。 */
export async function createBattleShare(payload: {
  digest: unknown;
  review?: unknown;
  frames?: unknown[];
  hide_names?: boolean;
  expires_in_days?: number;
}): Promise<BattleShareCreateResult> {
  const { data } = await client.post<BattleShareCreateResult>('/battle-shares', payload, { timeout: 30000 });
  return data;
}

/** 匿名读取公开分享快照（404/410 由 axios 抛错，调用方按 status 区分）。 */
export async function fetchBattleShare(token: string): Promise<Record<string, unknown>> {
  const { data } = await client.get<Record<string, unknown>>(
    `/battle-shares/${encodeURIComponent(token)}`,
    { timeout: 20000 },
  );
  return data;
}

/** 撤销公开分享（归属账号；立即失效）。 */
export async function deleteBattleShare(token: string): Promise<{ deleted: boolean }> {
  const { data } = await client.delete<{ deleted: boolean }>(
    `/battle-shares/${encodeURIComponent(token)}`,
  );
  return data;
}

/** 原样上传对局总结（`battle_review_upload/v1`；服务端强制同意 + opt-in 双门）。 */
export async function uploadBattleReview(payload: unknown): Promise<{ stored: boolean; id?: string }> {
  const { data } = await client.post<{ stored: boolean; id?: string }>('/battle-reviews', payload, {
    timeout: 30000,
    headers: { 'Content-Type': 'application/json' },
    transformRequest: [(d) => (typeof d === 'string' ? d : JSON.stringify(d))],
  });
  return data;
}

/** 删除本人某局上传的对局总结（删除对局记录联动）。 */
export async function deleteBattleReviewByRecord(recordUid: string): Promise<{ deleted: number }> {
  const { data } = await client.delete<{ deleted: number }>(
    `/battle-reviews/mine/${encodeURIComponent(recordUid)}`,
  );
  return data;
}
