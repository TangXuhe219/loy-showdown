/**
 * 运营埋点本地队列与纯逻辑（ADR-048 AD-2/AD-3/AD-4，波次 2 W-1）
 *
 * 本模块**不引入网络依赖**（不 import client/axios），使纯逻辑可被 `node --test` 直接导入单测；
 * 上报编排见 `service/eventTracker.ts`。
 *
 * 契约（与 ADR-048 §四 4.1 服务端 handler 严格对齐）：
 * - 事件名来自 `analytics/trackEvents.generated.ts`（由 packages/analytics-schema/events.json 生成）
 * - 批次上限 200（服务端 `MAX_BATCH_SIZE`，超限 400）
 * - 幂等键 = (client_id, event_type, client_timestamp) ⇒ **timestamp 必须逐条唯一**，
 *   否则同类型事件会被服务端静默去重吞掉（S-2 测试已实证该坑）。故此处用单调递增毫秒
 *   保证唯一：`nextUniqueTimestamp`。
 *
 * ✅ 符合 L1-002（平台能力收敛 utils/data 层）、L1-016（事件名单一真相源，禁止自造字符串）、
 *    L1-019（丢弃/裁剪显式计数，不静默失真）
 */
import { safeStorage } from '../utils/safeStorage';

/** 本地队列键（沿用 `loy.<domain>.<thing>.v1` 命名） */
export const QUEUE_KEY = 'loy.track.queue.v1';
/** 匿名设备 ID 键 */
export const DEVICE_ID_KEY = 'loy.track.device_id.v1';
/** 首启标记键（app_launch.is_first_launch） */
export const FIRST_LAUNCH_KEY = 'loy.track.first_launch.v1';

/** 单批事件数上限（对齐服务端 routes/update_events.rs::MAX_BATCH_SIZE） */
export const MAX_BATCH_SIZE = 200;
/** 队列容量上限（超出丢最旧，防离线无限增长） */
export const MAX_QUEUE_SIZE = 2000;
/** 队列条目保留时长（超期裁剪；对齐 matchReportQueue 的 7 天终态保留） */
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** 会话空闲切分阈值（30 分钟，GA4 同款，见 ADR-048 AD-3.1） */
export const SESSION_IDLE_MS = 30 * 60 * 1000;

/** 队列中的一条待上报事件（`_queuedAtMs` 为本地字段，上报前剥离） */
export interface QueuedEvent {
  event_type: string;
  /** 客户端时间（RFC3339）；幂等键组成部分，必须唯一 */
  timestamp: string;
  page_key?: string;
  payload?: Record<string, unknown>;
  /** 本地入队时间（仅用于过期裁剪，**不上报**） */
  _queuedAtMs: number;
}

/** 批次级通用属性（ADR-048 §3.3） */
export interface TrackContext {
  platform: TrackPlatform;
  app_version: string;
  session_id: string;
  /** 登录态账号；服务端有 token 时以其为准，此处仅匿名兜底 */
  account_id?: string;
}

export type TrackPlatform = 'android' | 'web' | 'windows';

/** 上报请求体（与 update_events.rs handler 契约一致） */
export interface TrackBatchBody {
  client_id: string;
  context: TrackContext;
  events: Array<{
    event_type: string;
    timestamp: string;
    page_key?: string;
    payload?: Record<string, unknown>;
  }>;
}

// ── 纯逻辑（可单测） ──

/**
 * 生成**严格单调递增**的毫秒时间戳。
 *
 * 必要性：幂等键含 client_timestamp，同一毫秒内产生的两条同类型事件（page_view 在快速
 * 连续路由切换下完全可能）会被服务端去重吞掉——静默丢数据，且客户端无从感知。
 */
export function nextUniqueTimestamp(lastMs: number, nowMs: number): number {
  return nowMs > lastMs ? nowMs : lastMs + 1;
}

/** 毫秒 → RFC3339（服务端以文本存储并做字典序比较，必须 ISO 格式） */
export function toRfc3339(ms: number): string {
  return new Date(ms).toISOString();
}

/** 会话是否已空闲超时（超时则切分新会话） */
export function isSessionExpired(lastActivityMs: number, nowMs: number): boolean {
  return nowMs - lastActivityMs >= SESSION_IDLE_MS;
}

/**
 * 错误三分法（对齐 matchReportQueue.ts::classifyReportError 的既有口径）：
 * - `auth`（401）→ 中断本轮并停轮询，等重新登录（埋点匿名可上报，但带 token 时 401 说明会话已失效）
 * - `permanent`（其余 4xx）→ 丢弃该批（400 = 参数非法/超限，重试无意义）
 * - `retryable`（网络/超时/5xx/429）→ 保留队列退避重试
 */
export function classifyTrackError(e: unknown): 'auth' | 'permanent' | 'retryable' {
  const status = (e as { response?: { status?: number } })?.response?.status;
  if (status === 401) return 'auth';
  if (status !== undefined && status < 500) return 'permanent';
  return 'retryable';
}

/** 按批大小切块（保持原顺序；空数组返回空） */
export function chunkEvents(events: QueuedEvent[], size: number = MAX_BATCH_SIZE): QueuedEvent[][] {
  if (events.length === 0) return [];
  const chunks: QueuedEvent[][] = [];
  for (let i = 0; i < events.length; i += size) {
    chunks.push(events.slice(i, i + size));
  }
  return chunks;
}

/** 组装上报体（剥离 `_queuedAtMs` 本地字段——它不属于线上契约） */
export function buildBatchBody(
  clientId: string,
  context: TrackContext,
  events: QueuedEvent[],
): TrackBatchBody {
  return {
    client_id: clientId,
    context,
    events: events.map((e) => ({
      event_type: e.event_type,
      timestamp: e.timestamp,
      ...(e.page_key ? { page_key: e.page_key } : {}),
      ...(e.payload ? { payload: e.payload } : {}),
    })),
  };
}

/**
 * 裁剪队列：丢超期条目 + 超容量丢最旧。
 * 返回 `{ kept, droppedExpired, droppedOverflow }`——丢弃数量显式回传（L1-019：
 * 埋点丢弃必须可观测，不静默失真）。
 */
export function pruneQueue(
  events: QueuedEvent[],
  nowMs: number,
): { kept: QueuedEvent[]; droppedExpired: number; droppedOverflow: number } {
  const alive = events.filter((e) => nowMs - e._queuedAtMs < RETENTION_MS);
  const droppedExpired = events.length - alive.length;
  if (alive.length <= MAX_QUEUE_SIZE) {
    return { kept: alive, droppedExpired, droppedOverflow: 0 };
  }
  const kept = alive.slice(alive.length - MAX_QUEUE_SIZE);
  return { kept, droppedExpired, droppedOverflow: alive.length - kept.length };
}

// ── 队列持久化（localStorage，坏数据静默重建） ──

export function loadQueue(): QueuedEvent[] {
  const raw = safeStorage.getItem(QUEUE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as QueuedEvent[];
    return Array.isArray(parsed) ? parsed.filter((e) => e && typeof e.event_type === 'string') : [];
  } catch {
    return [];
  }
}

export function saveQueue(events: QueuedEvent[]): void {
  safeStorage.setItem(QUEUE_KEY, JSON.stringify(events));
}

/** 追加事件并按需裁剪；返回实际采纳条数（供调用方感知丢弃） */
export function appendEvents(incoming: QueuedEvent[], nowMs: number): number {
  const merged = [...loadQueue(), ...incoming];
  const { kept, droppedExpired, droppedOverflow } = pruneQueue(merged, nowMs);
  saveQueue(kept);
  if (droppedExpired > 0 || droppedOverflow > 0) {
    console.debug(
      `[eventTracker] 队列裁剪：过期 ${droppedExpired} 条 / 超容 ${droppedOverflow} 条`,
    );
  }
  return incoming.length;
}

/** 移除已成功上报的前 n 条（按入队顺序，与 flush 的切块顺序一致） */
export function dropFirst(n: number): void {
  const queue = loadQueue();
  saveQueue(queue.slice(n));
}

export function clearQueue(): void {
  safeStorage.removeItem(QUEUE_KEY);
}

// ── 标识（匿名设备 ID / 会话 ID） ──

/** 本地 ID 生成（沿用 battleRecordStore.ts 的既有形态，不依赖 crypto 可用性） */
export function generateLocalId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 匿名设备 ID（UUID 等价物，不可反查个人）：首次调用生成并持久化，之后稳定复用。
 * 该值是服务端幂等键的一部分与「去重客户端」口径的唯一依据。
 */
export function getDeviceId(): string {
  const existing = safeStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const created = generateLocalId('dev');
  safeStorage.setItem(DEVICE_ID_KEY, created);
  return created;
}

/** 首启标记：首次读取返回 true 并落标记，之后恒 false（app_launch.is_first_launch） */
export function consumeFirstLaunchFlag(): boolean {
  if (safeStorage.getItem(FIRST_LAUNCH_KEY)) return false;
  safeStorage.setItem(FIRST_LAUNCH_KEY, '1');
  return true;
}

/**
 * 路径 → `page_key` 归一化（ADR-048 §3.3）。
 *
 * 优先用**语义键**（`utils/routeTitle.ts::resolveRouteTitleKey` 的「路径→键」单点映射，
 * 与 `document.title` 同源，零额外维护成本）；该表未覆盖的路由回落**路径首段**并加 `raw:`
 * 前缀：
 * - 不静默丢页——漏页会让页面热度榜凭空少一项，正是 L1-019 禁止的静默失真；
 * - 同时避免 `/tools/pet/443` 这类带 ID 的路径产生高基数键（会撑爆页面维度）。
 *
 * 看板若出现 `raw:` 前缀，即说明 routeTitle 表有缺项，可据此补表。
 */
export function resolvePageKey(titleKey: string | null, pathname: string): string {
  if (titleKey) return titleKey;
  const seg = pathname.split('/').filter(Boolean)[0];
  return seg ? `raw:${seg}` : 'raw:root';
}

/** 运行平台：Tauri 宿主 = windows，否则 = web（检测口径对齐 desktop-app 的 isTauri） */
export function resolvePlatform(): TrackPlatform {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return 'windows';
  return 'web';
}

/**
 * 客户端版本标识（写入服务端 `app_version` 列）。
 *
 * Web 端**无语义版本号**，既有唯一版本标识是构建期注入的 `VITE_APP_BUILD_ID`
 * （见 utils/webUpdateChecker.ts 的同一来源）——它比语义版本更精确地标识一次部署，
 * 正是版本分布口径需要的东西。未注入（本地 dev / Node 测试）时回落 `'dev'`：
 * 保留可识别的真实语义，不臆造 `'0.0.0'` 这类看起来像真版本的假值（L1-019）。
 */
export function resolveAppVersion(): string {
  try {
    // 写法与 utils/webUpdateChecker.ts 逐字同形：Vite 按 `import.meta.env.X` 字面量做
    // **静态替换**，任何改写（类型断言 / 可选链）都会让替换失配 ⇒ 生产包恒得 'dev'、
    // 版本分布指标静默失效。try/catch 仅为 Node 测试环境兜底（`import.meta.env` 为 undefined）。
    const injected = import.meta.env.VITE_APP_BUILD_ID;
    return injected && injected.length > 0 ? injected : 'dev';
  } catch {
    return 'dev';
  }
}
