/**
 * 服务端连通性自动检测（2026-10-28 用户口径：不要让用户手动确认服务器联通状态）
 *
 * 为什么有本模块：此前设置页给用户「测试连接 / 重测 / 断开」按钮，等于把「服务是否可用」
 * 这件平台自己该保证的事，变成用户的日常操作项；且死地址只显示「已连接」直到用户手点重测。
 * 现在：地址固定（见 [gatewayConfig]）→ 客户端自动探测 → 失败按具体原因上报（壳层提示条）。
 *
 * 探测策略：
 * - 启动后 1.2s 首探（避开启动期资源竞争）；
 * - 在线时每 60s 心跳；失败后按 5s → 10s → 20s → 30s → 60s 退避（±20% 抖动，
 *   成功一次即复位）——避免「启动刚碰上一次抖动、要干等 60s」的观感；
 * - 窗口重新聚焦、系统 `online`、页面重新可见时立即补探；
 * - GET {固定地址}/api/health（公开只读、text/plain "ok"，与 Web 部署健康检查同源）；
 * - 在途请求复用，不产生探测风暴。
 *
 * 安全（L1-013 / 用户数据外发面）：
 * - 端点只由常量拼出，不接受任何用户输入；
 * - 发请求前仍校验协议与 host，拒绝 localhost / 环回 / 私有 / 保留地址（防御常量被误改）。
 *
 * ✅ 符合 L1-003（纯逻辑不产出 UI 文案，错误只给 code + detail）
 */
import axios from 'axios';
import { PRODUCTION_API_BASE } from './gatewayConfig';
import {
  HEALTHY_INTERVAL_MS,
  applyRetryJitter,
  nextCheckDelayMs,
} from './serverHealthBackoff';

export type ServerHealthStatus = 'unknown' | 'checking' | 'online' | 'offline';

/** 失败原因分类（文案在 UI 层按 i18n 渲染，逻辑层不产出人读长句）。 */
export type ServerHealthErrorCode =
  | 'no-network'
  | 'timeout'
  | 'http'
  | 'network'
  | 'bad-response'
  | 'blocked';

export interface ServerHealthSnapshot {
  status: ServerHealthStatus;
  /** 最近一次成功探测的往返耗时 */
  latencyMs?: number;
  errorCode?: ServerHealthErrorCode;
  /** 附加细节（如 HTTP 状态码、底层错误消息） */
  errorDetail?: string;
  /** 最近一次探测完成的时间戳（0 = 尚未探测） */
  checkedAt: number;
}

export const SERVER_HEALTH_EVENT = 'loy_desktop_server_health';

const CHECK_TIMEOUT_MS = 8_000;
const FIRST_CHECK_DELAY_MS = 1_200;

let snapshot: ServerHealthSnapshot = { status: 'unknown', checkedAt: 0 };
const listeners = new Set<() => void>();
/** 下一次探测的调度句柄（单一定时器：心跳与退避共用，避免两套定时器并存）。 */
let nextProbeTimer: ReturnType<typeof setTimeout> | null = null;
/** 监视器是否已启动（未启动时 checkServerHealthNow 只探测、不排下一次）。 */
let monitorActive = false;
/** 连续失败次数（成功一次即复位；用于选退避档位）。 */
let consecutiveFailures = 0;
let inFlight: Promise<ServerHealthSnapshot> | null = null;

function notify(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch (e) {
      console.warn('[serverHealth] 监听器异常:', e);
    }
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SERVER_HEALTH_EVENT, { detail: snapshot }));
  }
}

function commit(next: ServerHealthSnapshot): ServerHealthSnapshot {
  snapshot = next;
  notify();
  return snapshot;
}

/** host 是否属于环回/私有/保留地址（防御常量被误改为内网地址）。 */
export function isPrivateOrReservedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  // IPv6：环回 / 唯一本地(fc00::/7) / 链路本地(fe80::/10)
  if (host.includes(':')) {
    return (
      host === '::1' ||
      host === '::' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe8') ||
      host.startsWith('fe9') ||
      host.startsWith('fea') ||
      host.startsWith('feb')
    );
  }
  const matched = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!matched) return false;
  const [a, b] = [Number(matched[1]), Number(matched[2])];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

/** 组装并校验健康探针地址（协议 + host 双重校验）。 */
function resolveHealthUrl(): { url: string } | { blocked: string } {
  const raw = `${PRODUCTION_API_BASE}/health`;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { blocked: `unsupported protocol: ${parsed.protocol}` };
    }
    if (isPrivateOrReservedHost(parsed.hostname)) {
      return { blocked: `private or reserved host: ${parsed.hostname}` };
    }
    return { url: parsed.toString() };
  } catch (e) {
    return { blocked: e instanceof Error ? e.message : String(e) };
  }
}

function isHealthyBody(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === 'ok') return true;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return typeof parsed === 'object' && parsed !== null;
  } catch {
    return false;
  }
}

function mapFailure(e: unknown): { code: ServerHealthErrorCode; detail?: string } {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { code: 'no-network' };
  }
  const err = e as {
    code?: string;
    message?: string;
    response?: { status?: number };
  };
  if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') return { code: 'timeout' };
  if (err.response) return { code: 'http', detail: String(err.response.status ?? '') };
  const message = err.message ?? String(e);
  return { code: 'network', detail: message };
}

async function probe(): Promise<ServerHealthSnapshot> {
  const target = resolveHealthUrl();
  if ('blocked' in target) {
    return commit({
      status: 'offline',
      errorCode: 'blocked',
      errorDetail: target.blocked,
      checkedAt: Date.now(),
    });
  }
  const started = Date.now();
  try {
    // 独立 axios 实例：健康探针不参与业务鉴权拦截，也不走 offlineApiGate 的重写。
    const res = await axios.get(target.url, {
      timeout: CHECK_TIMEOUT_MS,
      withCredentials: false,
      transformResponse: [(d) => d],
    });
    const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
    if (!isHealthyBody(text)) {
      return commit({
        status: 'offline',
        errorCode: 'bad-response',
        checkedAt: Date.now(),
      });
    }
    return commit({
      status: 'online',
      latencyMs: Date.now() - started,
      checkedAt: Date.now(),
    });
  } catch (e) {
    const failure = mapFailure(e);
    return commit({
      status: 'offline',
      errorCode: failure.code,
      errorDetail: failure.detail,
      checkedAt: Date.now(),
    });
  }
}

/** 当前快照（订阅方首帧读取用）。 */
export function getServerHealth(): ServerHealthSnapshot {
  return snapshot;
}

/** 订阅快照变化；返回退订函数。 */
export function subscribeServerHealth(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 清掉已排的下一次探测。 */
function clearNextProbe(): void {
  if (nextProbeTimer !== null) {
    clearTimeout(nextProbeTimer);
    nextProbeTimer = null;
  }
}

/** 排下一次探测（心跳与退避共用单一定时器）。 */
function scheduleProbe(delayMs: number): void {
  clearNextProbe();
  nextProbeTimer = setTimeout(() => {
    nextProbeTimer = null;
    void checkServerHealthNow();
  }, delayMs);
}

/**
 * 一次探测完成后排下一次：
 * - 在线 → 60s 稳定心跳；
 * - 失败 → 连续失败次数选退避档（5/10/20/30/60s）并加 ±20% 抖动。
 *
 * 成功一次即把连续失败计数复位（下一次失败重新从 5s 起步）。
 */
function scheduleAfterProbe(result: ServerHealthSnapshot): void {
  if (!monitorActive) return;
  if (result.status === 'online') {
    consecutiveFailures = 0;
    scheduleProbe(HEALTHY_INTERVAL_MS);
    return;
  }
  consecutiveFailures += 1;
  scheduleProbe(applyRetryJitter(nextCheckDelayMs('offline', consecutiveFailures)));
}

/** 立即探测（在途复用）；供启动、聚焦、网络恢复与测试调用。 */
export function checkServerHealthNow(): Promise<ServerHealthSnapshot> {
  if (inFlight) return inFlight;
  // 外部触发（聚焦 / online / 手动）优先于已排的定时探针：清旧计时，完成后重新排。
  clearNextProbe();
  if (snapshot.status === 'unknown') commit({ ...snapshot, status: 'checking' });
  inFlight = probe()
    .then((result) => {
      scheduleAfterProbe(result);
      return result;
    })
    .catch((e) => {
      // probe 内部已做失败分类；此处只兜底未预期异常，保证失败后仍会排下一次。
      const result = commit({
        status: 'offline',
        errorCode: 'network',
        errorDetail: e instanceof Error ? e.message : String(e),
        checkedAt: Date.now(),
      });
      scheduleAfterProbe(result);
      return result;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * 启动自动检测。返回停止函数（应用生命周期内常驻，一般不需要停）。
 * 非浏览器环境（SSR/单测）直接返回空停止函数。
 *
 * 调度：启动 1.2s 首探；在线 60s 心跳；失败按 5/10/20/30/60s 退避（±20% 抖动）；
 * 窗口聚焦 / 系统 online / 页面重新可见时立即补探，并重置待执行的定时器。
 */
export function startServerHealthMonitor(): () => void {
  if (typeof window === 'undefined') return () => {};
  if (monitorActive) return () => {};

  monitorActive = true;
  consecutiveFailures = 0;
  scheduleProbe(FIRST_CHECK_DELAY_MS);

  const recheck = () => {
    if (!monitorActive) return;
    void checkServerHealthNow();
  };
  const onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') recheck();
  };
  window.addEventListener('focus', recheck);
  window.addEventListener('online', recheck);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  return () => {
    monitorActive = false;
    clearNextProbe();
    window.removeEventListener('focus', recheck);
    window.removeEventListener('online', recheck);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
  };
}
