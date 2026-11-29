/**
 * 主题取色工具（ADR-274 §6.3）：解析 / alpha 合成 / 相对亮度 / 对比度。
 *
 * 为什么要合成：tokens 大量使用 `rgba(0,0,0,0.60)` 这类半透明文本色，
 * 不先与底色合成直接算对比度会得出错误的「高对比」结论（§6.3 明确要求合成）。
 *
 * ✅ 符合 L2-004（纯函数，可独立单测）
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** 合法值字符集（C-1）：不允许 url()/expression()/var()/分号/花括号/尖括号/反斜杠 */
const FORBIDDEN = /(url\s*\(|expression\s*\(|var\s*\(|javascript:|[;{}<>\\])/i;

const HEX6 = /^#[0-9a-f]{6}$/i;
const HEX3 = /^#[0-9a-f]{3}$/i;
const HEX8 = /^#[0-9a-f]{8}$/i;
const RGB_FN = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|1|0?\.\d+)\s*)?\)$/i;

/** 单个颜色值是否允许出现在主题包中（长度 + 字符集 + 语法白名单） */
export function isSafeColorValue(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (v.length === 0 || v.length > 64) return false;
  if (FORBIDDEN.test(v)) return false;
  return HEX3.test(v) || HEX6.test(v) || HEX8.test(v) || RGB_FN.test(v);
}

/** 解析颜色；不支持的值（含 undefined）返回 null（调用方转成诊断错误） */
export function parseColor(value: string | undefined | null): Rgba | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (HEX6.test(v)) {
    return {
      r: parseInt(v.slice(1, 3), 16),
      g: parseInt(v.slice(3, 5), 16),
      b: parseInt(v.slice(5, 7), 16),
      a: 1,
    };
  }
  if (HEX3.test(v)) {
    const [r, g, b] = [v[1], v[2], v[3]].map((c) => parseInt(c + c, 16));
    return { r, g, b, a: 1 };
  }
  if (HEX8.test(v)) {
    // #RRGGBBAA（CSS 语义；注意与 Android 生成侧 #AARRGGBB 不同，源令牌不用 8 位十六进制）
    return {
      r: parseInt(v.slice(1, 3), 16),
      g: parseInt(v.slice(3, 5), 16),
      b: parseInt(v.slice(5, 7), 16),
      a: parseInt(v.slice(7, 9), 16) / 255,
    };
  }
  const m = RGB_FN.exec(v);
  if (m) {
    const a = m[4] === undefined ? 1 : Number(m[4]);
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  }
  return null;
}

/** 半透明前景合成到底色（返回不透明色） */
export function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function channel(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** WCAG 相对亮度 */
export function relativeLuminance(c: Rgba): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/** WCAG 对比度（1–21） */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** 两色对比度（自动处理 alpha：以前者合成到后者底色上） */
export function contrastOn(fgValue: string | undefined, bgValue: string | undefined): number | null {
  const fg = parseColor(fgValue);
  const bg = parseColor(bgValue);
  if (!fg || !bg) return null;
  const bgFlat = bg.a >= 1 ? bg : composite(bg, { r: 255, g: 255, b: 255, a: 1 });
  return contrastRatio(composite(fg, bgFlat), bgFlat);
}

/** 在给定底色上，黑/白哪个文字更可读（返回对比度更高者及其比值） */
export function bestInkOn(bgValue: string | undefined): { ink: '#000000' | '#FFFFFF'; ratio: number } | null { /* @theme-fixed: 彩色/深色底上的固定白字（底色非主题表面） */
  const bg = parseColor(bgValue);
  if (!bg) return null;
  const flat = bg.a >= 1 ? bg : composite(bg, { r: 255, g: 255, b: 255, a: 1 });
  const white = contrastRatio({ r: 255, g: 255, b: 255, a: 1 }, flat);
  const black = contrastRatio({ r: 0, g: 0, b: 0, a: 1 }, flat);
  return white >= black ? { ink: '#FFFFFF', ratio: white } : { ink: '#000000', ratio: black }; /* @theme-fixed: 彩色/深色底上的固定白字（底色非主题表面） */
}
