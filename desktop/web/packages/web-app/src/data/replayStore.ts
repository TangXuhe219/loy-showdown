/**
 * 对局回放数据层（ADR-143 · IndexedDB）
 *
 * 存什么：悬浮助手实战局**每回合末的影子帧**（引擎推演状态 + 协议真值覆盖 + 本回合行动行），
 * 供对局详情页用对战 UI 逐回合拖动回放。
 *
 * 为什么不放 `loy.battles.v1`（localStorage）：
 * - 对局列表每次 `loadBattleRecords()` 全量 parse，帧会让列表读取变重；
 * - localStorage 配额小（~5MB），放不下多局帧。
 * 本库因此独立成 IndexedDB（meta/frames 两 store），并按**占用空间上限**淘汰最旧局。
 *
 * 口径纪律（L1-019）：
 * - 帧里的 `my/opp` 是**影子**（引擎推演，结算前已按协议真值注入校准）；
 * - `truth` 只装协议实际观测到的值（HP / 能量 / 出战名），缺席 = 没有真值，不许猜；
 * - 回放只是 UI 派生缓存，不是第二真相源；长期事实仍归 `battle_ledger/v1`（未实施）。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-008（键集中）、L1-019（来源可区分）
 */
import type { StageSide } from '../types/battleStage';
import type { BattleTurnAction } from './battleRecordStore';

/** 协议真值覆盖（某侧）。缺席字段 = 该值只有影子来源。 */
export interface ReplayTruthSide {
  /** 协议出战名（空 = 未知）。 */
  activeName?: string;
  /** 精灵名 → 协议 HP/hpMax（0x132c 快照 / et=4 伤害观测 / 人工修正）。 */
  hpByName: Record<string, { hp: number; hpMax: number }>;
  /** 精灵名 → 协议能量终值（et=1 能量字段）。 */
  energyByName: Record<string, number>;
}

/** 单回合回放帧（回合末状态）。 */
export interface ReplayFrame {
  /** 协议回合号（收束口径，与 BattleRecord.turns / structuredActions 对齐）。 */
  turn: number;
  weather: string | null;
  weatherTurns: number;
  /** 我方影子状态（已按协议真值注入校准）。 */
  my: StageSide;
  /** 敌方影子状态。 */
  opp: StageSide;
  /** 协议真值覆盖（有观测才带；UI 据此标「真」）。 */
  truth: { my: ReplayTruthSide; opp: ReplayTruthSide };
  /** 本回合行动行（协议收束序）。 */
  actions: BattleTurnAction[];
  /**
   * 本回合结构化事件（ADR-334，2026-11-10 新增）。
   *
   * 为什么要存事件：伤害明细（`derivation`）挂在 **Damage 事件**上，只有状态和行动行
   * 是算不出明细的。回放要能展开「这一手怎么算的」，就必须把这些事件一起存下来。
   * 缺省（旧录制）⇒ 回放面板不显示明细入口，不前端重算（L1-019）。
   */
  events?: Array<Record<string, unknown>>;
  /**
   * 引擎事件 `player_id`（p1/p2）→ 侧别（ADR-373，2026-11-20 新增）。
   *
   * 回放没有在线 state 的 player_id 表；`resonance` 等只带 player_id 的事件需要它
   * 才能判侧。采集端在 `captureReplayFrame` 按 `home_side_idx` 写入；旧录制缺省
   * ⇒ 这类事件不出动作（不猜，L1-019）。
   */
  playerSides?: Record<string, 'my' | 'opp'>;
  shadow: {
    /** false = 该回合引擎未推进/无快照（UI 显示「无影子帧」，不伪造场面）。 */
    available: boolean;
    /** true = 引擎错位降级期采集（影子可能不可靠）。 */
    degraded?: boolean;
  };
}

/** 整局 AI 复盘分析（用户拍板：只有整局分析可保存；单回合分析即时不落库）。 */
export interface ReplayAnalysis {
  text: string;
  /** 提示词版本（replay-v1 起）。 */
  promptVersion: string;
  createdAt: number;
}

export interface ReplayMeta {
  battleId: string;
  schemaVersion: 1;
  endedAt: number;
  savedAt: number;
  updatedAt: number;
  frameCount: number;
  /** 帧 JSON 的 UTF-8 字节数（空间上限按此累计）。 */
  byteSize: number;
  analysis?: { wholeGame?: ReplayAnalysis };
}

export interface ReplayRecord extends ReplayMeta {
  frames: ReplayFrame[];
}

// ── 存储常量（集中管理，L1-008）──────────────────────────────────────────
const DB_NAME = 'loy_replay_v1';
const DB_VERSION = 1;
const META_STORE = 'meta';
const FRAMES_STORE = 'frames';
const CAP_KEY = 'loy.replayCapMb';
export const DEFAULT_REPLAY_CAP_MB = 50;
export const MIN_REPLAY_CAP_MB = 10;
export const MAX_REPLAY_CAP_MB = 2000;

const log = (message: string, detail?: unknown): void => {
  console.debug(`[replay-store] ${message}`, detail ?? '');
};

// ── IndexedDB 打开（隐私模式/不支持 → null，调用方按无回放降级）──────────────
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(META_STORE)) {
          const meta = db.createObjectStore(META_STORE, { keyPath: 'battleId' });
          meta.createIndex('endedAt', 'endedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(FRAMES_STORE)) {
          db.createObjectStore(FRAMES_STORE, { keyPath: 'battleId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        log('open failed', req.error);
        resolve(null);
      };
      req.onblocked = () => {
        log('open blocked（另一窗口占用升级）');
        resolve(null);
      };
    } catch (e) {
      log('open threw', e);
      resolve(null);
    }
  });
  return dbPromise;
}

function requestDone<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

// ── 空间上限设置 ─────────────────────────────────────────────────────────

/** 当前回放空间上限（MB）。非法/未设置 → 默认 50。 */
export function getReplayCapMb(): number {
  try {
    const raw = localStorage.getItem(CAP_KEY);
    const n = raw == null ? NaN : Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_REPLAY_CAP_MB;
    return Math.min(MAX_REPLAY_CAP_MB, Math.max(MIN_REPLAY_CAP_MB, Math.round(n)));
  } catch {
    return DEFAULT_REPLAY_CAP_MB;
  }
}

/** 设置空间上限（MB，钳制 10~2000）并立即按最旧淘汰。 */
export async function setReplayCapMb(mb: number): Promise<number> {
  const safe = Number.isFinite(mb) ? mb : DEFAULT_REPLAY_CAP_MB;
  const next = Math.min(MAX_REPLAY_CAP_MB, Math.max(MIN_REPLAY_CAP_MB, Math.round(safe)));
  try {
    localStorage.setItem(CAP_KEY, String(next));
  } catch (e) {
    log('写入上限失败（存储不可用）', e);
  }
  await pruneReplays(next);
  return next;
}

// ── 读写 ────────────────────────────────────────────────────────────────

function byteSizeOfFrames(frames: ReplayFrame[]): number {
  try {
    const json = JSON.stringify(frames);
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(json).byteLength : json.length;
  } catch {
    return 0;
  }
}

async function listMeta(db: IDBDatabase): Promise<ReplayMeta[]> {
  const tx = db.transaction(META_STORE, 'readonly');
  const store = tx.objectStore(META_STORE);
  return requestDone(store.getAll() as IDBRequest<ReplayMeta[]>);
}

async function deleteByIds(db: IDBDatabase, battleIds: string[]): Promise<void> {
  if (battleIds.length === 0) return;
  const tx = db.transaction([META_STORE, FRAMES_STORE], 'readwrite');
  const metaStore = tx.objectStore(META_STORE);
  const framesStore = tx.objectStore(FRAMES_STORE);
  for (const id of battleIds) {
    metaStore.delete(id);
    framesStore.delete(id);
  }
  await transactionDone(tx);
}

/**
 * 保存一局回放（覆盖同 battleId）。失败只返回 false（不影响对局记录，调用方留痕即可）。
 */
export async function saveReplay(params: {
  battleId: string;
  endedAt: number;
  frames: ReplayFrame[];
  analysis?: ReplayMeta['analysis'];
}): Promise<boolean> {
  const { battleId, endedAt } = params;
  const frames = [...params.frames].filter((f) => Number.isFinite(f.turn)).sort((a, b) => a.turn - b.turn);
  if (!battleId || frames.length === 0) return false;
  const db = await openDb();
  if (!db) return false;
  const now = Date.now();
  const meta: ReplayMeta = {
    battleId,
    schemaVersion: 1,
    endedAt,
    savedAt: now,
    updatedAt: now,
    frameCount: frames.length,
    byteSize: byteSizeOfFrames(frames),
    ...(params.analysis ? { analysis: params.analysis } : {}),
  };
  try {
    const tx = db.transaction([META_STORE, FRAMES_STORE], 'readwrite');
    tx.objectStore(META_STORE).put(meta);
    tx.objectStore(FRAMES_STORE).put({ battleId, frames });
    await transactionDone(tx);
  } catch (e) {
    log('保存失败', e);
    return false;
  }
  await pruneReplays();
  return true;
}

/** 读取一局回放（无 = null）。 */
export async function getReplay(battleId: string): Promise<ReplayRecord | null> {
  const db = await openDb();
  if (!db || !battleId) return null;
  try {
    const tx = db.transaction([META_STORE, FRAMES_STORE], 'readonly');
    const metaReq = tx.objectStore(META_STORE).get(battleId) as IDBRequest<ReplayMeta | undefined>;
    const framesReq = tx.objectStore(FRAMES_STORE).get(battleId) as IDBRequest<{ battleId: string; frames: ReplayFrame[] } | undefined>;
    const [meta, framesRec] = await Promise.all([requestDone(metaReq), requestDone(framesReq)]);
    if (!meta || !framesRec) return null;
    return { ...meta, frames: framesRec.frames ?? [] };
  } catch (e) {
    log('读取失败', e);
    return null;
  }
}

/**
 * 对局 id → 本机回放缓存候选键（云端记录 id 为纯数字；助手局本机键带 `gb_` / `floating_` 前缀）。
 * 例：`4036157875322623610` ↔ `gb_4036157875322623610` 互通（同一局不同视图的 id 形态）。
 */
export function replayLookupKeys(battleId: string): string[] {
  const raw = (battleId ?? '').trim();
  if (!raw) return [];
  const digits = raw.replace(/^(?:gb_|floating_)/, '');
  if (!/^\d+$/.test(digits)) return [raw];
  return [...new Set([raw, digits, `gb_${digits}`, `floating_${digits}`])];
}

/** 按任意形态 battleId 读取本机回放帧（云端纯数字 id 与助手局 `gb_<id>` 键互通；无 = null）。 */
export async function getReplayForBattle(battleId: string): Promise<ReplayRecord | null> {
  for (const key of replayLookupKeys(battleId)) {
    const rec = await getReplay(key).catch(() => null);
    if (rec && rec.frames.length > 0) return rec;
  }
  return null;
}

/** 删除一局回放。 */
export async function deleteReplay(battleId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await deleteByIds(db, [battleId]);
  } catch (e) {
    log('删除失败', e);
  }
}

/** 当前回放占用（字节 / 局数）。 */
export async function getReplayUsage(): Promise<{ bytes: number; count: number }> {
  const db = await openDb();
  if (!db) return { bytes: 0, count: 0 };
  try {
    const metas = await listMeta(db);
    return { bytes: metas.reduce((sum, m) => sum + (Number(m.byteSize) || 0), 0), count: metas.length };
  } catch (e) {
    log('统计失败', e);
    return { bytes: 0, count: 0 };
  }
}

/**
 * 按空间上限淘汰最旧局（至少保留最新一局：单局超上限时不删唯一记录，避免「存了等于没存」）。
 */
export async function pruneReplays(capMb: number = getReplayCapMb()): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const metas = await listMeta(db);
    const safeCap = Number.isFinite(capMb) ? capMb : getReplayCapMb();
    const capBytes = Math.max(MIN_REPLAY_CAP_MB, safeCap) * 1024 * 1024;
    let total = metas.reduce((sum, m) => sum + (Number(m.byteSize) || 0), 0);
    if (total <= capBytes) return;
    const oldestFirst = [...metas].sort((a, b) => a.endedAt - b.endedAt);
    const remove: string[] = [];
    for (const meta of oldestFirst) {
      if (total <= capBytes || metas.length - remove.length <= 1) break;
      remove.push(meta.battleId);
      total -= Number(meta.byteSize) || 0;
    }
    await deleteByIds(db, remove);
    if (remove.length > 0) log(`超过上限 ${capMb}MB，淘汰 ${remove.length} 局最旧回放`);
  } catch (e) {
    log('淘汰失败', e);
  }
}

/** 清空全部回放。 */
export async function clearReplays(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction([META_STORE, FRAMES_STORE], 'readwrite');
    tx.objectStore(META_STORE).clear();
    tx.objectStore(FRAMES_STORE).clear();
    await transactionDone(tx);
  } catch (e) {
    log('清空失败', e);
  }
}

/** 保存/覆盖整局分析（单回合分析不落库，ADR-136/ADR-143 §6）。 */
export async function saveReplayAnalysis(battleId: string, analysis: ReplayAnalysis): Promise<boolean> {
  const db = await openDb();
  if (!db || !battleId) return false;
  try {
    // 读与写分两个事务：避免 await 读请求后在同一事务里 put 触发 TransactionInactiveError。
    const readTx = db.transaction(META_STORE, 'readonly');
    const meta = await requestDone(
      readTx.objectStore(META_STORE).get(battleId) as IDBRequest<ReplayMeta | undefined>,
    );
    if (!meta) return false;
    const writeTx = db.transaction(META_STORE, 'readwrite');
    writeTx.objectStore(META_STORE).put({
      ...meta,
      updatedAt: Date.now(),
      analysis: { ...(meta.analysis ?? {}), wholeGame: analysis },
    });
    await transactionDone(writeTx);
    return true;
  } catch (e) {
    log('保存分析失败', e);
    return false;
  }
}
