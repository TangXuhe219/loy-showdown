/**
 * ADR-404 E：浮窗高度只跟随**推断页**（用户口径 2026-11-24「按推断页的高度来」——
 * 「高度其实维持一个相对合适的固定的高度就可以，不需要变化」）。
 *
 * ADR-423 D3（2026-11-28 实机问题 3「速度线 tab 还是收窄」）：
 * 旧实现「推断页未量过 ⇒ 其他 tab 随内容」，且推断页数据稀疏时量到的高度会直接成为基准
 * （机幕方舟无预估 ⇒ 推断页只剩几百像素）⇒ 切 tab 整窗被压扁。现改为**舒适下限**：
 * 基准恒 ≥ [`DEFAULT_BASE_HEIGHT`]，并把基准持久化到 localStorage（重开面板不回到未量过）。
 *
 * 零依赖纯函数，可单测（ResizeObserver 回调只负责量高与调用）。
 */

/** 推断页的 tab 下标（`PAGES_3 = ['inference', 'speed', 'advice']`）。 */
export const INFERENCE_TAB = 0;

/** 面板收起时的 tab 值。 */
export const COLLAPSED_TAB = -1;

/** 内容高度过小不算数（F-68：防窗口被缩到极小后内容渲染不全）。 */
export const MIN_CONTENT_HEIGHT = 120;

/**
 * ★ ADR-423 D3：**舒适高度下限**（用户口径「维持一个相对合适的固定的高度」）。
 *
 * 取值对齐 HUD 默认高（`assistant_overlay.rs::HUD_H = 600`），不是新魔数。
 */
export const DEFAULT_BASE_HEIGHT = 600;

/**
 * 本次应采用的窗口高度与新的推断页基准。
 *
 * - 推断页激活：窗口高 = `max(量到, 舒适下限)`，并记为基准（稀疏局面板不塌）；
 * - 其他 tab 激活：窗口高 = 基准；**无基准时也取舒适下限**（旧实现回落该 tab 内容高
 *   ⇒ 「速度线 tab 收窄」——ADR-423 D3 修复点）；
 * - 收起态：随内容收缩（不占整屏高），基准保留供再次展开使用。
 */
export function nextOverlayHeight(
  activeTab: number,
  measured: number,
  inferenceBase: number,
): { height: number; inferenceBase: number } {
  if (activeTab === INFERENCE_TAB && measured > MIN_CONTENT_HEIGHT) {
    const base = Math.max(measured, DEFAULT_BASE_HEIGHT);
    return { height: base, inferenceBase: base };
  }
  if (activeTab > 0) {
    const base =
      inferenceBase > 0 ? Math.max(inferenceBase, DEFAULT_BASE_HEIGHT) : DEFAULT_BASE_HEIGHT;
    return { height: base, inferenceBase: base };
  }
  return { height: measured, inferenceBase };
}

/** 基准持久化键（浮窗独立 WebView profile；重开面板不回到「未量过」）。 */
export const INFERENCE_BASE_STORAGE_KEY = 'loy_overlay_inference_base';

/** 读持久化基准（无/损坏 ⇒ -1 = 未量过）。 */
export function loadInferenceBase(store?: Pick<Storage, 'getItem'> | null): number {
  try {
    const s = store ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    const raw = s?.getItem(INFERENCE_BASE_STORAGE_KEY) ?? '';
    const n = Number(raw);
    return Number.isFinite(n) && n > MIN_CONTENT_HEIGHT ? n : -1;
  } catch {
    return -1;
  }
}

/** 写持久化基准（失败静默：持久化不是功能前置条件）。 */
export function saveInferenceBase(base: number, store?: Pick<Storage, 'setItem'> | null): void {
  if (!(base > MIN_CONTENT_HEIGHT)) return;
  try {
    const s = store ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    s?.setItem(INFERENCE_BASE_STORAGE_KEY, String(Math.round(base)));
  } catch {
    /* 隐私模式/配额满 ⇒ 忽略 */
  }
}
