/**
 * 运营埋点编排层（ADR-048 AD-2/AD-3/AD-4/AD-5，波次 2 W-1）
 *
 * 职责：会话切分 → 事件入队 → 批量上报（退避重试）→ 页面浏览自动埋点。
 * 纯逻辑与本地队列在 `data/eventQueueStore.ts`（便于 node --test 导入）；本文件含网络依赖。
 *
 * 对齐既有模式（模板 = `service/matchReportQueue.ts` / `core/battleUploader.ts`）：
 * - 队列消费：网络/5xx 退避重试（30s × 2^(n-1)，上限 6h），4xx 丢弃，401 停轮询
 * - 30s 定时轮询 + `online` 事件即刻补传
 * - **模块加载即自启动**（副作用收敛在模块内，不入 App.tsx——web-app 与 desktop-app 各有一份
 *   App.tsx，放模块内一次覆盖两端）
 *
 * AD-5 隐私边界（**客户端侧判断**）：未同意隐私政策时事件只入本地队列、不上报；
 * 同意后由 `privacyConsentStore.setConsent` 触发的一轮消费补发（ADR-048 §六 Q1 裁定：**不补传**
 * 未同意期间的历史事件——该窗口由 `consent_epoch` 起算，见下）。
 *
 * ✅ 符合 L1-011（页面事件节流，不进高频回调）、L1-014（状态经容器取数）、
 *    L1-016（事件名/契约单一真相源）、ADR-048 AD-4（非阻断不阻塞）
 */
import { uploadEvents } from '../api/eventTrack';
import {
  appendEvents,
  buildBatchBody,
  chunkEvents,
  classifyTrackError,
  clearQueue,
  consumeFirstLaunchFlag,
  dropFirst,
  generateLocalId,
  getDeviceId,
  isSessionExpired,
  loadQueue,
  MAX_BATCH_SIZE,
  nextUniqueTimestamp,
  resolveAppVersion,
  resolvePlatform,
  SESSION_IDLE_MS,
  toRfc3339,
  type QueuedEvent,
  type TrackContext,
} from '../data/eventQueueStore';
import { TrackEvents } from '../analytics/trackEvents.generated';
import { setApiErrorSink } from './apiErrorTracker';

// ── 常量 ──

/** 自动轮询间隔（对齐 battleUploader / matchReportQueue 的 30s） */
const POLL_INTERVAL_MS = 30_000;
/** 初始退避 30s */
const INITIAL_BACKOFF_MS = 30_000;
/** 退避上限 6h */
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
/** 同页重复浏览事件的节流窗口（防高频路由抖动刷量） */
const PAGE_VIEW_THROTTLE_MS = 500;
/** `page_leave` 的忽略阈值：停留 <1s 视为误触，不上报 */
const PAGE_LEAVE_MIN_MS = 1000;

// ── 模块态（进程级） ──

let flushing = false;
let autoPollTimer: ReturnType<typeof setInterval> | null = null;
let onlineListenerBound = false;
let stoppedByAuth = false;
let retryCount = 0;
let nextRetryAtMs = 0;

/** 会话态 */
let sessionId = '';
let sessionOpenedMs = 0;
let lastActivityMs = 0;
let sessionEventCount = 0;

/** 页面态（用于 page_leave 与 referrer 链） */
let currentPageKey = '';
let currentPageEnteredMs = 0;
let lastPageViewMs = 0;

/** 单调时间戳游标（保证幂等键唯一，见 eventQueueStore::nextUniqueTimestamp） */
let lastTimestampMs = 0;

/** 同意生效起点（ADR-048 AD-5 / Q1：不补传未同意期事件 ⇒ 只上报此后的条目） */
let consentEpochMs = 0;

// ── 内部工具 ──

function nowUniqueIso(nowMs: number = Date.now()): string {
  lastTimestampMs = nextUniqueTimestamp(lastTimestampMs, nowMs);
  return toRfc3339(lastTimestampMs);
}

function currentContext(): TrackContext {
  return {
    platform: resolvePlatform(),
    app_version: resolveAppVersion(),
    session_id: sessionId,
  };
}

/** 入队（不触发消费；调用方决定时机） */
function enqueue(
  eventType: string,
  opts: { pageKey?: string; payload?: Record<string, unknown> } = {},
): void {
  const nowMs = Date.now();
  const ev: QueuedEvent = {
    event_type: eventType,
    timestamp: nowUniqueIso(nowMs),
    ...(opts.pageKey ? { page_key: opts.pageKey } : {}),
    ...(opts.payload ? { payload: opts.payload } : {}),
    _queuedAtMs: nowMs,
  };
  appendEvents([ev], nowMs);
  sessionEventCount += 1;
  lastActivityMs = nowMs;
}

/** 隐私门禁（AD-5：客户端侧判断；服务端匿名端点无 gate） */
async function isConsented(): Promise<boolean> {
  const { usePrivacyConsentStore } = await import('../stores/privacyConsentStore');
  return usePrivacyConsentStore.getState().consented;
}

// ── 会话 ──

/** 结束当前会话并落 session_end（含时长与事件数） */
function endSession(nowMs: number): void {
  if (!sessionId) return;
  enqueue(TrackEvents.SESSION_END, {
    payload: {
      duration_ms: Math.max(0, nowMs - sessionOpenedMs),
      event_count: sessionEventCount,
    },
  });
  sessionId = '';
}

/** 开启新会话（生成 session_id + session_start） */
function startSession(nowMs: number): void {
  sessionId = generateLocalId('sess');
  sessionOpenedMs = nowMs;
  sessionEventCount = 0;
  enqueue(TrackEvents.SESSION_START);
}

/**
 * 活动心跳：会话过期则先收尾旧会话再开新会话；否则仅刷新活动时间。
 * 由页面浏览 / 显式事件 / 轮询三处调用（覆盖「用户只切页不触发显式事件」的场景）。
 */
export function touchSession(nowMs: number = Date.now()): void {
  if (!sessionId) {
    startSession(nowMs);
    return;
  }
  if (isSessionExpired(lastActivityMs, nowMs)) {
    endSession(nowMs);
    startSession(nowMs);
    return;
  }
  lastActivityMs = nowMs;
}

// ── 上报 ──

/**
 * 消费一轮队列。
 *
 * 出队按**前缀**语义：事件按入队顺序追加、`_queuedAtMs` 单调不减，故 consentEpoch 过滤
 * 只会掐掉一个前缀（不会在中间打洞）——丢前 `skipped + sent` 条与「已发送集合」严格一致。
 * 前缀（未同意期条目）**一并丢弃且永不发送**（AD-5 / §六 Q1「不补传」裁定）。
 */
async function flushOnce(): Promise<{ sent: number; authFailed: boolean; pending: number }> {
  const queue = loadQueue();
  const deliverable = queue.filter((e) => e._queuedAtMs >= consentEpochMs);
  const skipped = queue.length - deliverable.length;
  if (deliverable.length === 0) {
    if (skipped > 0) dropFirst(skipped); // 清掉不可发送的前缀，避免长期堆积
    return { sent: 0, authFailed: false, pending: 0 };
  }

  const deviceId = getDeviceId();
  const context = currentContext();
  let sent = 0;
  let authFailed = false;

  for (const batch of chunkEvents(deliverable, MAX_BATCH_SIZE)) {
    try {
      await uploadEvents(buildBatchBody(deviceId, context, batch));
      sent += batch.length;
    } catch (e) {
      const kind = classifyTrackError(e);
      if (kind === 'auth') {
        authFailed = true;
        break;
      }
      if (kind === 'permanent') {
        // 400 = 参数/超限非法：重试无意义 → 丢弃该批并继续后续批次（避免整队被一批卡死）。
        sent += batch.length;
        console.debug('[eventTracker] 批被服务端拒绝，丢弃：', e);
        continue;
      }
      break; // retryable：停止本轮，退避后重试（已成功部分照常出队）
    }
  }

  const toDrop = skipped + sent;
  if (toDrop > 0) dropFirst(toDrop);
  return { sent, authFailed, pending: deliverable.length - sent };
}

/**
 * 消费队列（fire-and-forget；入队 / 轮询 / 联网恢复 / 同意后触发）。
 * 超过退避窗口或未同意时静默跳过（队列保留）。
 */
export async function processEventQueue(): Promise<void> {
  if (flushing) return;
  if (typeof window === 'undefined') return; // SSR / 测试环境
  if (!stoppedByAuth && Date.now() < nextRetryAtMs) return;
  if (!(await isConsented())) return;

  flushing = true;
  try {
    if (stoppedByAuth) stoppedByAuth = false;

    // 会话过期收尾：用户长时间无操作后轮询触发，也能正确切分（不只靠下一次活动）。
    const nowMs = Date.now();
    if (sessionId && isSessionExpired(lastActivityMs, nowMs)) {
      endSession(nowMs);
      startSession(nowMs);
    }

    const { sent, authFailed, pending } = await flushOnce();

    if (authFailed) {
      // 401：停轮询，等下次活动/登录恢复（对齐 matchReportQueue 的 authFailed 语义）。
      stoppedByAuth = true;
      stopAutoPoll();
      return;
    }
    if (pending > 0 && sent === 0) {
      // 本轮颗粒无收（网络/5xx）：指数退避。有进展时不退避——30s 常规轮询足够，
      // 且「部分成功」说明链路可用，退避只会拖慢积压清空。
      retryCount += 1;
      const exp = Math.min(retryCount - 1, 20);
      nextRetryAtMs = Date.now() + Math.min(INITIAL_BACKOFF_MS * (1 << exp), MAX_BACKOFF_MS);
    } else {
      retryCount = 0;
      nextRetryAtMs = 0;
    }
  } catch {
    // 埋点任何异常均静默（AD-4.3：绝不阻断主链路）
  } finally {
    flushing = false;
  }
}

/** 启动 30s 轮询 + `online` 即刻补传（模式对齐 core/battleUploader.ts::startAutoPoll） */
export function startAutoPoll(): void {
  if (typeof window === 'undefined') return;
  if (autoPollTimer) return;
  autoPollTimer = setInterval(() => {
    void processEventQueue();
  }, POLL_INTERVAL_MS);
  if (!onlineListenerBound) {
    onlineListenerBound = true;
    window.addEventListener('online', () => {
      retryCount = 0;
      nextRetryAtMs = 0;
      void processEventQueue();
    });
  }
}

export function stopAutoPoll(): void {
  if (autoPollTimer) {
    clearInterval(autoPollTimer);
    autoPollTimer = null;
  }
}

// ── 公开埋点 API ──

/**
 * 显式事件（L2 功能域埋点调用此入口）。
 *
 * 事件名必须来自 `TrackEvents`（生成产物）——禁止调用方传裸字符串，那是 L1-016 的分叉入口。
 * 未声明的事件名在编译期就被 TS 联合类型挡住（`TrackEventName`）。
 */
export function trackEvent(
  eventType: string,
  payload?: Record<string, unknown>,
  pageKey?: string,
): void {
  if (typeof window === 'undefined') return;
  touchSession();
  enqueue(eventType, { payload, pageKey: pageKey ?? currentPageKey ?? undefined });
  void processEventQueue();
}

/**
 * 页面浏览（L1 层自动埋点，W-2 在路由变化处调用）。
 *
 * 触发 `page_leave`（上一页停留时长）+ `page_view`（本页 + 加载耗时）。
 * 同页在节流窗口内重复调用被忽略（L1-011：不进高频回调）。
 */
export function trackPageView(pageKey: string, loadMs?: number): void {
  if (typeof window === 'undefined' || !pageKey) return;
  const nowMs = Date.now();
  if (pageKey === currentPageKey && nowMs - lastPageViewMs < PAGE_VIEW_THROTTLE_MS) return;

  // 离开上一页（停留过短视为误触/重定向，不上报）
  if (currentPageKey && currentPageEnteredMs > 0) {
    const dwell = nowMs - currentPageEnteredMs;
    if (dwell >= PAGE_LEAVE_MIN_MS) {
      enqueue(TrackEvents.PAGE_LEAVE, {
        pageKey: currentPageKey,
        payload: { duration_ms: dwell },
      });
    }
  }

  const referrer = currentPageKey;
  touchSession(nowMs);
  enqueue(TrackEvents.PAGE_VIEW, {
    pageKey,
    payload: {
      ...(typeof loadMs === 'number' ? { load_ms: Math.max(0, Math.round(loadMs)) } : {}),
      ...(referrer && referrer !== pageKey ? { referrer_page: referrer } : {}),
    },
  });
  currentPageKey = pageKey;
  currentPageEnteredMs = nowMs;
  lastPageViewMs = nowMs;
  void processEventQueue();
}

/** 功能性失败（L3；非崩溃）。severity 见 ADR-048 AD-11（对齐 GameAnalytics 错误分级） */
export function trackError(
  feature: string,
  errorKind: string,
  severity: 'info' | 'warning' | 'critical' = 'warning',
): void {
  trackEvent(TrackEvents.FEATURE_ERROR, { feature, error_kind: errorKind, severity });
}

/** 搜索零结果（L3；**不采集关键词本身**，只记长度，见事件字典） */
export function trackSearchNoResult(scene: string, keywordLength: number): void {
  trackEvent(TrackEvents.SEARCH_NO_RESULT, { scene, keyword_length: keywordLength });
}

// ── 生命周期接线 ──

let lifecycleBound = false;

/** 绑定 app_launch / 前后台事件（幂等；StrictMode 双挂安全） */
export function initTracker(): void {
  if (typeof window === 'undefined' || lifecycleBound) return;
  lifecycleBound = true;

  const nowMs = Date.now();
  touchSession(nowMs);
  enqueue(TrackEvents.APP_LAUNCH, {
    payload: { is_first_launch: consumeFirstLaunchFlag() },
  });

  document.addEventListener('visibilitychange', () => {
    const type = document.visibilityState === 'hidden' ? TrackEvents.APP_BACKGROUND : TrackEvents.APP_FOREGROUND;
    touchSession();
    enqueue(type);
  });
  // 关页/刷新前尽量把队列推出去（此时 30s 轮询已不可靠）
  window.addEventListener('pagehide', () => {
    void processEventQueue();
  });

  startAutoPoll();
  void processEventQueue();
}

/**
 * 同意状态变化后调用（由 SettingsPage / PrivacyPolicyPage 的 toggle 触发）：
 * 同意 → 记生效起点并消费；撤回 → 清空队列（不再持有未上报数据）。
 */
export async function onConsentChanged(consented: boolean): Promise<void> {
  if (consented) {
    consentEpochMs = Date.now();
    retryCount = 0;
    nextRetryAtMs = 0;
    await processEventQueue();
  } else {
    clearQueue();
    consentEpochMs = Date.now();
  }
}

// 模块加载即自启动（对齐 core/battleUploader.ts 尾部 startAutoPoll 的手法：
// 副作用收敛在模块内，两端 App.tsx 各 import 一次即覆盖 web + Windows）。
initTracker();

// ADR-203 D8：把上报通道注入 apiErrorTracker（单向依赖——那边禁止反向 import 本模块，
// 否则 client.ts → apiErrorTracker → eventTracker → api/eventTrack → client 成环 ⇒ 启动期白屏）。
setApiErrorSink(trackEvent);

// ── 测试辅助（仅测试引用；生产代码不调用） ──

/** 供单测读取内部会话态（避免为测试暴露可变全局） */
export function __getTrackerStateForTest(): {
  sessionId: string;
  currentPageKey: string;
  consentEpochMs: number;
} {
  return { sessionId, currentPageKey, consentEpochMs };
}

/** 当前会话空闲阈值（测试断言用，避免测试硬编码 30 分钟） */
export const __SESSION_IDLE_MS = SESSION_IDLE_MS;
