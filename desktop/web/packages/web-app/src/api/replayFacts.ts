import client from './client';
import type { ReplayTurnFact } from '../core/replayFacts';

/**
 * ADR-333 P2：对局回放事实（`replay_facts/v1`）上传 / 读取。
 *
 * - 载荷形状由 `core/replayFacts.ts`（Builder）构造，服务端用 Rust 同一契约二次校验；
 * - 幂等：同 `battleId` 重传覆盖（采集端重解历史帧是常态）；
 * - 只归本人：账号由服务端从 JWT 取，本模块不传账号参数。
 */
export interface ReplayFactsPayload {
  schemaVer: string;
  battleId: string;
  platform: string;
  capturedAt: string;
  dropped: number;
  turns: ReplayTurnFact[];
}

/** 上传成功后的服务端回执。 */
export interface ReplayFactsAck {
  stored: boolean;
  battleId: string;
  turns: number;
  dropped: number;
}

/** `POST /battle-replay-facts` — 上传一局回放事实（服务端校验失败 ⇒ 抛错，由调用方决定是否重试）。 */
export async function uploadReplayFacts(payload: ReplayFactsPayload): Promise<ReplayFactsAck> {
  const { data } = await client.post<ReplayFactsAck>('/battle-replay-facts', payload);
  return data;
}

/** 拉一局回放事实；不存在 ⇒ `null`（UI 显示「该局无回放数据」，不伪造）。 */
export async function fetchReplayFacts(battleId: string): Promise<ReplayFactsPayload | null> {
  try {
    const { data } = await client.get<{ facts: ReplayFactsPayload }>(
      `/battle-replay-facts/${encodeURIComponent(battleId)}`,
    );
    return data?.facts ?? null;
  } catch (error) {
    // 404 = 该局无事实（早于功能上线 / 非协议局），是**正常空态**不是错误。
    if ((error as { response?: { status?: number } })?.response?.status === 404) return null;
    throw error;
  }
}
