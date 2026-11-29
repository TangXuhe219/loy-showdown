/**
 * 对局评分上报离线队列（AN，对齐 Flutter match_report_queue_service.dart 阶段 B）
 *
 * 消费两类上报（此前均为 fire-and-forget，失败即丢）：
 * - ai_local：本地 AI 对局评分（POST /match/report-ai-local，B1）
 * - room：在线对局零信任上报（POST /match/report，仅 room_id）
 *
 * 行为对齐（match_report_queue_service.dart）：
 * - enqueue 后立即尝试消费；失败按退避重试（30s × 2^(n-1)，上限 6h，最多 10 次 → 永久失败）
 * - 401：标当前任务永久失败 + 停止自动轮询（防后续任务连环 401 误标；
 *   重新登录后下一次 enqueue / 网络恢复事件会重启轮询，后续任务保持 pending）
 * - 400/403/404 等明确拒绝 → 永久失败（不无限重试）；网络/5xx/429 → 退避重试
 * - startAutoPoll：30s 定时轮询 + window online 即刻补传（模式对齐 core/battleUploader.ts）
 * - 永久失败条目保留 7 天后由轮询清理（completed 即时删除，无保留形态）
 * - localStorage 持久化，刷新/重启后队列恢复
 */
import { reportAiLocal, reportDraftMatch, reportMatch } from '../api/battle';
import { getAccessToken } from '../stores/authStore';
import i18n from '../i18n';

/** 本地 AI 对局评分上报参数（透传 reportAiLocal；纯 JSON 可持久化）。
 *  ADR-252：只上报**已判定**局（未判定无胜负可计，由调用方在入队前拦掉）。 */
export interface AiLocalReportPayload {
  battleUid: string;
  result: 'win' | 'loss';
  totalTurns: number;
  aiDifficulty: 'intermediate' | 'expert' | 'master';
  /** ADR-054：AI 对局来源（fallback 才计分；缺省 = explicit 不计分） */
  aiSource?: 'explicit' | 'fallback';
  playerTeamSpecJson?: string;
  opponentTeamSpecJson?: string;
  packFamilyId?: string;
  packVersion?: string;
}

/** ADR-113 选秀反制对局上报参数（透传 reportDraftMatch；纯 JSON 可持久化） */
export interface DraftReportPayload {
  battleUid: string;
  /** generate 下发的一次性令牌（服务端原子消费，重放 400 → 队列标永久失败） */
  draftToken: string;
  /** 小轴标识（素材链贯穿落库） */
  coreId: string;
  /** ADR-252：只上报已判定局（win/loss）。 */
  result: 'win' | 'loss';
  totalTurns: number;
  playerTeamSpecJson?: string;
  opponentTeamSpecJson?: string;
}

interface MatchReportTask {
  /** 幂等键：ai_local 用 battleUid（'local_' 前缀），room 用 `room_${roomId}`，draft 用 `draft_${battleUid}` */
  id: string;
  kind: 'ai_local' | 'room' | 'draft';
  roomId?: string;
  payload?: AiLocalReportPayload;
  /** draft 专用载荷（与 payload 字段互斥，序列化兼容） */
  draftPayload?: DraftReportPayload;
  /** pending（待消费/退避中）| permanent_failure（永久失败，保留 7 天供排查） */
  status: 'pending' | 'permanent_failure';
  retryCount: number;
  /** 下次可重试时间（ms；退避到期前轮询跳过） */
  nextRetryAtMs: number;
  lastError?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

const QUEUE_KEY = 'loy.matchReportQueue.v1';

/** 最大重试次数（达到后标 permanent_failure；对齐 maxRetries = 10） */
const MAX_RETRIES = 10;
/** 初始退避 30s（对齐 _initialBackoff） */
const INITIAL_BACKOFF_MS = 30_000;
/** 退避上限 6h（对齐 _maxBackoff） */
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
/** 自动轮询间隔 30s（对齐 _defaultPollInterval） */
const POLL_INTERVAL_MS = 30_000;
/** 永久失败条目保留时长 7 天（对齐 _defaultRetention / cleanupOldRecords） */
const FAILURE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// ── 队列读写（localStorage 持久化；坏数据静默清空重建） ──

function loadQueue(): MatchReportTask[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? (JSON.parse(raw) as MatchReportTask[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveQueue(tasks: MatchReportTask[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(tasks));
  } catch {
    // localStorage 配额满：静默丢弃（上报是尽力而为，不阻断对局收尾）。
  }
}

/** 计算第 retryCount 次失败的退避时长：30s × 2^(n-1)，上限 6h（对齐 _calculateBackoff） */
function backoffDelayMs(retryCount: number): number {
  const exp = Math.min(retryCount - 1, 20); // 防溢出：位移上限 20（已远超 6h）
  return Math.min(INITIAL_BACKOFF_MS * (1 << exp), MAX_BACKOFF_MS);
}

/** 错误三分法（对齐 ApiErrorKind）：认证失效 / 明确拒绝 / 可重试 */
function classifyReportError(e: unknown): 'auth' | 'permanent' | 'retryable' {
  const status = (e as { response?: { status?: number } })?.response?.status;
  if (status === 401) return 'auth';
  // 网络层失败（超时/断网，response 为空）与 5xx/429 → 可重试；其余 4xx → 明确拒绝
  if (status !== undefined && status < 500) return 'permanent';
  return 'retryable';
}

/** 上报单个任务；成功 resolve，失败 throw 由调用方分类。 */
async function reportTask(task: MatchReportTask): Promise<void> {
  if (task.kind === 'room') {
    await reportMatch(task.roomId ?? task.id.slice('room_'.length));
    return;
  }
  if (task.kind === 'draft') {
    if (task.draftPayload) await reportDraftMatch(task.draftPayload);
    return;
  }
  if (task.payload) await reportAiLocal(task.payload);
}

// ── 消费 ──

let processing = false;

/**
 * 消费队列中所有到期任务（fire-and-forget；入队/轮询/联网恢复时触发）。
 * 未登录时静默跳过（队列保留，登录后由下一次触发消费）。
 * 401 时中断本轮（后续任务保持 pending，等重新登录），并停止自动轮询。
 */
export async function processMatchReportQueue(): Promise<void> {
  if (processing) return;
  processing = true;
  try {
    // 401 authFailed 停轮询期间，登录态恢复（重新登录）即重启轮询（对齐 Provider 重建语义）
    if (stoppedByAuth) {
      if (getAccessToken()) {
        stoppedByAuth = false;
        startAutoPoll();
      } else {
        return; // 仍未登录：本轮跳过，任务保留
      }
    }

    const now = Date.now();
    const tasks = loadQueue();
    // 清理超期永久失败条目（对齐 cleanupOldRecords：7 天前终态记录删除）
    const kept = tasks.filter(
      (t) => t.status !== 'permanent_failure' || now - t.updatedAtMs < FAILURE_RETENTION_MS,
    );
    let changed = kept.length !== tasks.length;
    let interrupted = false;

    for (let i = 0; i < kept.length; i++) {
      const task = kept[i];
      if (task.status !== 'pending' || task.nextRetryAtMs > now) continue;
      if (!getAccessToken()) {
        // 未登录（登出中/会话被清）：跳过本轮，任务保留等登录后消费
        break;
      }
      try {
        await reportTask(task);
        // 成功（200，含服务端幂等 is_idempotent=true）→ 即时移除
        kept[i] = null as unknown as MatchReportTask;
        changed = true;
      } catch (e) {
        const kind = classifyReportError(e);
        const reason = (e as { message?: string })?.message ?? String(e);
        if (kind === 'auth') {
          // 401：标当前任务永久失败 + 中断（后续任务保持 pending）+ 停轮询
          // （对齐 _handlePermanentError authFailed 分支：AuthSessionManager 已清会话，
          //   防止后续 tick 连环 401 把其余任务误标永久失败；重新登录后恢复）
          kept[i] = { ...task, status: 'permanent_failure', retryCount: task.retryCount + 1, lastError: `[auth] ${reason}`, updatedAtMs: Date.now() };
          changed = true;
          interrupted = true;
          stoppedByAuth = true;
          stopAutoPoll();
          break;
        }
        if (kind === 'permanent') {
          kept[i] = { ...task, status: 'permanent_failure', lastError: reason, updatedAtMs: Date.now() };
          changed = true;
          continue;
        }
        // 可重试：退避递增；达上限标永久失败（对齐 _handleRetryableError）
        const retryCount = task.retryCount + 1;
        if (retryCount >= MAX_RETRIES) {
          kept[i] = { ...task, status: 'permanent_failure', retryCount, lastError: `${i18n.t('match_report_retry_limit', { count: MAX_RETRIES })}: ${reason}`, updatedAtMs: Date.now() };
        } else {
          kept[i] = { ...task, retryCount, nextRetryAtMs: Date.now() + backoffDelayMs(retryCount), lastError: reason, updatedAtMs: Date.now() };
        }
        changed = true;
      }
    }

    if (changed) saveQueue(kept.filter(Boolean));
    if (interrupted) return;
  } catch {
    // 队列消费任何异常仅静默（对齐 processAll 全 try-catch，不污染主流程）
  } finally {
    processing = false;
  }
}

// ── 轮询 ──

let autoPollTimer: ReturnType<typeof setInterval> | null = null;
let onlineListenerBound = false;
/** 401 authFailed 停轮询标志（重新登录后由下一次 process/enqueue 恢复） */
let stoppedByAuth = false;

/**
 * 启动 30s 定时轮询 + 网络恢复即刻补传（对齐 startAutoPoll；
 * 模式复用 core/battleUploader.ts 的 startAutoPoll 形态）。
 */
export function startAutoPoll(): void {
  if (typeof window === 'undefined') return; // SSR/测试环境不启动
  if (autoPollTimer) return;
  autoPollTimer = setInterval(() => {
    void processMatchReportQueue();
  }, POLL_INTERVAL_MS);
  if (!onlineListenerBound) {
    onlineListenerBound = true;
    // 断网期间积压的条目在网络恢复时即刻补传一轮（不等下一个 30s 周期）
    window.addEventListener('online', () => {
      void processMatchReportQueue();
    });
  }
}

/** 停止自动轮询（401 authFailed 时调用，对齐 stopAutoPoll）。 */
export function stopAutoPoll(): void {
  if (autoPollTimer) {
    clearInterval(autoPollTimer);
    autoPollTimer = null;
  }
}

// ── 入队 ──

/**
 * 对局上报入队（同 id 已有未清理任务则跳过，幂等）。
 * 入队后立即触发一轮消费（在线场景秒级上报，离线场景由轮询/联网恢复兜底）。
 */
export function enqueueMatchReport(
  task: Omit<MatchReportTask, 'status' | 'retryCount' | 'nextRetryAtMs' | 'createdAtMs' | 'updatedAtMs'>,
): void {
  const queue = loadQueue();
  if (queue.some((t) => t.id === task.id && t.status === 'pending')) return;
  const now = Date.now();
  queue.push({
    ...task,
    status: 'pending',
    retryCount: 0,
    nextRetryAtMs: now,
    createdAtMs: now,
    updatedAtMs: now,
  });
  saveQueue(queue);
  void processMatchReportQueue();
}

// 模块加载即启动（对齐 core/battleUploader.ts：App.tsx / LoginPage 等已 import 本模块链，
// 进程内生效一次；挂载不放 App.tsx——该文件为多会话热点非本会话所有权）。
startAutoPoll();
