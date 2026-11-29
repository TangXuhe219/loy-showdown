/**
 * 对局上传队列处理器（ADR-027）
 *
 * 消费 battleUploadStore 队列：
 * - 前置条件：已登录 + 已同意隐私政策（服务端 403 为最终闸门）
 * - stats：批量 ≤50 条/请求
 * - turns：按对局分块（≤50 行 / ≤512KB）逐块上传，(battle_uid, turn_no) 服务端幂等
 * - 错误三分法：400/403 → 永久失败丢弃；网络/5xx/超时 → 保留待重试
 *
 * ✅ 符合 L1-005（上传逻辑在服务层，UI 经入队函数触发）、L1-013（网络 IO 收敛 API 层）
 */
import { uploadStats, uploadTurns, type StatsUploadEntry, type TurnUploadEntry, type TurnsUploadMeta } from '../api/analyticsUpload';
import { getAccessToken } from '../stores/authStore';
import { usePrivacyConsentStore } from '../stores/privacyConsentStore';
import {
  enqueueStatsUpload,
  enqueueTurnsUpload,
  loadStatsQueue,
  loadTurnsQueue,
  removeStatsUploads,
  removeTurnsUploads,
} from '../data/battleUploadStore';

/** 单次 turns 请求行数上限（对齐服务端 /analytics/turns ≤50）。 */
const MAX_TURNS_PER_REQUEST = 50;
/** 单次 turns 请求体积阈值（对齐 Flutter 512KB 分块）。 */
const MAX_TURNS_BYTES = 512 * 1024;

/** 并发处理锁（防止多入口同时消费重复上传）。 */
let processing = false;

/** 是否为可重试错误（网络/5xx/超时 → 保留队列；400/403/4xx → 永久丢弃）。 */
function isRetryableError(e: unknown): boolean {
  const status = (e as { response?: { status?: number } })?.response?.status;
  if (status === undefined) return true; // 网络错误/超时
  return status >= 500;
}

/** 判定 403（未同意隐私政策，服务端强制兜底）。 */
function isConsentDenied(e: unknown): boolean {
  return (e as { response?: { status?: number } })?.response?.status === 403;
}

/**
 * 将逐回合对局按（行数 ≤50 & 体积 ≤512KB）分块。
 * 分块边界按行切（turn_no 顺序无关，服务端 upsert 幂等）。
 */
function chunkTurns(turns: TurnUploadEntry[]): TurnUploadEntry[][] {
  const chunks: TurnUploadEntry[][] = [];
  let current: TurnUploadEntry[] = [];
  let currentBytes = 0;
  for (const t of turns) {
    const bytes = JSON.stringify(t).length + 2; // 粗估单行体积
    if (current.length >= MAX_TURNS_PER_REQUEST || (currentBytes > 0 && currentBytes + bytes > MAX_TURNS_BYTES)) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(t);
    currentBytes += bytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** 上传单个 stats 条目（成功后由调用方批量移除）。 */
async function uploadStatsEntry(entry: StatsUploadEntry): Promise<'ok' | 'drop' | 'keep'> {
  try {
    await uploadStats([entry]);
    return 'ok';
  } catch (e) {
    if (isConsentDenied(e)) return 'drop'; // 撤回同意：丢弃（服务端不再接收）
    return isRetryableError(e) ? 'keep' : 'drop';
  }
}

/** 上传单个逐回合对局（分块；任一块永久失败则整局丢弃）。 */
async function uploadTurnsBattle(meta: TurnsUploadMeta, turns: TurnUploadEntry[]): Promise<'ok' | 'drop' | 'keep'> {
  for (const chunk of chunkTurns(turns)) {
    try {
      await uploadTurns(meta, chunk);
    } catch (e) {
      if (isConsentDenied(e)) return 'drop';
      return isRetryableError(e) ? 'keep' : 'drop';
    }
  }
  return 'ok';
}

/**
 * 消费上传队列（fire-and-forget；入队后与登录/同意状态变化后调用）。
 * 任一条件不满足（未登录/未同意）→ 静默跳过，队列保留待后续消费。
 */
export async function processUploadQueue(): Promise<void> {
  if (processing) return;
  processing = true;
  try {
    // 未登录：无鉴权凭证，跳过（登录后由 auth 恢复流程再次触发）。
    if (!getAccessToken()) return;

    // 未同意隐私政策：跳过（本地缓存为兜底展示，服务端 403 才是最终闸门）。
    const consent = usePrivacyConsentStore.getState();
    if (!consent.consented) return;

    // ── stats 队列（批量 ≤50） ──
    const statsQueue = loadStatsQueue();
    if (statsQueue.length > 0) {
      const succeeded: string[] = [];
      const dropped: string[] = [];
      const kept: StatsUploadEntry[] = [];
      const batch = statsQueue.slice(0, 50);
      for (const entry of batch) {
        const status = await uploadStatsEntry(entry);
        if (status === 'ok') succeeded.push(entry.battle_uid);
        else if (status === 'drop') dropped.push(entry.battle_uid);
        else kept.push(entry);
      }
      if (succeeded.length > 0) removeStatsUploads(succeeded);
      // dropped 直接从队列移除（避免 403/400 反复重试）：
      if (dropped.length > 0) removeStatsUploads(dropped);
    }

    // ── turns 队列（逐对局分块） ──
    const turnsQueue = loadTurnsQueue();
    if (turnsQueue.length > 0) {
      const succeeded: string[] = [];
      const dropped: string[] = [];
      for (const item of turnsQueue) {
        const status = await uploadTurnsBattle(item.meta, item.turns);
        if (status === 'ok') succeeded.push(item.meta.battle_uid);
        else if (status === 'drop') dropped.push(item.meta.battle_uid);
        // 'keep'：网络问题保留，下次再试
      }
      if (succeeded.length > 0) removeTurnsUploads(succeeded);
      if (dropped.length > 0) removeTurnsUploads(dropped);
    }
  } finally {
    processing = false;
  }
}

/** 对局结束入队（stats 行 + turns 对局）并触发消费。 */
export function enqueueBattleUpload(params: {
  statsEntry?: StatsUploadEntry;
  turns?: { meta: TurnsUploadMeta; turns: TurnUploadEntry[] };
}): void {
  if (params.statsEntry) enqueueStatsUpload(params.statsEntry);
  if (params.turns) enqueueTurnsUpload(params.turns.meta, params.turns.turns);
  void processUploadQueue();
}

/** 自动轮询间隔（对齐参考端 battle_upload_queue_service.dart startAutoPoll 默认 30s）。 */
const AUTO_POLL_INTERVAL_MS = 30_000;

let autoPollTimer: ReturnType<typeof setInterval> | null = null;
let onlineListenerBound = false;

/**
 * 启动 30s 定时轮询 + 网络恢复即刻补传（对齐参考端 BattleUploadQueueService.startAutoPoll）。
 * 入队时与登录后各触发一次不足以兜底：失败重试条目（网络/5xx keep）依赖后续周期消费，
 * 未登录条目也由轮询在登录态恢复后自动消费（processUploadQueue 内部自检登录/同意态，
 * 不满足即静默跳过，空队列开销为一次 localStorage 读取）。
 */
export function startAutoPoll(): void {
  if (typeof window === 'undefined') return; // SSR/测试环境不启动
  if (autoPollTimer) return;
  autoPollTimer = setInterval(() => {
    void processUploadQueue();
  }, AUTO_POLL_INTERVAL_MS);
  if (!onlineListenerBound) {
    onlineListenerBound = true;
    // 断网期间积压的条目在网络恢复时即刻补传一轮（不等下一个 30s 周期）
    window.addEventListener('online', () => {
      void processUploadQueue();
    });
  }
}

// 模块加载即启动（App.tsx / LoginPage 等已 import 本模块，进程内生效一次）。
// 挂载不放 App.tsx：该文件为多会话热点非本会话所有权，副作用收敛在模块内。
startAutoPoll();
