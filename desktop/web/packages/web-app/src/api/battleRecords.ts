/**
 * 全模式对局记录同步 API（ADR-296）——本地 AI / 左右互搏 / 选秀 / 在线对战。
 *
 * 与 `pvpHistory.ts`（PVP 实战读面）**分表分通道**：
 * - 本模块只同步**摘要**（模式/结果/回合/时间/双方 6 槽/对手名），不含逐回合；
 * - 不参与任何统计/聚合/训练（服务端 `client_battle_records` 表，零聚合）；
 * - 幂等键 `recordUid` = 本机记录 id；同 uid 重传只存一条；
 * - 删除为硬删（本人单条），不存在也返回成功（幂等）。
 *
 * 隐私口径（2026-11-06 用户拍板）：沿用 ADR-091「自己的对局数据」——不上隐私同意闸。
 */
import client from './client';

/** 同步用的 6 槽摘要（`slot_index` 0..5；`is_random` 仅真值时出现）。 */
export interface ClientBattleSlotPayload {
  name: string;
  form_name?: string;
  slot_index?: number;
  conf_id?: number;
  is_random?: true;
}

/** 上报/读面单条（字段名与服务端逐字对齐）。 */
export interface ClientBattleRecord {
  recordUid: string;
  /** pvp_ai / local_sim / draft_pve / draft_pvp / manual_record / pvp_human / pvp_room。 */
  mode: string;
  result: 'win' | 'loss' | 'unknown';
  rounds?: number | null;
  endedAt?: string | null;
  myName?: string | null;
  opponentName?: string | null;
  mySlots: ClientBattleSlotPayload[];
  enemySlots: ClientBattleSlotPayload[];
  /** 读面专用（上报可省）。 */
  platform?: string | null;
  serverReceivedAt?: string;
}

export interface ClientBattlePage {
  items: ClientBattleRecord[];
  hasMore: boolean;
  nextCursor: { beforeTs: string; beforeId: number } | null;
  totalCount: number;
}

/** 批量上报（≤50；逐条幂等，返回统计）。 */
export async function uploadClientBattleRecords(
  entries: ClientBattleRecord[],
): Promise<{ stored: number; duplicates: number; skipped: number }> {
  const body = entries.length === 1 ? entries[0] : entries;
  const { data } = await client.post('/battle-records', body, { timeout: 30000 });
  return {
    stored: Number(data?.stored ?? 0),
    duplicates: Number(data?.duplicates ?? 0),
    skipped: Number(data?.skipped ?? 0),
  };
}

/** 拉本人全模式记录（DESC keyset）。 */
export async function listMyClientBattleRecords(params: {
  limit?: number;
  beforeTs?: string;
  beforeId?: number;
} = {}): Promise<ClientBattlePage> {
  const { data } = await client.get<ClientBattlePage>('/battle-records/mine', {
    params: {
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
      ...(params.beforeTs ? { beforeTs: params.beforeTs } : {}),
      ...(params.beforeId !== undefined ? { beforeId: params.beforeId } : {}),
    },
  });
  return data;
}

/** 单条（详情深链；他人/不存在 → null）。 */
export async function getMyClientBattleRecord(recordUid: string): Promise<ClientBattleRecord | null> {
  try {
    const { data } = await client.get<{ item: ClientBattleRecord }>(
      `/battle-records/mine/${encodeURIComponent(recordUid)}`,
    );
    return data.item ?? null;
  } catch (e) {
    const status = (e as { response?: { status?: number } })?.response?.status;
    if (status === 404) return null;
    throw e;
  }
}

/** 删除本人单条（幂等：不存在也返回 deleted=false）。 */
export async function deleteMyClientBattleRecord(recordUid: string): Promise<boolean> {
  const { data } = await client.delete<{ deleted: boolean }>(
    `/battle-records/mine/${encodeURIComponent(recordUid)}`,
  );
  return data?.deleted === true;
}
