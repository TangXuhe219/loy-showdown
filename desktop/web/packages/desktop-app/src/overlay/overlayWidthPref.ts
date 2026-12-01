/**
 * 浮窗宽/高偏好解析（ADR-399 → ADR-436 D2 · 2026-12-01）——纯函数，零依赖，可脱离 Tauri 单测。
 *
 * 演进历史：
 * - v1：`Math.max(saved, 760)` 强制抬高；
 * - v2（ADR-399）：单列改版将旧抬高值 760 降回 440；
 * - v3（ADR-436 D2）：升级为「横宽默认 760×500（≥640 头像单行 + 敌我技能左右并排）↔ 窄竖（<640）」
 *   双布局自适应，并支持 8 向/斜向自由拖拽缩放与宽+高记忆。
 *   一次性 v3 迁移：仅将旧默认 `440`（及无偏好/脏值）升级至横宽默认 `760`，尊重用户自拖值。
 *
 * ★ 必须与 Rust `assistant_overlay.rs::OVERLAY_WIDTH / OVERLAY_HEIGHT_DEFAULT / OVERLAY_WIDTH_MIN / OVERLAY_MIN_HEIGHT`
 * 同值，避免建窗后再被 JS 跳变闪动。
 */

export const OVERLAY_WIDTH_PREF_KEY = 'loyshowdown_desktop_assistant.overlay.width.v1';
export const OVERLAY_HEIGHT_PREF_KEY = 'loyshowdown_desktop_assistant.overlay.height.v1';
export const OVERLAY_WIDTH_MIGRATED_KEY = 'loyshowdown_desktop_assistant.overlay.width.v3';

/** ADR-399 v2 时期的程序默认值（= v3 迁移判别值）。 */
export const OVERLAY_WIDTH_LEGACY_DEFAULT = 440;
/** ADR-436 D2 横宽双列默认宽（逻辑像素，≥640 触发横宽左右分栏）。 */
export const OVERLAY_WIDTH_DEFAULT = 760;
/** ADR-436 D2 横宽双列默认高（逻辑像素）。 */
export const OVERLAY_HEIGHT_DEFAULT = 500;
/** 可拖下限（= Rust 建窗 `min_inner_size` 340×280）。 */
export const OVERLAY_WIDTH_MIN = 340;
export const OVERLAY_HEIGHT_MIN = 280;
/** 可拖宽度上限（= Rust `OVERLAY_WIDTH_MAX` 1200）。 */
export const OVERLAY_WIDTH_MAX = 1200;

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
  /** 是否本次执行了 v3 迁移。 */
  migrated: boolean;
}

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
    } else if (savedRaw === OVERLAY_WIDTH_LEGACY_DEFAULT) {
      saved = OVERLAY_WIDTH_DEFAULT;
    }
    if (saved !== savedRaw) {
      store.setItem(OVERLAY_WIDTH_PREF_KEY, String(saved));
      wrotePreference = true;
    }
    store.setItem(OVERLAY_WIDTH_MIGRATED_KEY, '1');
  }

  const clamped =
    Number.isFinite(saved) && saved >= OVERLAY_WIDTH_MIN
      ? Math.min(OVERLAY_WIDTH_MAX, saved)
      : OVERLAY_WIDTH_DEFAULT;
  if (clamped !== saved) {
    store.setItem(OVERLAY_WIDTH_PREF_KEY, String(clamped));
    wrotePreference = true;
  }
  return { effective: clamped, wrotePreference, migrated };
}

/** 读取持久化的浮窗高度；无偏好/脏值 ⇒ 默认 500（ADR-436 D2）。 */
export function resolveOverlayHeight(store: WidthPrefStore): { effective: number; hasSaved: boolean } {
  const raw = store.getItem(OVERLAY_HEIGHT_PREF_KEY);
  const n = Number(raw ?? '');
  if (Number.isFinite(n) && n >= OVERLAY_HEIGHT_MIN) {
    return { effective: Math.round(n), hasSaved: true };
  }
  return { effective: OVERLAY_HEIGHT_DEFAULT, hasSaved: false };
}

/** 写入浮窗高度偏好（忽略过小/异常值）。 */
export function saveOverlayHeight(store: WidthPrefStore, height: number): void {
  if (!Number.isFinite(height) || height < OVERLAY_HEIGHT_MIN) return;
  store.setItem(OVERLAY_HEIGHT_PREF_KEY, String(Math.round(height)));
}
