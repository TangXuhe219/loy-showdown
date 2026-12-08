/**
 * 桌面端 AI 军师档位的跨窗同步（ADR-071 D1 · 2026-12-08 · #75）。
 *
 * 为什么需要：主窗 / 浮窗分属独立的 WebView2 数据目录，localStorage 不共享；而档位
 * （`@web/core/advisorMode`）只读写 localStorage ⇒ 设置页选的档位浮窗看不到（2026-12-08
 * 候选包实测复现：设置页选「讲解」4 秒后浮窗 profile 里没有档位键）。面板形态
 * （`assistantPanelForm.ts`）与浮窗字号当时为同一原因下沉 Rust 单源 + 广播，本模块照同一范式。
 *
 * 当前实际实现效果：
 * - 真相源 = Rust `assistant_mode.json` 的 `advisorMode` 键。文件里没有 = 用户从没在桌面端
 *   选过；缺省规则仍只在 `readAdvisorMode()`，不在升级时把缺省值固化成一条显式记录。
 * - `writeAdvisorModeSynced(mode)`：桌面端统一写入口——先写本窗 localStorage（本窗的同步
 *   读点立即生效），再交 Rust 落盘 + 广播给全部窗口。无 Tauri（web 预览）时只剩本地写入。
 * - `syncAdvisorModeFromHost(role)`：各窗挂载时调用一次。Rust 有记录 ⇒ 镜像到本窗 localStorage；
 *   没有记录、本窗是主窗、且本窗 localStorage 里有显式选择 ⇒ 替用户把已有选择交上去（升级后
 *   的迁移）。浮窗从不上传：它那份存储里只有自己的缺省或快捷切换留下的值。
 * - `subscribeAdvisorMode(handler)`：订阅 Rust 广播；收到后先镜像到本窗 localStorage 再回调。
 *   调用方应**先订阅、再 `syncAdvisorModeFromHost`**：拉取时 Rust 还没记录、随后主窗才上传的
 *   情形，靠这条订阅补上，不会漏。
 * - 拉取失败（无 Tauri / 命令不可用 / 存储只读）：保持本窗现状，不抛、不阻断渲染。
 *
 * ✅ 符合 L1-003（`planAdvisorModeSync` 是无 IO 的纯判定）、L1-016（档位单点持久化在 Rust，
 *   本窗 localStorage 只是镜像）、L1-019（没选过就是没选过，不写一条假的显式记录）
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { readExplicitAdvisorMode, writeAdvisorMode, type AdvisorMode } from '@web/core/advisorMode';
import { EV_ASSISTANT_ADVISOR_MODE } from './assistantCapture';

/** 本窗在跨窗同步里的角色：主窗可以替用户上传已有选择，浮窗不行。 */
export type AdvisorModeWindowRole = 'main' | 'overlay';

/** 三档之一才有效；其余一律 null。 */
export function normalizeAdvisorMode(v: unknown): AdvisorMode | null {
  return v === 'local' || v === 'explain' || v === 'deep' ? v : null;
}

export interface AdvisorModeSyncPlan {
  /** 要镜像到本窗 localStorage 的档位（Rust 有记录时）。 */
  mirror: AdvisorMode | null;
  /** 要替用户上传给 Rust 的档位（Rust 没记录、本窗是主窗、本窗有显式选择时）。 */
  upload: AdvisorMode | null;
}

/** 纯判定（无 IO）：本窗挂载时该怎么和 Rust 对齐档位。Rust 有记录就以它为准。 */
export function planAdvisorModeSync(
  hostMode: unknown,
  localExplicit: AdvisorMode | null,
  role: AdvisorModeWindowRole,
): AdvisorModeSyncPlan {
  const host = normalizeAdvisorMode(hostMode);
  if (host) return { mirror: host, upload: null };
  if (role === 'main' && localExplicit) return { mirror: null, upload: localExplicit };
  return { mirror: null, upload: null };
}

function invokeSet(mode: AdvisorMode): Promise<unknown> {
  try {
    return invoke<string>('assistant_advisor_mode_set', { mode });
  } catch (err) {
    // 无 Tauri 时 `invoke` 同步抛；统一成拒绝，交给调用方兜底
    return Promise.reject(err);
  }
}

/** 桌面端统一写入口：本窗 localStorage + Rust 落盘 + 广播。 */
export function writeAdvisorModeSynced(mode: AdvisorMode): void {
  writeAdvisorMode(mode);
  void invokeSet(mode).catch(() => {
    // 无 Tauri / 存储只读：本窗已生效，其它窗等下一次成功写入
  });
}

/** 各窗挂载时调用一次：与 Rust 对齐（镜像 / 上传）。失败保持本窗现状。 */
export async function syncAdvisorModeFromHost(role: AdvisorModeWindowRole): Promise<void> {
  try {
    const host = await invoke<string | null>('assistant_advisor_mode_get');
    const plan = planAdvisorModeSync(host, readExplicitAdvisorMode(), role);
    if (plan.mirror) writeAdvisorMode(plan.mirror);
    if (plan.upload) await invokeSet(plan.upload);
  } catch {
    // 无 Tauri / 命令不可用：保持本窗现状
  }
}

/**
 * 订阅 Rust 广播（跨窗唯一通路）：收到后先镜像到本窗 localStorage，再回调。返回取消函数。
 * 载荷不是三档之一 ⇒ 忽略（不改本窗任何状态）。
 */
export function subscribeAdvisorMode(handler?: (mode: AdvisorMode) => void): () => void {
  let dispose: (() => void) | undefined;
  void listen<{ mode?: unknown }>(EV_ASSISTANT_ADVISOR_MODE, (e) => {
    const mode = normalizeAdvisorMode(e.payload?.mode);
    if (!mode) return;
    writeAdvisorMode(mode);
    handler?.(mode);
    })
    .then((un) => {
      dispose = un;
    })
    .catch(() => {
      // 无 Tauri：订阅不上，本窗仍可按自己的 localStorage 工作
    });
  return () => dispose?.();
}
