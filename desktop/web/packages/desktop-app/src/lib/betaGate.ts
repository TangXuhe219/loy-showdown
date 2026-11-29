/**
 * Beta 启动闸（2026-10-25）。
 *
 * 背景：2026-10-18 的 entitlement 只在 React 路由守卫里消费，而 `main.tsx` 无条件启动
 * 助手后台服务（热键/自动循环/采样/上报）、Rust `setup` 无条件建球窗并起协议采集
 * ⇒ 未获批用户装上内测包即可用完整能力（门禁形同虚设）。
 *
 * 口径（与用户 2026-10-18「门禁放入口」一致，入口下沉到**能力启动点**）：
 * 1. 启动先查 `GET /beta/entitlement?platform=windows`，通过才启动后台服务；
 * 2. 结果同步给 Rust（`assistant_set_beta_allowed`）——球窗/协议采集/热键/浮窗由 Rust 收口；
 * 3. 登录/登出/换账号 + 每 30 分钟复查；撤销即停循环并收球；
 * 4. 离线兜底：7 天内的「已通过」缓存可放行（内测用户离线仍能打），否则按未通过处理。
 *
 * 2026-11-09（ADR-323）：同一轮资格查询额外下发 `developerMode`（服务端只对
 * admin/maintainer 置 true），用于协议开发者视图/视觉对账窗的账号门禁。
 * **开发者模式不享受离线缓存**：查询失败/无 token 一律 false（严格 fail-closed）；
 * 服务端不可达时普通用户与开发者都看不到调试入口。
 *
 * 说明：本闸是客户端防线（可被改包绕过）；不可绕过的是服务端
 * `services/beta_gate.rs`（样本/账本/军师/安装包端点 403）。
 */
import { invoke } from '@tauri-apps/api/core';
import { readEntitlement } from './entitlementCompat';
import { getAccessToken, useAuthStore } from '@web/stores/authStore';
import { diagLog, syncAssistantConfigToRust } from './assistantCapture';
import { startAssistantBackgroundServices } from './assistantBackgroundBoot';
import { getAssistantAutoLoopState, stopAssistantAutoLoop } from './assistantAutoPoller';

const CACHE_KEY = 'loy_beta_entitlement_v1';
/** 离线缓存有效期：7 天（已通过才缓存；过期即按未通过处理）。 */
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 在线复查间隔：30 分钟（撤销/过期最迟半小时内收回能力）。 */
const RECHECK_MS = 30 * 60 * 1000;

interface BetaCache {
  allowed: boolean;
  checkedAt: number;
}

/** 已下发的授权态（null = 尚未确认）。 */
let applied: boolean | null = null;
/** 已下发的开发者模式态（null = 尚未确认；只有服务端 staff 才为 true）。 */
let devApplied: boolean | null = null;
/** 助手后台服务是否已启动（幂等门）。 */
let servicesStarted = false;
let timer: number | null = null;
let authUnsubscribe: (() => void) | null = null;
let inflight: Promise<EntitlementState> | null = null;
/** 两态下发串行链：缓存路径与 boot 复查可能并发，串行化防「后发的旧态」盖掉新态。 */
let applyChain: Promise<void> = Promise.resolve();
/** 授权态订阅者（页面实时跟随放行/撤销，避免拿到过期快照）。 */
const listeners = new Set<(allowed: boolean | null) => void>();
/** 开发者模式订阅者（设置页据此显隐调试入口）。 */
const devListeners = new Set<(allowed: boolean | null) => void>();

interface EntitlementState {
  allowed: boolean;
  developerMode: boolean;
}

function enqueueApply(fn: () => Promise<void>): Promise<void> {
  const next = applyChain.then(fn, fn);
  // 单次失败不打断后续下发（各 apply 内部已自行 catch IPC 错误）。
  applyChain = next.catch(() => undefined);
  return next;
}

/**
 * 订阅授权态变化（2026-10-28 用户口径：未获批页面不得呈现「已可用」形态，
 * 页面据此实时替换为未开通提示）。注册时立即回调当前值；返回退订函数。
 */
export function onBetaGateChange(fn: (allowed: boolean | null) => void): () => void {
  listeners.add(fn);
  fn(applied);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * 订阅开发者模式变化（ADR-323）。只有服务端 staff 账号才会得到 true；
 * 未确认 / 查询失败 / 登出一律 false（fail-closed）。
 */
export function onDevModeChange(fn: (allowed: boolean | null) => void): () => void {
  devListeners.add(fn);
  fn(devApplied);
  return () => {
    devListeners.delete(fn);
  };
}

function readCache(): BetaCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BetaCache>;
    if (typeof parsed.allowed !== 'boolean' || typeof parsed.checkedAt !== 'number') return null;
    return { allowed: parsed.allowed, checkedAt: parsed.checkedAt };
  } catch {
    return null;
  }
}

function writeCache(allowed: boolean): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ allowed, checkedAt: Date.now() }));
  } catch {
    /* 存储不可用：仅影响离线兜底 */
  }
}

function cacheAllows(): boolean {
  const cache = readCache();
  return cache?.allowed === true && Date.now() - cache.checkedAt < CACHE_TTL_MS;
}

/**
 * 查询资格（服务端为准；beta 失败时按 7 天内「已通过」缓存兜底）。
 *
 * 开发者模式 **不吃缓存**：只有本次服务端响应明确 `developerMode === true` 才为 true。
 */
async function fetchAllowed(): Promise<EntitlementState> {
  if (!getAccessToken()) return { allowed: false, developerMode: false };
  try {
    const ent = await readEntitlement();
    const allowed = ent.allowed === true;
    // ADR-323：服务端字段优先。旧服务端（尚未部署 developerMode）用登录态里的
    // `/auth/me` 角色兜底——角色同样由服务端签发，普通玩家为 user/player，不会被放行；
    // 离线/请求失败仍严格 false（见 catch），兜底只覆盖「旧服务端在线响应」这一种情况。
    const role = useAuthStore.getState().account?.role;
    diagLog(
      'dev',
      `资格响应：allowed=${allowed} developerMode=${String(ent.developerMode)} role=${role ?? 'null'}`,
    );
    const legacyStaff =
      ent.developerMode === undefined && (role === 'admin' || role === 'maintainer');
    const developerMode = ent.developerMode === true || legacyStaff;
    if (legacyStaff) {
      diagLog('dev', '服务端未返回 developerMode，按账号角色兜底（旧服务端兼容）');
    }
    writeCache(allowed);
    return { allowed, developerMode };
  } catch {
    const cached = cacheAllows();
    diagLog('beta', `资格查询失败：${cached ? '按 7 天内缓存放行' : '按未通过处理'}`);
    diagLog('dev', '开发者模式查询失败：按未授权处理（fail-closed）');
    return { allowed: cached, developerMode: false };
  }
}

/**
 * 下发 beta 能力态（不含开发者模式；7 天离线缓存路径只走这里）。
 *
 * 拆开的理由：缓存路径固定 `allowed=true`、但对开发者模式**不应表态**（它不缓存）。
 * 若缓存路径也调 `assistant_set_dev_allowed(false)`，会与随后 boot 复查的 `true` 竞态，
 * 可能出现 JS 认为开发者模式已开、Rust 却已关的状态。
 */
async function applyBetaState(allowed: boolean, reason: string): Promise<void> {
  applied = allowed;
  for (const fn of listeners) fn(allowed);
  diagLog('beta', `授权态=${allowed ? '通过' : '未通过'}（${reason}）`);

  try {
    await invoke('assistant_set_beta_allowed', { allowed });
  } catch (e) {
    // 旧壳无该命令：Rust 侧仍是旧的「无条件启动」形态，不影响 JS 侧放行判定。
    diagLog('beta', `Rust 授权态下发失败：${String(e)}`);
  }

  if (allowed) {
    if (!servicesStarted) {
      servicesStarted = true;
      startAssistantBackgroundServices();
    }
    // 启动期热键注册被 Rust 闸拒绝过；授权后按当前配置补注册。
    try {
      await syncAssistantConfigToRust();
    } catch {
      /* 配置尚未播种：下次配置同步会重试 */
    }
    return;
  }

  if (servicesStarted) {
    servicesStarted = false;
    try {
      if (getAssistantAutoLoopState().running) {
        await stopAssistantAutoLoop('beta_revoked');
      }
    } catch (e) {
      diagLog('beta', `撤销时停止自动循环失败：${String(e)}`);
    }
  }
}

/** 下发开发者模式态（ADR-323；只由在线资格响应驱动，不读缓存）。 */
async function applyDevState(developerMode: boolean, reason: string): Promise<void> {
  devApplied = developerMode;
  for (const fn of devListeners) fn(developerMode);
  diagLog('dev', `开发者模式=${developerMode ? '开启' : '关闭'}（${reason}）`);
  try {
    await invoke('assistant_set_dev_allowed', { allowed: developerMode });
  } catch (e) {
    // 旧壳无该命令：保持 Rust 侧默认拒绝（新壳必须有此命令）。
    diagLog('dev', `Rust 开发者模式下发失败：${String(e)}`);
  }
}

/**
 * 把两态下发到 Rust 与 JS 两侧（幂等）。
 *
 * 顺序：先开发者模式再 beta 能力——授权时先开记录再起采集，撤销时先停记录/关窗再收能力。
 */
async function applyAllowed(allowed: boolean, developerMode: boolean, reason: string): Promise<void> {
  await applyDevState(developerMode, reason);
  await applyBetaState(allowed, reason);
}

/** 复查资格并同步两侧状态（并发去重）。 */
export async function refreshBetaGate(reason: string): Promise<boolean> {
  if (inflight) return (await inflight).allowed;
  inflight = (async () => {
    const state = await fetchAllowed();
    await enqueueApply(() => applyAllowed(state.allowed, state.developerMode, reason));
    return state;
  })();
  try {
    return (await inflight).allowed;
  } finally {
    inflight = null;
  }
}

/** 启动闸（main.tsx 播种门之后调用；幂等）。 */
export function startBetaGate(): void {
  if (timer !== null) return;
  // 资格跟账号走：登录/登出/换账号都重查。
  authUnsubscribe = useAuthStore.subscribe((state, prev) => {
    if ((state.account?.id ?? null) !== (prev.account?.id ?? null)) {
      // 账号加载可能正好落在 boot 资格请求飞行中：直接 refresh 会被 `inflight` 去重，
      // 复用「账号尚未加载」时的 developerMode=false，导致 admin 也一直开不了开发者模式。
      // 等当前请求结束再独立复查一次（ADR-323 实机 2026-11-10 定位）。
      void (async () => {
        if (inflight) {
          try {
            await inflight;
          } catch {
            /* 当前请求失败也继续独立复查 */
          }
        }
        await refreshBetaGate('auth');
      })();
    }
  });
  timer = window.setInterval(() => void refreshBetaGate('interval'), RECHECK_MS);
  // 先按 7 天缓存放行（离线可用，避免等网络超时才有悬浮球），再向服务端复查。
  // 缓存路径**只下发 beta 态**，不碰开发者模式（后者不吃缓存，等本轮在线响应）。
  if (cacheAllows()) {
    void enqueueApply(() => applyBetaState(true, 'cache'));
  }
  void refreshBetaGate('boot');
}

/** 当前已下发的授权态（null = 尚未确认）。 */
export function getBetaGateState(): boolean | null {
  return applied;
}

/** 当前已下发的开发者模式态（null = 尚未确认；页面消费按 false 处理）。 */
export function getDevModeState(): boolean | null {
  return devApplied;
}

/** 是否确认已通过（页面消费；未确认按未通过处理）。 */
export function isBetaGateAllowed(): boolean {
  return applied === true;
}

// 预留：测试/热更新场景手动退订（正常进程生命周期内不退订）。
export function stopBetaGate(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
  authUnsubscribe?.();
  authUnsubscribe = null;
}
