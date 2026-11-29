/**
 * PVP 对局记录持久化重试队列（ADR-177 P0 最小版，2026-10-22）。
 *
 * 为什么存在：ADR-091 的事实源 `pvp_battle_records` 只能在**成功上传**后成为事实；
 * 原 `createPvpRecordUploader` 失败即返回 `failed`、本会话不再重试 ⇒ webview 崩溃 /
 * 未登录 / 断网那一下，这局永久丢失（不可回填）。本队列把失败记录落本地，启动 /
 * 下局结算 / 定时 / 网络恢复时补发；服务端 `UNIQUE(account_id, battle_id)` 幂等，
 * 重传安全。
 *
 * 分层：纯逻辑 + 注入式 storage/post/now/log（L2-004 可脱离平台单测）。
 * 桌面端在 `assistantAutoPoller` 以 localStorage 实现接线；Web 端不使用（无该上报）。
 *
 * 丢弃纪律：只有确定性 4xx（400/413/422）才丢弃并留痕；401/403/408/429/5xx/网络错误
 * 一律保留重试（L1-019：不静默丢数据）。
 */

import type { PvpBattleRecord } from './pvpRecords';

/** 队列条目（落盘形状；record 与服务端上报契约同形）。 */
export interface PvpUploadQueueEntry {
  record: PvpBattleRecord;
  queuedAt: string;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: string | null;
}

/** 持久化面（桌面 = localStorage；测试 = 内存 Map）。 */
export interface PvpUploadQueueStorage {
  load(): PvpUploadQueueEntry[];
  save(entries: PvpUploadQueueEntry[]): void;
}

export interface PvpUploadQueueDeps {
  /** 单次上传；true = 已入库，false = 服务端幂等命中（也视为已处理）。 */
  post(record: PvpBattleRecord): Promise<boolean>;
  storage: PvpUploadQueueStorage;
  now(): string;
  log?(message: string): void;
  /** 队列条数上限（默认 500；按最旧丢弃并留痕）。 */
  maxEntries?: number;
  /** 序列化字节上限（默认 ~3.5MB，给 localStorage 留余量；按最旧丢弃）。 */
  maxBytes?: number;
  /**
   * 有异常轮次的观测回调（ADR-203 D8）：本轮 `failed > 0` 或 `dropped > 0` 时调用。
   * 实现方（桌面端）据此上报 `upload_queue` 埋点；**不注入则完全无副作用**（保持本模块纯逻辑）。
   */
  onFlush?(result: PvpQueueFlushResult): void;
}

export interface PvpQueueFlushResult {
  uploaded: number;
  duplicate: number;
  dropped: number;
  failed: number;
  pending: number;
}

export interface PvpQueueStats {
  pending: number;
  lastError: string | null;
  lastSuccessAt: string | null;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_BYTES = 3_500_000;
export const PVP_UPLOAD_QUEUE_STORAGE_KEY = 'loy_pvp_upload_queue_v1';

function errorStatus(e: unknown): number | null {
  const status = (e as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === 'number' && Number.isFinite(status) ? status : null;
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e ?? 'unknown');
}

/**
 * 确定性失败（重试也不会成功）：400 形状/字段非法、413 超限、422 语义非法。
 * 401（登录失效）/403（隐私未同意）/408/429 保留——用户登录或同意后可成功。
 */
function isPermanentFailure(status: number | null): boolean {
  return status !== null && status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 408 && status !== 429;
}

function sanitize(entries: unknown): PvpUploadQueueEntry[] {
  if (!Array.isArray(entries)) return [];
  const out: PvpUploadQueueEntry[] = [];
  const seen = new Set<string>();
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Partial<PvpUploadQueueEntry>;
    const record = e.record as PvpBattleRecord | undefined;
    if (!record || record.realPvp !== true || typeof record.battleId !== 'string' || !record.battleId) continue;
    if (seen.has(record.battleId)) continue;
    seen.add(record.battleId);
    out.push({
      record,
      queuedAt: typeof e.queuedAt === 'string' ? e.queuedAt : '',
      attempts: typeof e.attempts === 'number' && e.attempts >= 0 ? e.attempts : 0,
      lastError: typeof e.lastError === 'string' ? e.lastError : null,
      lastAttemptAt: typeof e.lastAttemptAt === 'string' ? e.lastAttemptAt : null,
    });
  }
  return out;
}

export function createPvpUploadQueue(deps: PvpUploadQueueDeps): {
  enqueue: (record: PvpBattleRecord) => boolean;
  flush: () => Promise<PvpQueueFlushResult>;
  stats: () => PvpQueueStats;
  start: (opts?: { intervalMs?: number }) => () => void;
} {
  const maxEntries = Math.max(1, deps.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const maxBytes = Math.max(1024, deps.maxBytes ?? DEFAULT_MAX_BYTES);
  let entries: PvpUploadQueueEntry[] = [];
  let lastError: string | null = null;
  let lastSuccessAt: string | null = null;
  let flushing: Promise<PvpQueueFlushResult> | null = null;

  try {
    entries = sanitize(deps.storage.load());
  } catch (e) {
    lastError = `读取队列失败：${errorMessage(e)}`;
    deps.log?.(lastError);
    entries = [];
  }

  /** 落盘 + 容量裁剪（裁剪按最旧丢弃；持久化失败保留内存态并留痕）。 */
  function persist(): void {
    let size = 0;
    try {
      size = JSON.stringify(entries).length;
    } catch (e) {
      lastError = `序列化队列失败：${errorMessage(e)}`;
      deps.log?.(lastError);
      return;
    }
    let dropped = 0;
    while (entries.length > 0 && (entries.length > maxEntries || size > maxBytes)) {
      const [oldest, ...rest] = entries;
      entries = rest;
      dropped += 1;
      size = JSON.stringify(entries).length;
      if (oldest) {
        deps.log?.(
          `队列超限丢弃最旧一局：battleId=${oldest.record.battleId} attempts=${oldest.attempts} 原因=${oldest.lastError ?? '-'}`,
        );
      }
    }
    if (dropped > 0) {
      deps.log?.(`队列容量裁剪：丢弃 ${dropped} 局（上限 ${maxEntries} 条 / ${maxBytes} 字节）`);
    }
    try {
      deps.storage.save(entries);
    } catch (e) {
      lastError = `写入队列失败（保留内存态）：${errorMessage(e)}`;
      deps.log?.(lastError);
    }
  }

  function enqueue(record: PvpBattleRecord): boolean {
    if (!record || record.realPvp !== true || typeof record.battleId !== 'string' || !record.battleId) {
      deps.log?.('拒绝入队：非 PVP 局 / battleId 缺失');
      return false;
    }
    const existing = entries.find((e) => e.record.battleId === record.battleId);
    if (existing) {
      existing.record = record;
      deps.log?.(`同局已在队列，更新载荷：battleId=${record.battleId}`);
    } else {
      entries.push({
        record,
        queuedAt: deps.now(),
        attempts: 0,
        lastError: null,
        lastAttemptAt: null,
      });
      deps.log?.(`入队：battleId=${record.battleId} 待重试=${entries.length}`);
    }
    persist();
    return true;
  }

  async function flush(): Promise<PvpQueueFlushResult> {
    if (flushing) return flushing;
    // 不在 flush 前重读 storage：写入失败时内存态是唯一副本，重读会把它覆盖掉。
    // 主窗是唯一写者（overlay 不 start 队列），跨实例并发不在承诺面内。
    flushing = (async (): Promise<PvpQueueFlushResult> => {
      // 快照处理：await 期间可能又有新局 enqueue（进 `entries`），收尾时必须保留，
      // 不能用 remaining 直接覆盖（否则结算瞬间新入队的记录被吞）。
      const snapshot = entries.slice();
      const currentById = new Map(entries.map((e) => [e.record.battleId, e]));
      let uploaded = 0;
      let duplicate = 0;
      let dropped = 0;
      let failed = 0;
      const remaining: PvpUploadQueueEntry[] = [];
      for (const entry of snapshot) {
        try {
          const stored = await deps.post(entry.record);
          if (stored) {
            uploaded += 1;
          } else {
            duplicate += 1;
          }
          lastSuccessAt = deps.now();
          lastError = null;
        } catch (e) {
          const status = errorStatus(e);
          const message = errorMessage(e);
          lastError = message;
          if (isPermanentFailure(status)) {
            dropped += 1;
            deps.log?.(`丢弃（HTTP ${status}）：battleId=${entry.record.battleId} ${message}`);
          } else {
            failed += 1;
            // 若同一局在 flush 期间被更新（例如后到的 rankVision），以最新载荷为准。
            const latest = currentById.get(entry.record.battleId) ?? entry;
            remaining.push({
              ...latest,
              attempts: latest.attempts + 1,
              lastError: message,
              lastAttemptAt: deps.now(),
            });
          }
        }
      }
      const processed = new Set(snapshot.map((e) => e.record.battleId));
      const addedDuringFlush = entries.filter((e) => !processed.has(e.record.battleId));
      entries = [...remaining, ...addedDuringFlush];
      persist();
      const result: PvpQueueFlushResult = {
        uploaded,
        duplicate,
        dropped,
        failed,
        pending: entries.length,
      };
      // ADR-203 D8：把本轮结果交给注入方（桌面端据此上报 `upload_queue` 埋点）。
      // 仅异常轮次回调（失败/丢弃）——正常补发不回调，避免把「一局都没丢」写成事件。
      if (dropped > 0 || failed > 0) {
        try {
          deps.onFlush?.(result);
        } catch {
          /* 观测回调失败不影响队列本体（禁止因埋点抛错而丢数据） */
        }
      }
      if (uploaded + duplicate + dropped + failed > 0) {
        deps.log?.(
          `补发完成：成功 ${uploaded} / 幂等命中 ${duplicate} / 丢弃 ${dropped} / 待重试 ${failed} / 剩余 ${entries.length}`,
        );
      }
      return result;
    })().finally(() => {
      flushing = null;
    });
    return flushing;
  }

  function stats(): PvpQueueStats {
    return { pending: entries.length, lastError, lastSuccessAt };
  }

  function start(opts?: { intervalMs?: number }): () => void {
    const intervalMs = Math.max(30_000, opts?.intervalMs ?? 5 * 60 * 1000);
    void flush();
    const timer = setInterval(() => {
      void flush();
    }, intervalMs);
    const onOnline = (): void => {
      deps.log?.('网络恢复，触发补发');
      void flush();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }
    return () => {
      clearInterval(timer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
    };
  }

  return { enqueue, flush, stats, start };
}

/** localStorage 实现（桌面主窗；不可用时 load 返回空、save 抛错由队列留痕并保留内存态）。 */
export function createLocalStoragePvpQueueStorage(
  key = PVP_UPLOAD_QUEUE_STORAGE_KEY,
): PvpUploadQueueStorage {
  return {
    load(): PvpUploadQueueEntry[] {
      try {
        const raw = globalThis.localStorage?.getItem(key);
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as PvpUploadQueueEntry[]) : [];
      } catch {
        return [];
      }
    },
    save(entries: PvpUploadQueueEntry[]): void {
      globalThis.localStorage?.setItem(key, JSON.stringify(entries));
    },
  };
}
