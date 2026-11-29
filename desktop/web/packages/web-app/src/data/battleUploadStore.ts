/**
 * 对局上传队列数据层（localStorage 持久化，ADR-027）
 *
 * 对局结束 → 入队（stats 行 + turns 块）→ 消费（battleUploader）：
 * - 未登录 / 未同意隐私政策 → 队列保留，登录/同意后由 processUploadQueue 消费
 * - 网络失败 → 保留待重试；400/403 永久失败 → 丢弃
 * - 幂等：battle_uid 稳定生成（同一对局重入队去重），服务端 (battle_uid, turn_no) 幂等
 *
 * ✅ 符合 L1-001（数据层独立）、L1-008（存储 key 集中）
 */
import type { StatsUploadEntry, TurnsUploadMeta, TurnUploadEntry } from '../api/analyticsUpload';

/** 待上传的逐回合对局（含元信息 + 全部回合行；消费时分块 ≤50 行 / ≤512KB） */
export interface PendingTurnsUpload {
  meta: TurnsUploadMeta;
  turns: TurnUploadEntry[];
}

const STATS_KEY = 'loy.upload.stats.v1';
const TURNS_KEY = 'loy.upload.turns.v1';
/** 队列容量上限（防 localStorage 无限膨胀；超出丢弃最旧） */
const MAX_STATS = 500;
const MAX_TURNS_BATTLES = 100;

/**
 * 滞留条目时间裁剪（AN，对齐 battle_upload_queue_service.dart:85-88 _failureRetention）：
 * 一直上传失败滞留队列的条目按对局结束时间保留 30 天，超期入队时裁掉。
 * Web 侧成功条目消费成功即移除，无 completed 7 天保留形态（等价更严）；
 * ended_at 缺失（旧数据）保守保留，仅靠数量上限兜底。
 */
const FAILURE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** ISO 时间串 → ms（缺失/坏值返回 undefined = 不参与时间裁剪） */
function endedAtMsOf(endedAt?: string): number | undefined {
  if (!endedAt) return undefined;
  const t = Date.parse(endedAt);
  return Number.isFinite(t) ? t : undefined;
}

/** 按时间戳裁掉超期条目 */
function pruneByAge<T>(entries: T[], tsOf: (e: T) => number | undefined): T[] {
  const now = Date.now();
  return entries.filter((e) => {
    const ts = tsOf(e);
    return ts === undefined || now - ts < FAILURE_RETENTION_MS;
  });
}

// ── battle_uid 生成（对齐 Flutter generateBattleUid 语义：内容哈希幂等键） ──

/** 轻量字符串哈希（FNV-1a，32 位 → 8 位 hex）。 */
function fnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 生成对局幂等键（battle_uid）。
 *
 * 输入含 playerId + 结束时间 + 双方队伍快照 + 结果 + 回合数（内容哈希）。
 * 同一局重跑生成相同键 → 服务端幂等去重；不同局时间戳不同 → 键不同。
 */
export function generateBattleUid(params: {
  playerId: string;
  endedAtMs: number;
  myTeamJson: string;
  opponentTeamJson?: string;
  result: string;
  totalTurns: number;
}): string {
  const { playerId, endedAtMs, myTeamJson, opponentTeamJson, result, totalTurns } = params;
  const hash = fnv1a(
    `${playerId}|${endedAtMs}|${myTeamJson}|${opponentTeamJson ?? ''}|${result}|${totalTurns}`,
  );
  return `web_${playerId}_${endedAtMs}_${hash}`;
}

// ── 队列读写 ──

function loadJson<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T[]) : [];
  } catch {
    return [];
  }
}

function saveJson<T>(key: string, entries: T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(entries));
  } catch {
    // localStorage 配额满：丢弃最旧一半再写（极端兜底，避免抛错阻塞对局结算）。
    try {
      localStorage.setItem(key, JSON.stringify(entries.slice(Math.floor(entries.length / 2))));
    } catch {
      // 仍失败则静默丢弃（上传是尽力而为，不阻断主流程）。
    }
  }
}

export function loadStatsQueue(): StatsUploadEntry[] {
  return loadJson<StatsUploadEntry>(STATS_KEY);
}

export function loadTurnsQueue(): PendingTurnsUpload[] {
  return loadJson<PendingTurnsUpload>(TURNS_KEY);
}

/** 入队 stats 行（同 battle_uid 去重）。 */
export function enqueueStatsUpload(entry: StatsUploadEntry): void {
  const queue = pruneByAge(loadStatsQueue(), (e) => endedAtMsOf(e.ended_at)).filter(
    (e) => e.battle_uid !== entry.battle_uid,
  );
  queue.push(entry);
  saveJson(STATS_KEY, queue.slice(-MAX_STATS));
}

/** 入队逐回合对局（同 battle_uid 覆盖重入）。 */
export function enqueueTurnsUpload(meta: TurnsUploadMeta, turns: TurnUploadEntry[]): void {
  if (turns.length === 0) return;
  const queue = pruneByAge(loadTurnsQueue(), (e) => endedAtMsOf(e.meta.ended_at)).filter(
    (e) => e.meta.battle_uid !== meta.battle_uid,
  );
  queue.push({ meta, turns });
  saveJson(TURNS_KEY, queue.slice(-MAX_TURNS_BATTLES));
}

/** 消费成功后移除（stats 按 battle_uid）。 */
export function removeStatsUploads(battleUids: string[]): void {
  const removed = new Set(battleUids);
  saveJson(STATS_KEY, loadStatsQueue().filter((e) => !removed.has(e.battle_uid)));
}

/** 消费成功后移除（turns 按 battle_uid）。 */
export function removeTurnsUploads(battleUids: string[]): void {
  const removed = new Set(battleUids);
  saveJson(TURNS_KEY, loadTurnsQueue().filter((e) => !removed.has(e.meta.battle_uid)));
}
