/**
 * 全模式对局记录同步（ADR-296）——本机记录 → 云端 `client_battle_records`。
 *
 * 触发：`battleRecordStore.saveBattleRecord` 写盘成功后 best-effort 入队（fire-and-forget，
 * 绝不阻断对局落库）；失败进 localStorage 持久化队列，下次登录/联网/入队时补传。
 *
 * 纪律：
 * - **跳过 PVP 实战**（`assistant_sim`）——那类局走 `/pvp-battle-records`，避免双写；
 * - 只同步摘要（双方 6 槽的 name/form/slot/is_random），**不含逐回合**；
 * - `recordUid = record.id`（服务端 `(account_id, record_uid)` 幂等）；
 * - 未登录不入队（登录后由首次 `flush` 前的现有记录补传？——不补历史，只同步登录后的新局；
 *   历史本机记录由用户重新触发一次保存才会同步；见 ADR-296 §6）。
 *
 * ✅ 符合 L1-005（数据/服务层收口）、L1-013（网络 IO 收口 API 层）、L1-019（不发空/假数据）
 */
import { getAccessToken } from '../stores/authStore';
import { buildClientRecordPayload } from './battleHistory';
import type { BattleRecord } from '../data/battleRecordStore';
import {
  uploadClientBattleRecords,
  type ClientBattleRecord,
} from '../api/battleRecords';

const QUEUE_KEY = 'loy.client_records_queue_v1';
const MAX_QUEUE = 200;
const BATCH = 20;

function loadQueue(): ClientBattleRecord[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ClientBattleRecord[]) : [];
  } catch {
    return [];
  }
}

function saveQueue(items: ClientBattleRecord[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(items.slice(-MAX_QUEUE)));
  } catch {
    // 隐私模式/配额满：只影响补传，不影响对局落库
  }
}

let flushing = false;

/** 仅入队（同 uid 去重；不触发上传——批量回填时循环调用，最后统一 flush）。 */
function enqueuePayload(payload: ClientBattleRecord): void {
  const queue = loadQueue();
  if (queue.some((q) => q.recordUid === payload.recordUid)) return;
  queue.push(payload);
  saveQueue(queue);
}

/** 入队并尝试上传（同 uid 去重；未登录也入队，等登录后 flush）。 */
export function enqueueClientRecordSync(record: BattleRecord): void {
  const payload = buildClientRecordPayload(record);
  if (!payload) return;
  enqueuePayload(payload);
  void flushClientRecordSync();
}

/**
 * 消费队列（批量 ≤20）。
 *
 * 成功（含 duplicates/skipped）即从队列移除：`duplicates` = 已入库；`skipped` = 服务端
 * 判为非法/超限（确定性 4xx，重试无用，丢弃避免无限重试，L1-019 在日志侧留痕）。
 * 网络/5xx 失败保留队列，下次补传。
 */
export async function flushClientRecordSync(): Promise<void> {
  if (flushing) return;
  const token = getAccessToken();
  if (!token) return;
  const queue = loadQueue();
  if (queue.length === 0) return;
  flushing = true;
  try {
    const batch = queue.slice(0, BATCH);
    const res = await uploadClientBattleRecords(batch);
    // 已处理条目 = stored + duplicates + skipped；从队列移除这一批的 uid
    const handled = new Set(batch.slice(0, res.stored + res.duplicates + res.skipped).map((q) => q.recordUid));
    const rest = loadQueue().filter((q) => !handled.has(q.recordUid));
    saveQueue(rest);
  } catch {
    // 可重试错误：保留队列（不吞错误语义，但也不打断调用方）
  } finally {
    flushing = false;
  }
}

/**
 * ADR-296：一次性回填本机已有记录（升级前保存的局，之前从未同步过）。
 *
 * 幂等：标记按浏览器存档只做一次；每条的 `recordUid` 仍由服务端幂等兜底。
 * 失败（未登录）时队列保留，登录后由 `flush` 补传；标记已写不影响正确性
 *（重复入队被 `recordUid` 去重）。
 */
const BACKFILL_KEY = 'loy.client_records_backfill_v1';

export function backfillClientRecords(records: BattleRecord[]): void {
  try {
    if (localStorage.getItem(BACKFILL_KEY)) return;
  } catch {
    return; // 隐私模式：不做回填（新局仍会同步）
  }
  for (const record of records) {
    const payload = buildClientRecordPayload(record);
    if (payload) enqueuePayload(payload);
  }
  try {
    localStorage.setItem(BACKFILL_KEY, new Date().toISOString());
  } catch {
    // 标记写入失败 = 下次启动再回填一次（服务端幂等，无害）
  }
  void flushClientRecordSync();
}

/** App 启动/联网时补传（由调用方触发；无队列时零开销）。 */
export function startClientRecordSync(): void {
  if (typeof window === 'undefined') return;
  void flushClientRecordSync();
  window.addEventListener('online', () => {
    void flushClientRecordSync();
  });
}
