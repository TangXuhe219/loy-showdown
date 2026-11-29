/**
 * 客户端感知的接口失败埋点（ADR-203 D8，2026-10-27）
 *
 * 为什么存在：服务端 nginx 只看得到自己发出的响应，看不到端上超时 / 断网 / DNS 失败 /
 * 网关错误——「用户实际遇到多少接口失败」在管理端一直是缺口。本模块补齐这一面。
 *
 * 采集纪律（防噪声污染，L1-019）：
 * - **只记服务端 5xx 与网络层失败**（status 0）。4xx 属业务预期（未登录 / 无权限 /
 *   参数校验），埋进来会淹没真实故障；
 * - **排除埋点上报自身**（`update-events` / `analytics`）——否则「上报失败 → 再上报失败」
 *   会自激成风暴；管理端接口客户端不调用，一并排除；
 * - **只记首段路径**（`teams` / `ai` / `battle`），不含 ID 与查询串：既防高基数撑爆
 *   endpoint 维度，也避免把资源 ID 带进埋点；
 * - **同 `method + endpoint + status` 60s 内只报一次**：断网时同一接口会连续失败几十次，
 *   限流后仍能看出「哪个接口挂了」，不会把 5xx 数放大成事件数。
 *
 * ⚠️ **禁止 import eventTracker**（TDZ 白屏防线）：`client.ts → 本模块` 是启动期依赖链，
 * 而 `eventTracker` 模块加载即 `initTracker()` → 上报 → `api/eventTrack` → `client`。
 * 若此处值导入 eventTracker，会出现「client 尚未初始化就被 eventTracker 引用」的循环
 * （项目既有先例：feed 静态导入 battleCore 导致白屏）。故上报通道由 eventTracker 反向注入。
 *
 * 分层：service 层，纯判断 + 内存节流，无 UI；入口由 `api/client.ts` 的响应拦截器调用。
 */

import { TrackEvents } from '../analytics/trackEvents.generated';

/** 同一 (method, endpoint, status) 的上报最短间隔（毫秒）。 */
const THROTTLE_MS = 60_000;

/** 排除的接口首段：埋点上报自身（自激）+ 管理端（客户端不调用）。 */
const EXCLUDED_ENDPOINTS = new Set(['update-events', 'analytics', 'admin']);

/** 上次上报时间戳（key = method|endpoint|status）。进程级，刷新页面即重置。 */
const lastSentAt = new Map<string, number>();

/** 上报通道（由 `service/eventTracker` 注入，避免循环依赖；未注入 = 只节流不发送）。 */
type EventSink = (eventType: string, payload: Record<string, unknown>) => void;
let sink: EventSink | null = null;

/**
 * 注入上报通道（`service/eventTracker` 在模块加载尾部调用 `setApiErrorSink(trackEvent)`）。
 *
 * 单向依赖：eventTracker → 本模块；本模块**永不**反向导入 eventTracker。
 */
export function setApiErrorSink(fn: EventSink): void {
  sink = fn;
}

export interface ApiErrorInput {
  method?: string;
  /** 请求 URL（相对或绝对皆可；内部取首段路径）。 */
  url?: string;
  /** HTTP 状态码；非 http 失败传 undefined。 */
  status?: number;
  /** 从发起到失败的耗时（毫秒）；未知传 undefined。 */
  latencyMs?: number;
  /** 是否超时（axios code = ECONNABORTED / ETIMEDOUT）。 */
  timeout?: boolean;
}

/**
 * URL → 接口首段（小写）。
 *
 * 例：`/teams/a1b2/edit?x=1` → `teams`；`https://api.x.com/api/ai/ask` → `api`。
 * 域名本身不进埋点（只取 pathname）。
 */
export function endpointOf(url: string | undefined): string {
  if (!url) return 'unknown';
  const path = url.split('?')[0]?.split('#')[0] ?? '';
  const withoutHost = path.replace(/^[a-z]+:\/\/[^/]+/i, '');
  const first = withoutHost.split('/').find((seg) => seg.length > 0);
  return (first ?? 'root').toLowerCase().slice(0, 32);
}

/** 该失败是否值得上报（5xx 与网络层）。 */
export function shouldReport(status: number | undefined): boolean {
  if (status === undefined || status === 0) return true;
  return status >= 500;
}

/**
 * 记录一次接口失败（不抛错：埋点绝不干扰业务请求链）。
 *
 * 调用点：`api/client.ts` 响应拦截器 error 分支最前面（401 刷新前）——401 本身被
 * `shouldReport` 过滤，不影响「刷新成功也算一次 5xx 失败」的语义。
 */
export function noteApiError(input: ApiErrorInput): void {
  try {
    const status = input.status ?? 0;
    if (!shouldReport(input.status)) return;
    const endpoint = endpointOf(input.url);
    if (EXCLUDED_ENDPOINTS.has(endpoint)) return;

    const method = (input.method ?? 'GET').toUpperCase().slice(0, 8);
    const phase = input.timeout ? 'timeout' : status === 0 ? 'network' : 'http';
    const key = `${method}|${endpoint}|${status}`;
    const nowMs = Date.now();
    const last = lastSentAt.get(key);
    if (last !== undefined && nowMs - last < THROTTLE_MS) return;
    lastSentAt.set(key, nowMs);

    sink?.(TrackEvents.API_ERROR, {
      method,
      endpoint,
      status,
      phase,
      ...(typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs)
        ? { latency_ms: Math.max(0, Math.round(input.latencyMs)) }
        : {}),
    });
  } catch {
    /* 埋点失败静默（对齐 ADR-048 AD-4：非阻断） */
  }
}

/** 测试用：清空节流表与注入通道。 */
export function __resetApiErrorForTest(): void {
  lastSentAt.clear();
  sink = null;
}
