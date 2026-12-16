/**
 * ADR-487 / DBT-AI-003 ①：信念多世界先验包（`prior_bundle/v1` 文本）的宿主加载单点。
 *
 * Web 与 Windows（Tauri）共用同一入口；主窗（`battleCore.ts::installBundledPrior` /
 * `assistantBattleMirror.ts::ensureAdvisorBeliefInstalled`）与 Worker init（经
 * `loadAdvisorBeliefWorkerPayload().priorJson`）读取同一份结果（模块级缓存，一次读取）：
 * - 非 Tauri：fetch 随包静态资源 `data/prior.json`（Web 口径；404/空文件即缺失）；
 * - Tauri：`invoke('read_prior_bundle')` 向主进程读取当前生效数据包的先验包文本
 *   （与原生 `PriorStore` 同一 `resolved_prior_path` 单点：热更包优先、其次内置
 *   `assets/seed_data/prior.json`）。Tauri 静态资产服务层不含数据包文件，故不再走 http。
 *
 * 缺失/读取失败 ⇒ 返回 `reason`（显式降级，不伪造先验）：wasm 内先验保持未安装，信念
 * 采样按 `skills:prior_missing_uniform_learnable` 等降级码报告；主窗与 Worker 拿到同一
 * 结果，两侧口径一致。
 */
import { assetUrl } from '../utils/assetPath';

export interface BundledPriorLoad {
  /** `prior_bundle/v1` 原文（缺失/失败时无此字段）。 */
  json?: string;
  /** 缺失/失败原因码（成功时无此字段；诊断日志与主窗/Worker 对账用）。 */
  reason?: string;
}

/** Rust 命令名（与 `desktop/src-tauri/src/data_pack_updater.rs` 的 `#[tauri::command] fn` 一致）。 */
const READ_PRIOR_BUNDLE_COMMAND = 'read_prior_bundle';

interface TauriInternals {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

/** 探测 Tauri 运行时（与 `netBytes.ts` / `damageCore.ts` 同口径）。 */
function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function tauriInvoke(): TauriInternals['invoke'] | null {
  try {
    if (typeof window === 'undefined') return null;
    const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
      .__TAURI_INTERNALS__;
    if (internals && typeof internals.invoke === 'function') {
      return internals.invoke.bind(internals);
    }
    return null;
  } catch {
    return null;
  }
}

async function readPriorFromHost(): Promise<BundledPriorLoad> {
  if (isTauriRuntime()) {
    const invoke = tauriInvoke();
    // Tauri 运行时但桥不可用：显式降级（不得回退 http——Tauri 静态层不含数据包文件）。
    if (!invoke) return { reason: 'tauri_invoke_unavailable' };
    try {
      const raw = await invoke(READ_PRIOR_BUNDLE_COMMAND);
      if (typeof raw === 'string' && raw.trim()) return { json: raw };
      return { reason: raw == null ? 'tauri_prior_missing' : 'tauri_prior_empty' };
    } catch (e) {
      return { reason: `tauri_prior_read_failed:${String(e)}` };
    }
  }
  try {
    const url = assetUrl('data/prior.json');
    if (!url) return { reason: 'web_prior_url_missing' };
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return { reason: `web_prior_http_${res.status}` };
    const text = await res.text();
    return text.trim() ? { json: text } : { reason: 'web_prior_empty' };
  } catch (e) {
    return { reason: `web_prior_fetch_failed:${String(e)}` };
  }
}

let priorPromise: Promise<BundledPriorLoad> | null = null;

/** 加载当前宿主可用的先验包文本（一次缓存；主窗与 Worker 同源）。 */
export function loadBundledPriorJson(): Promise<BundledPriorLoad> {
  if (!priorPromise) priorPromise = readPriorFromHost();
  return priorPromise;
}

/** 测试用：清空缓存（生产路径不调用）。 */
export function __resetBundledPriorCacheForTests(): void {
  priorPromise = null;
}
