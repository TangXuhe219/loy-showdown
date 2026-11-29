/**
 * 本机精灵盒子快照桥（ADR-295）：只在 Windows 桌面壳（Tauri）里可用。
 *
 * 探测方式与 `wasm/damageCore.ts` 同款：**一次探测、永久缓存**——非 Tauri 环境
 * 直接返回 `null`（而不是空对象/空数组），调用方据此区分「浏览器/旧壳」与
 * 「采到了但确实是空的」（L1-019）。
 *
 * 命令面（`desktop/src-tauri/src/assistant_protocol_capture.rs`）：
 * - `assistant_protocol_pet_box` 当前累积器快照；
 * - `assistant_pet_box_load`   最近一份本地落盘快照；
 * - `assistant_pet_box_save`   落盘当前快照（最近 3 份滚动）；
 * - `assistant_pet_box_reset`  显式清空累积器（不影响对局域缓存）。
 */
import { parsePetBoxSnapshot, type PetBoxSnapshot } from '../api/petBox';

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

let cachedInvoke: InvokeFn | null | undefined;

function tauriInvoke(): InvokeFn | null {
  if (cachedInvoke !== undefined) return cachedInvoke;
  if (typeof window === 'undefined') {
    cachedInvoke = null;
    return cachedInvoke;
  }
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } })
    .__TAURI_INTERNALS__;
  cachedInvoke = typeof internals?.invoke === 'function' ? (internals.invoke as InvokeFn) : null;
  return cachedInvoke;
}

/** 当前环境是否具备本机采集能力（Windows 桌面壳）。 */
export function hasLocalPetBoxSource(): boolean {
  return tauriInvoke() !== null;
}

/** 本次进程内累积的实时快照（无采集能力 / 命令缺席 ⇒ `null`）。 */
export async function fetchLivePetBox(): Promise<PetBoxSnapshot | null> {
  const invoke = tauriInvoke();
  if (!invoke) return null;
  try {
    return parsePetBoxSnapshot(await invoke<string>('assistant_protocol_pet_box'));
  } catch {
    return null;
  }
}

/** 最近一份本地落盘快照（重启应用后仍可看上次采集结果）。 */
export async function loadSavedPetBox(): Promise<PetBoxSnapshot | null> {
  const invoke = tauriInvoke();
  if (!invoke) return null;
  try {
    return parsePetBoxSnapshot(await invoke<string | null>('assistant_pet_box_load'));
  } catch {
    return null;
  }
}

/** 落盘当前快照；返回写入路径（失败/无能力 ⇒ `null`，由调用方决定是否提示）。 */
export async function savePetBox(): Promise<string | null> {
  const invoke = tauriInvoke();
  if (!invoke) return null;
  try {
    return await invoke<string>('assistant_pet_box_save');
  } catch {
    return null;
  }
}

/** 清空实时累积器（重采前调用；本地已落盘的历史快照不受影响）。 */
export async function resetPetBox(): Promise<boolean> {
  const invoke = tauriInvoke();
  if (!invoke) return false;
  try {
    await invoke<void>('assistant_pet_box_reset');
    return true;
  } catch {
    return false;
  }
}
