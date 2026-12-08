/**
 * ADR-223 D1 二次修订（2026-10-30）· 面板形态真相源（设置页 ↔ 浮窗 ↔ 技能池窗共用）。
 *
 * 两档：`hud` = 全屏分散叠层（信息块贴游戏 UI）+ 敌方技能池独立窗 /
 *       `full` = 完整面板（三页 IA）。
 *
 * **持久化已下沉 Rust**（`assistant_mode.json` 的 `panelForm` 键）：
 * 三个 WebView2 profile 已各自隔离（主窗 / overlay_webview / skillpool_webview），
 * localStorage 在三处是三份独立副本 ⇒ 设置页改档浮窗不跟、重启回旧档。
 * 本模块保留内存缓存 + 兼容旧 localStorage（仅作 **web 预览/无 Tauri** 兜底，
 * 不再是真相源），跨窗同步一律走 Rust 广播 `EV_ASSISTANT_PANEL_FORM`。
 */
import { emit, listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { EV_ASSISTANT_PANEL_FORM } from './assistantCapture';

export type PanelForm = 'hud' | 'full';

/** 旧 localStorage 键（仅 web 预览兜底读取，不再写入真相）。 */
export const PANEL_FORM_KEY = 'loyshowdown_desktop_assistant.overlay.panelForm';

/** 进程内缓存（读取方是同步 API：渲染首帧不能等 IPC 往返）。 */
let cachedForm: PanelForm | null = null;

function normalize(v: unknown): PanelForm {
  return v === 'hud' ? 'hud' : 'full';
}

/** 同步读缓存；未加载过则按 web 预览兜底（Tauri 下请先 `loadPanelForm()`）。 */
export function readPanelForm(): PanelForm {
  if (cachedForm) return cachedForm;
  try {
    return normalize(localStorage.getItem(PANEL_FORM_KEY));
  } catch {
    return 'full';
  }
}

/** 从 Rust 拉真相（各 webview 挂载时调用一次）。失败保持缓存/缺省，不阻断渲染。 */
export async function loadPanelForm(): Promise<PanelForm> {
  try {
    cachedForm = normalize(await invoke<string>('assistant_panel_form_get'));
  } catch {
    cachedForm = readPanelForm();
  }
  return cachedForm;
}

/** 本地缓存更新（收到广播时调用，避免监听方各自维护一份）。 */
export function cachePanelForm(form: PanelForm): void {
  cachedForm = form;
}

/**
 * 写档位：Rust 落盘 + 广播（三个窗都收得到）；无 Tauri 时退化为本地广播。
 * 返回写入后的归一值，调用方可直接 setState。
 */
export async function writePanelForm(
  form: PanelForm,
  opts?: { preview?: boolean; source?: string },
): Promise<PanelForm> {
  cachedForm = form;
  try {
    await invoke('assistant_panel_form_set', { form, source: opts?.source ?? '?' });
  } catch {
    // 无 Tauri（web 预览/单测）：退化为本地广播，行为可预期
    void emit(EV_ASSISTANT_PANEL_FORM, {
      form,
      preview: opts?.preview === true,
      source: opts?.source ?? '?',
    }).catch(() => {});
  }
  return form;
}

/**
 * 订阅 Rust 广播（跨 profile 唯一通路）。返回取消函数。
 * `preview` 字段保留给 dev 预览态（不落盘、只影响本窗旁路）。
 */
export function subscribePanelForm(
  handler: (form: PanelForm, preview: boolean, source: string) => void,
): () => void {
  let unlisten: (() => void) | undefined;
  let disposed = false;
  void listen<{ form?: string; preview?: boolean; source?: string }>(
    EV_ASSISTANT_PANEL_FORM,
    (e) => {
      const form = normalize(e.payload?.form);
      cachedForm = form;
      handler(form, e.payload?.preview === true, e.payload?.source ?? '?');
    },
  )
    .then((un) => {
      // 取消先于订阅就绪（React StrictMode 的「挂载 → 清理 → 再挂载」）：就绪后立刻注销，不留重复监听
      if (disposed) un();
      else unlisten = un;
    })
    .catch(() => {
      // 无 Tauri（web 预览 / 单测）：订阅不上，调用方仍可按本地缓存工作
    });
  return () => {
    disposed = true;
    unlisten?.();
    unlisten = undefined;
  };
}


// ── ADR-223：HUD 交互修饰键（按住临时接管点击）──────────────────────────────

/** 可选修饰键（虚拟键码；与 Rust `overlay_set_interact_modifier` 同口径）。 */
export type InteractModifier = 'Alt' | 'Ctrl' | 'Shift' | 'None';
const MODIFIER_VK: Record<Exclude<InteractModifier, 'None'>, number> = {
  Alt: 0x12,
  Ctrl: 0x11,
  Shift: 0x10,
};
const MOD_KEY = 'loyshowdown_desktop_assistant.overlay.interactModifier';

/** 读当前交互修饰键（缺省 Alt——2026-10-29 用户认可）。 */
export function readInteractModifier(): InteractModifier {
  try {
    const v = localStorage.getItem(MOD_KEY);
    if (v === 'Alt' || v === 'Ctrl' || v === 'Shift' || v === 'None') return v;
  } catch {
    /* ignore */
  }
  return 'Alt';
}

/** 写并同步 Rust（0 = 禁用按住交互）。 */
export function writeInteractModifier(v: InteractModifier): void {
  try {
    localStorage.setItem(MOD_KEY, v);
  } catch {
    /* ignore */
  }
  const vk = v === 'None' ? 0 : MODIFIER_VK[v];
  void invoke('overlay_set_interact_modifier', { vk }).catch(() => {});
}
