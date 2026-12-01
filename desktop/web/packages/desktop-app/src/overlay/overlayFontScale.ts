/**
 * ADR-436 D3：Windows 浮窗字号自适应与用户倍率换算（零依赖纯函数，可独立单测）。
 *
 * 物理锚定推导（对齐游戏内字号）：
 * 游戏 UI 按物理屏幕高度等比缩放（1080p 技能名 ~16px，1440p 2K 技能名 21~22px / HP 14px）。
 * WebView 自身已吃掉系统 DPI（devicePixelRatio），因此 `window.screen.height`（逻辑屏高 = 物理高 / dpr）
 * 除以 1080 恰好等于「游戏物理放大比 ÷ 系统 DPI 放大比」：
 * - 1080p @ 100%（screenH=1080）→ 1.00× → 主读数 15px（物理 15px）
 * - 1440p @ 100%（screenH=1440）→ 1.20× → 主读数 18px（物理 18px，贴合 2K 游戏阅读感）
 * - 1440p @ 125%（screenH=1152）→ 1.04× → 主读数 15.6px（物理 ~19.5px，不爆大）
 * - 4K    @ 150%（screenH=1440）→ 1.20× → 主读数 18px（物理 27px，贴合 4K 游戏）
 * - 4K    @ 200%（screenH=1080）→ 1.00× → 主读数 15px（物理 30px）
 *
 * 在此默认基准上叠加用户滑块百分比（80%~150%，默认 100%，步进 5%），
 * 经 CSS 变量 `--ov-fs-k` 驱动全浮窗 5 档字号（最小角标硬钳 ≥11px，消灭蚂蚁字）。
 */

export const OVERLAY_FONT_SCALE_DEFAULT = 100;
export const OVERLAY_FONT_SCALE_MIN = 80;
export const OVERLAY_FONT_SCALE_MAX = 150;
export const OVERLAY_FONT_SCALE_STEP = 5;

/** 1080p @ 100% 下的基准主读数字号（技能名 / 伤害主值 / 军师动作）。 */
export const OVERLAY_BASE_MAIN_FONT_PX = 15;

/** 钳制用户滑块百分比到合法整数范围 [80, 150]。 */
export function clampOverlayFontScale(raw: number): number {
  if (!Number.isFinite(raw)) return OVERLAY_FONT_SCALE_DEFAULT;
  const rounded = Math.round(raw);
  return Math.max(OVERLAY_FONT_SCALE_MIN, Math.min(OVERLAY_FONT_SCALE_MAX, rounded));
}

/**
 * 按当前屏幕逻辑高度计算分辨率自适应系数。
 * 超过 1080 时采用 0.6 斜率温和放大并钳制上限 1.25（1440p@100% 恰为 1.20×）；
 * 低于 1080 时保留下限 0.92，确保笔记本小屏仍清晰可读。
 */
export function resolutionFontFactor(screenHeightCss: number): number {
  if (!Number.isFinite(screenHeightCss) || screenHeightCss <= 0) return 1.0;
  const ratio = screenHeightCss / 1080;
  if (ratio >= 1.0) {
    return Math.min(1.25, 1.0 + (ratio - 1.0) * 0.6);
  }
  return Math.max(0.92, ratio);
}

/** 计算写入 `--ov-fs-k` 的最终字号倍率。 */
export function effectiveOverlayFontK(screenHeightCss: number, userPct: number): number {
  const pct = clampOverlayFontScale(userPct);
  const k = resolutionFontFactor(screenHeightCss) * (pct / 100);
  return Math.round(k * 1000) / 1000;
}

/** 计算当前屏幕与滑块档位下的主读数预计 CSS px（供设置页实时预览）。 */
export function previewMainFontPx(screenHeightCss: number, userPct: number): number {
  const k = effectiveOverlayFontK(screenHeightCss, userPct);
  return Math.max(13, Math.round(OVERLAY_BASE_MAIN_FONT_PX * k));
}
