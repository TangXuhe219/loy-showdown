/**
 * 浮窗宽度偏好解析（ADR-399 · 2026-11-24）——纯函数，零依赖，可脱离 Tauri 单测。
 *
 * 为什么需要迁移（而不是只改默认值）：
 * v1 偏好用 `Math.max(saved, 760)` 把**所有**用户的宽度强制抬到 ≥760 并落盘——那是
 * 「下限」语义，单改常量对已存 760 的用户无效（760 仍 ≥ 任何新默认）。
 * v2 做一次性迁移：v1 值**恰等于旧迁移值 760** 的（= 当年被程序抬上去的，不是用户手拖）
 * 降回 440；其余（用户自己拖宽/拖窄的）一律尊重。
 *
 * ★ 必须与 Rust `assistant_overlay.rs::OVERLAY_WIDTH`（建窗初值）同值，否则建窗 760
 * 再被 JS 收窄会闪一下。
 */

export const OVERLAY_WIDTH_PREF_KEY = 'loyshowdown_desktop_assistant.overlay.width.v1';
export const OVERLAY_WIDTH_MIGRATED_KEY = 'loyshowdown_desktop_assistant.overlay.width.v2';

/** 当年 v1 强制抬到的下限（= 迁移判别值）。 */
export const OVERLAY_WIDTH_LEGACY_FLOOR = 760;
/** 单列布局下的默认宽（技能区上下排布、每块单列逐行后不再需要 760）。 */
export const OVERLAY_WIDTH_DEFAULT = 440;
/** 可拖下限（= Rust 建窗 `min_inner_size` 的 280）。 */
export const OVERLAY_WIDTH_MIN = 280;

/** 极简存储接口（`localStorage` 的子集），便于单测注入。 */
export interface WidthPrefStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface OverlayWidthResolution {
  /** 本次应生效的宽度（逻辑像素）。 */
  effective: number;
  /** 是否对偏好键做了写入（迁移/兜底），供调用方留痕。 */
  wrotePreference: boolean;
  /** 是否本次执行了 v2 迁移。 */
  migrated: boolean;
}

/**
 * 解析浮窗宽度偏好：读 v1 偏好 → （首次）v2 迁移 → 钳到下限。
 *
 * 规则：
 * - 无偏好 / 脏值 / 低于下限 ⇒ 默认 440；
 * - 恰等于 760（v1 程序抬上去的）⇒ 440（**仅首次**，写 v2 标记后不再执行）；
 * - 其余一律尊重用户（含 350 / 600 / 900 等任意值）；
 * - 迁移后用户再拖宽/拖窄，重启保持（幂等：标记已存在即跳过迁移）。
 */
export function resolveOverlayWidth(store: WidthPrefStore): OverlayWidthResolution {
  const raw = store.getItem(OVERLAY_WIDTH_PREF_KEY);
  const savedRaw = Number(raw ?? '');
  let saved = savedRaw;
  let migrated = false;
  let wrotePreference = false;

  if (store.getItem(OVERLAY_WIDTH_MIGRATED_KEY) !== '1') {
    migrated = true;
    if (!Number.isFinite(savedRaw) || savedRaw < OVERLAY_WIDTH_MIN) {
      saved = OVERLAY_WIDTH_DEFAULT;
    } else if (savedRaw === OVERLAY_WIDTH_LEGACY_FLOOR) {
      saved = OVERLAY_WIDTH_DEFAULT;
    }
    if (saved !== savedRaw) {
      store.setItem(OVERLAY_WIDTH_PREF_KEY, String(saved));
      wrotePreference = true;
    }
    store.setItem(OVERLAY_WIDTH_MIGRATED_KEY, '1');
  }

  const effective =
    Number.isFinite(saved) && saved >= OVERLAY_WIDTH_MIN ? saved : OVERLAY_WIDTH_DEFAULT;
  if (effective !== saved) {
    store.setItem(OVERLAY_WIDTH_PREF_KEY, String(effective));
    wrotePreference = true;
  }
  return { effective, wrotePreference, migrated };
}
