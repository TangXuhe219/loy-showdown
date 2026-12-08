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
 * - **写入转交是窗口级的，不挑组件**：`@web/core/advisorMode::writeAdvisorMode` 是全仓唯一的档位写入口
 *   （设置页、浮窗快捷开关、自对战页军师区、Web 设置页都调它），写完会广播一个本窗 DOM 事件；
 *   桌面端每个窗口的根（`main.tsx` / `OverlayRoot.tsx`）用 `installAdvisorModeBridge` 监听这个事件，
 *   把这次写入转交 Rust 落盘 + 广播给全部窗口。所以不需要逐个组件改用别的写法，新增写点也不必再接线。
 *   （第一版要求设置页和浮窗改调专用写入口，漏了桌面壳里挂着的自对战页 `LlmAdvisorSection`——
 *   独立复核查出后改成了现在这样。）
 * - **镜像不回传**：把 Rust 的值镜像进本窗存储走 `mirrorAdvisorMode`（只写存储、不发事件），不会再转交
 *   Rust，也就不会「广播 → 镜像 → 转交 → 再广播」循环。
 * - `syncAdvisorModeFromHost(role)`：各窗挂载时调用一次。Rust 有记录 ⇒ 镜像到本窗 localStorage；
 *   没有记录、本窗是主窗、且本窗 localStorage 里有显式选择 ⇒ 替用户把已有选择交上去（升级后的
 *   迁移）。浮窗从不上传：它那份存储里可能只有旧版本快捷开关留下的值，要不要采用由主窗裁决（见下）。
 * - **旧版本留在浮窗存储里的选择**：升级前浮窗里的「深度」开关只写浮窗自己的存储。升级后如果主窗也没
 *   选过、Rust 也没有记录，就没有人迁移它 ⇒ 设置页显示「纯本地 · 零上传」，浮窗却仍按旧选择在跑。
 *   所以主浮窗面板把本窗的显式选择报给主窗（`EV_ASSISTANT_ADVISOR_LEGACY_REPORT`），主窗统一裁决
 *   （`adoptReportedAdvisorMode`）：Rust 已有记录 ⇒ 不动；主窗自己有显式选择 ⇒ 上传主窗的（主窗存储里的
 *   选择优先于浮窗报上来的——设置页和自对战页快捷开关写的都算主窗的）；否则采用浮窗报上来的。两处都
 *   没有 ⇒ 什么都不发生。**只有主浮窗面板上报**（`reportsLegacyChoice`）：用户只可能在它里面切档；卡片
 *   HUD / 技能池 / 野怪卡小窗里存的是镜像，让它们也上报只会多出「各窗存量不一致时谁先到采用谁」。
 *   两个方向各发一次、都是先挂好监听再发（握手），所以不论主窗和浮窗谁先启动，至少一条能送达。
 * - `subscribeAdvisorMode(handler)`：订阅 Rust 广播；收到后先镜像到本窗 localStorage 再回调。
 *   调用方应**先订阅、再 `syncAdvisorModeFromHost`**：拉取时 Rust 还没记录、随后别的窗才上传的情形，
 *   靠这条订阅补上，不会漏（`installAdvisorModeBridge` 已按这个顺序做）。取消函数在订阅尚未就绪时
 *   调用也生效（就绪后立即注销）——React StrictMode 下 effect 是「挂载 → 清理 → 再挂载」，否则会留下
 *   重复监听。
 * - 失败态（无 Tauri / 命令不可用 / 存储只读）：保持本窗现状，不抛、不阻断渲染。
 *
 * ✅ 符合 L1-003（`planAdvisorModeSync` 是无 IO 的纯判定）、L1-016（档位单点持久化在 Rust，
 *   本窗 localStorage 只是镜像；写入入口全仓只有 `writeAdvisorMode` 一个）、
 *   L1-019（没选过就是没选过，不写一条假的显式记录）
 */
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import {
  ADVISOR_MODE_WRITTEN_EVENT,
  mirrorAdvisorMode,
  readAdvisorMode,
  readExplicitAdvisorMode,
  type AdvisorMode,
} from '@web/core/advisorMode';
import {
  EV_ASSISTANT_ADVISOR_LEGACY_REPORT,
  EV_ASSISTANT_ADVISOR_LEGACY_REQUEST,
  EV_ASSISTANT_ADVISOR_MODE,
} from './assistantCapture';

/** 本窗在跨窗同步里的角色：主窗负责替用户上传已有选择、裁决浮窗报来的旧选择；浮窗只上报。 */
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

/** 各窗挂载时调用一次：与 Rust 对齐（镜像 / 上传）。失败保持本窗现状。 */
export async function syncAdvisorModeFromHost(role: AdvisorModeWindowRole): Promise<void> {
  try {
    const host = await invoke<string | null>('assistant_advisor_mode_get');
    const plan = planAdvisorModeSync(host, readExplicitAdvisorMode(), role);
    if (plan.mirror) mirrorAdvisorMode(plan.mirror);
    if (plan.upload) await invokeSet(plan.upload);
  } catch {
    // 无 Tauri / 命令不可用：保持本窗现状
  }
}

/**
 * 订阅 Tauri 事件。返回取消函数与「订阅已就绪（或已确认订阅不上）」的信号：
 * 取消函数在订阅尚未就绪时调用也生效（就绪后立即注销）；需要「先挂监听、再发消息」的调用方等 `ready`。
 */
function subscribeEvent<T>(
  event: string,
  handler: (payload: T) => void,
): { dispose: () => void; ready: Promise<void> } {
  let unlisten: (() => void) | undefined;
  let disposed = false;
  const dispose = () => {
    disposed = true;
    unlisten?.();
    unlisten = undefined;
  };
  const ready = listen<{ payload?: T }>(event, (e) => handler((e.payload ?? {}) as T))
    .then((un) => {
      if (disposed) un();
      else unlisten = un;
    })
    .catch(() => {
      // 无 Tauri / 事件系统不可用：订阅不上，本窗仍可按自己的 localStorage 工作
    });
  return { dispose, ready };
}

/**
 * 订阅 Rust 广播（跨窗唯一通路）：收到后先镜像到本窗 localStorage（不回传 Rust），再回调。返回取消函数。
 * 载荷不是三档之一 ⇒ 忽略（不改本窗任何状态）。
 */
export function subscribeAdvisorMode(handler?: (mode: AdvisorMode) => void): () => void {
  return subscribeEvent<{ mode?: unknown }>(EV_ASSISTANT_ADVISOR_MODE, (payload) => {
    const mode = normalizeAdvisorMode(payload?.mode);
    if (!mode) return;
    mirrorAdvisorMode(mode);
    handler?.(mode);
  }).dispose;
}

/**
 * 把本窗里对 `writeAdvisorMode` 的调用转交 Rust（落盘 + 广播给全部窗口）。只认三档之一的载荷。
 * 写入方已经先写了本窗 localStorage，本窗的同步读点立即生效。Rust 写入失败（例如存储只读）时，这次
 * 选择只维持到下一次同步——再进一次设置页、或重启，都会回到 Rust 的记录（没有记录就回到缺省规则）。
 */
export function forwardAdvisorModeWrites(): () => void {
  const onWritten = (e: Event) => {
    const mode = normalizeAdvisorMode((e as CustomEvent<unknown>).detail);
    if (mode) void invokeSet(mode).catch(() => {});
  };
  window.addEventListener(ADVISOR_MODE_WRITTEN_EVENT, onWritten);
  return () => window.removeEventListener(ADVISOR_MODE_WRITTEN_EVENT, onWritten);
}

/**
 * 主窗裁决浮窗报来的显式档位（见文件头「旧版本留在浮窗存储里的选择」）：
 * - `kept`：Rust 已有记录，以它为准，什么都不写；
 * - `main`：Rust 没记录、主窗自己有显式选择 ⇒ 上传主窗的；
 * - `reported`：Rust 没记录、主窗也没选过 ⇒ 采用浮窗报上来的；
 * - `failed`：命令不可用，什么都不写。
 */
export async function adoptReportedAdvisorMode(
  reported: AdvisorMode,
): Promise<'kept' | 'main' | 'reported' | 'failed'> {
  // 主窗自己的显式选择在读 Rust 之前取：两个都是只读，先后无所谓，先取本窗的可以让后面的步骤不再依赖本窗状态
  const mine = readExplicitAdvisorMode();
  try {
    if (normalizeAdvisorMode(await invoke<string | null>('assistant_advisor_mode_get'))) return 'kept';
    await invokeSet(mine ?? reported);
    return mine ? 'main' : 'reported';
  } catch {
    return 'failed';
  }
}

/** 浮窗：把本窗存着的显式档位报给主窗（没选过就不报）。 */
function reportOwnExplicitChoice(): void {
  const explicit = readExplicitAdvisorMode();
  if (!explicit) return;
  void emit(EV_ASSISTANT_ADVISOR_LEGACY_REPORT, { mode: explicit }).catch(() => {});
}

export interface AdvisorModeBridgeOptions {
  /** 收到 Rust 广播并镜像之后回调（审计 / 诊断用）。 */
  onMirrored?: (mode: AdvisorMode) => void;
  /** 挂载时与 Rust 对齐之后回调（审计 / 诊断用），参数是对齐后本窗实际生效的档位。 */
  onSynced?: (mode: AdvisorMode) => void;
  /**
   * 本窗是否上报「旧版本留在本窗存储里的显式选择」（只对浮窗一侧有意义，缺省不上报）。
   * 只有主浮窗面板该传 true：用户只可能在它里面切档；其余浮窗族窗口（卡片 HUD / 技能池 / 野怪卡小窗）
   * 里存的是镜像，上报只会多出「各窗存量不一致时谁先到采用谁」。
   */
  reportsLegacyChoice?: boolean;
}

/**
 * 窗口根调用一次：转交本窗写入 + 订阅广播 + 与 Rust 对齐 + 旧选择的迁移握手。
 * 顺序固定为先订阅、后同步（不漏中间的广播）；主窗先挂好「应答」监听再问其它窗口，浮窗先挂好「询问」
 * 监听再上报。返回取消函数（卸载 / 测试用）。
 */
export async function installAdvisorModeBridge(
  role: AdvisorModeWindowRole,
  options: AdvisorModeBridgeOptions = {},
): Promise<() => void> {
  const disposers: Array<() => void> = [];
  disposers.push(forwardAdvisorModeWrites());
  const broadcast = subscribeEvent<{ mode?: unknown }>(EV_ASSISTANT_ADVISOR_MODE, (payload) => {
    const mode = normalizeAdvisorMode(payload?.mode);
    if (!mode) return;
    mirrorAdvisorMode(mode);
    options.onMirrored?.(mode);
  });
  disposers.push(broadcast.dispose);
  await broadcast.ready;
  if (role === 'main') {
    const reports = subscribeEvent<{ mode?: unknown }>(EV_ASSISTANT_ADVISOR_LEGACY_REPORT, (payload) => {
      const reported = normalizeAdvisorMode(payload?.mode);
      if (reported) void adoptReportedAdvisorMode(reported);
    });
    disposers.push(reports.dispose);
    await reports.ready;
    void emit(EV_ASSISTANT_ADVISOR_LEGACY_REQUEST).catch(() => {});
    await syncAdvisorModeFromHost('main');
  } else {
    if (options.reportsLegacyChoice === true) {
      const requests = subscribeEvent<Record<string, never>>(EV_ASSISTANT_ADVISOR_LEGACY_REQUEST, () => {
        reportOwnExplicitChoice();
      });
      disposers.push(requests.dispose);
      await requests.ready;
      reportOwnExplicitChoice();
    }
    await syncAdvisorModeFromHost('overlay');
  }
  options.onSynced?.(readAdvisorMode());
  return () => {
    for (const dispose of disposers) dispose();
  };
}
