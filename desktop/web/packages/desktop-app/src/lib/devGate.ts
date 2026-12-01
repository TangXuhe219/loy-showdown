/**
 * 开发者模式启动闸（ADR-438 D2 · 由 2026-10-25 的启动资格闸拆分迁移）。
 *
 * 背景：beta 闸已整体退役（ADR-438 D1：助手能力 = 平台能力，恒可用）。开发者模式
 * （ADR-323）**保留**——协议开发者视图 / 视觉对账窗只对维护者开放，种子逻辑在此。
 *
 * 口径：
 * - 账号门禁：`account.role` ∈ {admin, maintainer} 才下发 `assistant_set_dev_allowed(true)`
 *   （与原启动闸旧服务端兼容分支的角色判定一致）；其余一律 false（fail-closed）；
 * - 无 access token（未登录/离线）：一律 false —— 可接受：开发者模式只是维护者诊断面，
 *   普通用户与离线场景都不需要它（ADR-438 §2 D2）；
 * - 登录 / 登出 / 换账号即时重算；另有 30 分钟轮询重算（token 过期/续期后不掉队）；
 * - 本闸只控调试入口可见性，不是安全边界（同 ADR-323）。
 */
import { invoke } from '@tauri-apps/api/core';
import { getAccessToken, useAuthStore } from '@web/stores/authStore';
import { diagLog } from './assistantCapture';

/** 在线复查间隔：30 分钟（与原启动闸同频）。 */
const RECHECK_MS = 30 * 60 * 1000;

/** 已下发的开发者模式态（null = 尚未确认；消费方按 false 处理）。 */
let devApplied: boolean | null = null;
let timer: number | null = null;
let authUnsubscribe: (() => void) | null = null;
/** 下发串行链：账号切换的并发复查不能「后发的旧态」盖掉新态。 */
let applyChain: Promise<void> = Promise.resolve();
const listeners = new Set<(allowed: boolean | null) => void>();

/** 服务端签发角色中属维护者的一档（ADR-323：普通玩家为 user/player）。 */
function isStaffRole(role: string | undefined): boolean {
  return role === 'admin' || role === 'maintainer';
}

/** 由本地账号态推导开发者模式（无 token ⇒ false，离线 fail-closed）。 */
function resolveDevAllowed(): boolean {
  if (!getAccessToken()) return false;
  return isStaffRole(useAuthStore.getState().account?.role);
}

function enqueueApply(fn: () => Promise<void>): Promise<void> {
  const next = applyChain.then(fn, fn);
  applyChain = next.catch(() => undefined);
  return next;
}

/** 下发开发者模式态到 Rust（幂等；失败只留痕）。 */
async function applyDevState(developerMode: boolean, reason: string): Promise<void> {
  devApplied = developerMode;
  for (const fn of listeners) fn(developerMode);
  diagLog('dev', `开发者模式=${developerMode ? '开启' : '关闭'}（${reason}）`);
  try {
    await invoke('assistant_set_dev_allowed', { allowed: developerMode });
  } catch (e) {
    // 非 Tauri 环境 / 旧壳无该命令：保持 Rust 侧默认拒绝。
    diagLog('dev', `Rust 开发者模式下发失败：${String(e)}`);
  }
}

/** 重算并按需下发（串行化；幂等）。 */
export function refreshDevGate(reason: string): Promise<void> {
  return enqueueApply(() => applyDevState(resolveDevAllowed(), reason));
}

/** 当前已下发的开发者模式态（null = 尚未确认；消费方按 false 处理）。 */
export function readDevAllowed(): boolean | null {
  return devApplied;
}

/** 订阅开发者模式变化（立即回调当前值；返回退订函数）。 */
export function subscribeDevAllowed(fn: (allowed: boolean | null) => void): () => void {
  listeners.add(fn);
  fn(devApplied);
  return () => {
    listeners.delete(fn);
  };
}

/** 启动闸（main.tsx 播种门之后调用；幂等）。 */
export function startDevGate(): void {
  if (timer !== null) return;
  // 账号态跟登录走：登录/登出/换账号都重算。
  authUnsubscribe = useAuthStore.subscribe((state, prev) => {
    if ((state.account?.id ?? null) !== (prev.account?.id ?? null)) {
      void refreshDevGate('auth');
    }
  });
  timer = window.setInterval(() => void refreshDevGate('interval'), RECHECK_MS);
  void refreshDevGate('boot');
}

// 预留：测试/热更新场景手动退订（正常进程生命周期内不退订）。
export function stopDevGate(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
  authUnsubscribe?.();
  authUnsubscribe = null;
}
