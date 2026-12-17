/**
 * 对局总结（结构化复盘剧本 `battle_review/v1`）本机存储（ADR-493 · P2）
 *
 * 为什么独立于 replayStore（IndexedDB）：
 * - 每局复盘体积小（KB 级）、需在对局详情页/分享卡里随手可取，不要求存在影子帧；
 * - 无回放帧的对局（旧记录/本地引擎局）也能保存与回放已生成的对局总结；
 * - 与 `battleRecordStore` 同用 localStorage + 数量上限（最近 100 局，按保存时间淘汰）。
 *
 * 2026-12-16 实机修复（存储配额降级）：
 * - 实机用户 localStorage 被对局记录（`loy.battles.v1` 含逐回合全文，100 局可达 ~4.7MB）
 *   占满后 `setItem` 抛 QuotaExceededError，对局总结写入恒失败（提示「本机存储不可用」）。
 * - 现在：优先写 localStorage（保持旧数据/旧版本兼容）；写入失败或被拒时自动降级到
 *   IndexedDB（`loy_battle_summaries_v1/summaries`，容量远大于 localStorage）；读取时
 *   合并两边并按 savedAt 取新；两侧各自维持最近 100 局上限。
 * - 读取方改用异步 `loadBattleSummary`（IndexedDB 无同步读）；`getBattleSummary` 保留为
 *   同步读 localStorage/内存缓存的兼容读口。
 *
 * 口径：
 * - 只存校验通过的 `BattleReview`（LLM 推断产物，**非真值**）；
 * - 读取失败/损坏 → 返回 undefined（UI 按未生成处理，不猜不伪造）；
 * - 不含账号/密钥；review.generator 仅保留 provider/model/profile_id/approx_tokens。
 *
 * ✅ 符合 L1-003（数据层纯读写）、L1-019（损坏不伪造）、L1-008（键集中）
 */
import type { BattleReview } from '../core/battleReview';
import { safeStorage } from '../utils/safeStorage';

export const BATTLE_SUMMARY_STORE_KEY = 'loy.battle_summaries.v1';
/** IndexedDB 降级库（localStorage 配额满时使用；独立库避免影响 replayStore 升级）。 */
const IDB_NAME = 'loy_battle_summaries_v1';
const IDB_VERSION = 1;
const IDB_STORE = 'summaries';
export const BATTLE_SUMMARY_MAX_ENTRIES = 100;
/** 本机对局总结更新事件（Host 保存成功后广播；详情/回放组件据此刷新）。 */
export const BATTLE_SUMMARY_UPDATED_EVENT = 'loy:battle-summary-updated';

export interface BattleSummaryRecord {
  schema: 'battle_summary_store/v1';
  battleId: string;
  review: BattleReview;
  savedAt: number;
}

type StoreShape = Record<string, BattleSummaryRecord>;

/** 进程内缓存（IndexedDB 异步读回后供同步 getBattleSummary 使用）。 */
let memoryCache: StoreShape = {};

function isRecord(v: unknown): v is BattleSummaryRecord {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  if (o.schema !== 'battle_summary_store/v1') return false;
  if (typeof o.battleId !== 'string' || o.battleId === '') return false;
  if (typeof o.savedAt !== 'number' || !Number.isFinite(o.savedAt)) return false;
  if (typeof o.review !== 'object' || o.review === null) return false;
  return (o.review as Record<string, unknown>).schema === 'battle_review/v1';
}

function parseStore(raw: string | null): StoreShape {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: StoreShape = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isRecord(value)) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function loadLocal(): StoreShape {
  return parseStore(safeStorage.getItem(BATTLE_SUMMARY_STORE_KEY));
}

/** 写 localStorage；配额满/隐私模式/存储不可用 → false（调用方降级 IndexedDB）。 */
function writeLocal(all: StoreShape): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(BATTLE_SUMMARY_STORE_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

function capStore(all: StoreShape): StoreShape {
  const entries = Object.values(all).sort((a, b) => b.savedAt - a.savedAt);
  const next: StoreShape = {};
  for (const r of entries.slice(0, BATTLE_SUMMARY_MAX_ENTRIES)) next[r.battleId] = r;
  return next;
}

// ── IndexedDB 降级后端（localStorage 配额满时使用）──────────────────────────

let idbPromise: Promise<IDBDatabase | null> | null = null;

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (idbPromise) return idbPromise;
  idbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'battleId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbPromise;
}

function requestDone<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

async function idbGetAll(): Promise<StoreShape> {
  const db = await openIdb();
  if (!db) return {};
  try {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const rows = await requestDone(tx.objectStore(IDB_STORE).getAll() as IDBRequest<unknown[]>);
    const out: StoreShape = {};
    for (const row of rows ?? []) {
      if (isRecord(row)) out[row.battleId] = row;
    }
    return out;
  } catch {
    return {};
  }
}

async function idbGet(battleId: string): Promise<BattleSummaryRecord | undefined> {
  const db = await openIdb();
  if (!db) return undefined;
  try {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const row = await requestDone(tx.objectStore(IDB_STORE).get(battleId) as IDBRequest<unknown>);
    return isRecord(row) ? row : undefined;
  } catch {
    return undefined;
  }
}

/** 写入 IndexedDB 并按 savedAt 维持 ≤100 局（返回是否写入成功）。 */
async function idbPut(rec: BattleSummaryRecord): Promise<boolean> {
  const db = await openIdb();
  if (!db) return false;
  try {
    const existing = await idbGetAll();
    const merged = capStore({ ...existing, [rec.battleId]: rec });
    const evicted = Object.keys(existing).filter((id) => !(id in merged));
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    for (const id of evicted) store.delete(id);
    for (const row of Object.values(merged)) store.put(row);
    await txDone(tx);
    return true;
  } catch {
    return false;
  }
}

async function idbDelete(battleId: string): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(battleId);
    await txDone(tx);
  } catch {
    /* 降级路径失败不影响主流程 */
  }
}

async function idbClear(): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).clear();
    await txDone(tx);
  } catch {
    /* 降级路径失败不影响主流程 */
  }
}

// ── 对外 API ────────────────────────────────────────────────────────────────

/**
 * 同步读取（仅 localStorage + 已加载的内存缓存；兼容旧调用/单测）。
 * 需要读到 IndexedDB 降级数据时用 `loadBattleSummary`。
 */
export function getBattleSummary(battleId: string | null | undefined): BattleSummaryRecord | undefined {
  if (!battleId) return undefined;
  return memoryCache[battleId] ?? loadLocal()[battleId];
}

/** 异步读取一局已保存的对局总结（localStorage 优先，其次 IndexedDB 降级库；取较新）。 */
export async function loadBattleSummary(
  battleId: string | null | undefined,
): Promise<BattleSummaryRecord | undefined> {
  if (!battleId) return undefined;
  const local = loadLocal()[battleId];
  let remote: BattleSummaryRecord | undefined;
  try {
    remote = await idbGet(battleId);
  } catch {
    remote = undefined;
  }
  const rec = local && remote ? (remote.savedAt > local.savedAt ? remote : local) : (local ?? remote);
  if (rec) memoryCache[battleId] = rec;
  return rec;
}

/**
 * 保存/覆盖一局对局总结（超出上限按 savedAt 淘汰最旧）。
 * localStorage 写入成功即返回 true；配额满/不可用时自动降级写 IndexedDB。
 * 两处均失败返回 false（调用方提示保存失败，不伪报成功）。
 */
export async function saveBattleSummary(battleId: string, review: BattleReview): Promise<boolean> {
  if (!battleId) return false;
  const rec: BattleSummaryRecord = {
    schema: 'battle_summary_store/v1',
    battleId,
    review,
    savedAt: Date.now(),
  };
  const localAll = loadLocal();
  const next = capStore({ ...localAll, [battleId]: rec });
  if (writeLocal(next)) {
    memoryCache[battleId] = rec;
    return true;
  }
  // localStorage 配额满 / 不可用 → IndexedDB 降级（老数据仍在 localStorage，读取时合并）
  const saved = await idbPut(rec);
  if (saved) memoryCache[battleId] = rec;
  return saved;
}

/** 删除一局对局总结（localStorage 与 IndexedDB 同时清）。 */
export async function deleteBattleSummary(battleId: string): Promise<void> {
  if (!battleId) return;
  delete memoryCache[battleId];
  const localAll = loadLocal();
  if (battleId in localAll) {
    delete localAll[battleId];
    writeLocal(localAll);
  }
  await idbDelete(battleId);
}

/** 清空全部本机对局总结（两侧）。 */
export async function clearBattleSummaries(): Promise<void> {
  memoryCache = {};
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(BATTLE_SUMMARY_STORE_KEY);
  } catch {
    /* 存储不可用：忽略 */
  }
  await idbClear();
}
