/**
 * 全局硬错误兜底上报（2026-11-28 · 对标 Windows「黑匣子」）。
 *
 * 背景：用户报「Web 手机版首次登录 / 新版本之后点击没反应、底部 tab 无响应、白屏」，
 * 但服务端诊断库 **零 web 记录**——前端此前只在业务层按需上报，没有全局捕获，
 * 这类问题只能靠用户肉眼描述。本模块补齐三件事：
 *
 * 1. `unhandledrejection` / `error` / `SCRIPT` 资源加载失败 → 上报 `/diagnostics/reports`
 *    （复用 ADR-199 链路：fingerprint 聚合 + 服务端去重 + 管理端可查）；
 * 2. **chunk 加载失败自愈**：懒加载 chunk 404（发版后旧 index 引旧 chunk / SW 缓存混搭）
 *    → 自动 reload 一次（60s 内只一次，防循环）；
 * 3. **SW 新版本接管不再静默重载**（ADR-425 D4，2026-11-28 改）：新 Service Worker
 *    激活并接管后派发 `WEB_UPDATE_EVENT`，由常驻 `WebUpdateBanner` 提示用户点「更新」，
 *    不再整页 `location.reload()`（旧行为在频繁发版下会把用户刚发起的交互整页丢掉）。
 *
 * 纪律：只报可归因的硬错误，不做启发式；同 fingerprint 5 分钟去重；未登录（401）静默丢弃；
 * 脱敏——只带 message/stack 前 800 字与当前路由，不带 token/账号。
 */
import { submitDiagnosticBatch } from '../api/diagnostics';
import { WEB_UPDATE_EVENT } from '../utils/webUpdateChecker';
import { isNonActionableRejection, isOpaqueScriptErrorMessage } from './errorNoise';

const DEDUPE_MS = 5 * 60 * 1000;
const CHUNK_RELOAD_KEY = 'loy.chunkReloadAt';
const RELOAD_GUARD_MS = 60 * 1000;

const reported = new Map<string, number>();

function report(
  event: string,
  level: 'warning' | 'error',
  summary: string,
  context: Record<string, unknown>,
): void {
  const fingerprint = `${event}|${summary.slice(0, 160)}||web`;
  const now = Date.now();
  if (now - (reported.get(fingerprint) ?? 0) < DEDUPE_MS) return;
  reported.set(fingerprint, now);
  void submitDiagnosticBatch([
    {
      fingerprint,
      event,
      level,
      summary: summary.slice(0, 1900),
      platform: 'web',
      context,
    },
  ]).catch(() => {
    // 未登录 / 无 Beta / 网络异常：静默（不打扰用户，不重试 —— 服务端已有 spool 语义的前端版留给后续批）。
  });
}

/** 节流后的整页重载（同一 key 60s 内只重载一次，防 chunk 失败循环刷新）。 */
function reloadOnce(key: string, reason: string): void {
  try {
    const last = Number(sessionStorage.getItem(key) ?? '0');
    if (Date.now() - last < RELOAD_GUARD_MS) {
      report('web_reload_skipped', 'warning', `reload 节流命中：${reason}`, {
        path: location.pathname,
      });
      return;
    }
    sessionStorage.setItem(key, String(Date.now()));
  } catch {
    // sessionStorage 不可用（隐私模式）⇒ 不重载，避免无保护循环。
    return;
  }
  report('web_auto_reload', 'warning', `自动重载：${reason}`, { path: location.pathname });
  location.reload();
}

/** 是否为「懒加载 chunk 拿不到」类错误（发版后旧 chunk 失效的典型形态）。 */
function isChunkLoadFailure(message: string): boolean {
  return /Failed to fetch dynamically imported module|ChunkLoadError|Importing a module script failed|Unable to preload CSS/i.test(
    message,
  );
}

/** 安装全局错误捕获（幂等：重复调用只装一次）。 */
export function installGlobalErrorReporting(): void {
  if (typeof window === 'undefined') return;
  const flag = '__loyGlobalErrorReportingInstalled';
  const holder = window as unknown as Record<string, unknown>;
  if (holder[flag]) return;
  holder[flag] = true;

  window.addEventListener('unhandledrejection', (ev) => {
    const reason = (ev as PromiseRejectionEvent).reason;
    const message =
      reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason ?? 'unknown');
    if (isChunkLoadFailure(message)) {
      // chunk 404：自动重载一次（新 index 会指向新 chunk）。
      reloadOnce(CHUNK_RELOAD_KEY, `chunk 加载失败：${message.slice(0, 120)}`);
      return;
    }
    // Axios 4xx = 用户输入/接口校验拒绝，UI 就地提示；不当作未捕获硬错误上报
    // （2026-12-12 发版闸 triage：生产长期挂 400 噪音；5xx/网络仍上报）。
    if (isNonActionableRejection(reason)) {
      return;
    }
    report('web_unhandled_rejection', 'error', message, {
      stack: reason instanceof Error ? (reason.stack ?? '').slice(0, 800) : '',
      path: location.pathname,
    });
  });

  window.addEventListener('error', (ev) => {
    const target = (ev as ErrorEvent).target as EventTarget | null;
    // 资源加载失败时 target 是元素（script/img/link），不是 window。
    if (target && target !== (window as unknown as EventTarget)) {
      const el = target as HTMLElement;
      if (el.tagName === 'SCRIPT') {
        const src = (target as HTMLScriptElement).src ?? '';
        if (isChunkLoadFailure(src) || /assets\//.test(src)) {
          reloadOnce(CHUNK_RELOAD_KEY, `script 加载失败：${src.slice(-80)}`);
          return;
        }
        report('web_script_load_failed', 'error', `script 加载失败：${src.slice(0, 300)}`, {
          path: location.pathname,
        });
      }
      return;
    }
    const message = (ev as ErrorEvent).message || 'unknown error';
    // 跨域脚本被浏览器脱敏成 `Script error.`：无堆栈/文件名，上报也无法归因。
    if (isOpaqueScriptErrorMessage(message)) {
      return;
    }
    report('web_uncaught_error', 'error', message, {
      stack: ((ev as ErrorEvent).error as Error | undefined)?.stack?.slice(0, 800) ?? '',
      path: location.pathname,
    });
  });
}

/**
 * 监听 Service Worker 接管：**不再静默整页重载**（ADR-425 D4，2026-11-28）。
 *
 * 旧行为：新 SW `skipWaiting` + `clients.claim` ⇒ `controllerchange` ⇒ `location.reload()`。
 * 本项目一天可能多次发版，用户经常「打开页面 → 刚想点 → 整页闪回启动页」，交互全部丢失。
 * 现改为派发 `WEB_UPDATE_EVENT`，由常驻 `WebUpdateBanner` 提示「新版本已就绪」，
 * 用户点了才刷新（与版本探针同一交互口径：ADR-Web-017 的 2026-10-14 修订）。
 *
 * 首次安装不提示（`controller` 从 null 变为首个 SW 属正常安装，不需要刷新页面）。
 * chunk 404 的自愈重载保留在 `reloadOnce(CHUNK_RELOAD_KEY)`——那是坏路径，必须救。
 */
export function installServiceWorkerReload(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  if (!hadController) return;
  let notified = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (notified) return;
    notified = true;
    report('web_sw_updated', 'warning', 'Service Worker 新版本已接管（转提示刷新，不自动重载）', {
      path: location.pathname,
    });
    window.dispatchEvent(new CustomEvent(WEB_UPDATE_EVENT));
  });
}
