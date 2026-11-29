/**
 * 主题包校验器（ADR-274 §3.4 / §6.2 / §6.3）—— 纯函数，无 DOM / 无 IO。
 *
 * 三道关：①结构（字段白名单，未知字段一律 error，防止未来字段被旧版本静默吞掉）
 *        ②值（颜色/阴影/倍率的字符集与范围）
 *        ③可读性（WCAG：正文 4.5 阻断；主色/强调色上的文字 3.0 阻断、4.5 以下告警）
 *
 * 失败处理原则：**不静默改值**，只报告「键 + 原因 + 建议」；由调用方阻断或提示。
 *
 * ✅ 符合 L2-004（纯函数可单测）、L1-019（不引入静默近似——所有降级都进 diagnostics）
 */
import { themeBase, tokensVersion } from './tokens.generated';
import { bestInkOn, contrastOn, isSafeColorValue, parseColor } from './themeColor';
import {
  clamp,
  DEFAULT_FONT_FAMILY,
  isFontFamilyId,
  MOTION_SCALE_RANGE,
  RADIUS_SCALE_RANGE,
  resolveTheme,
  TYPE_SCALE_RANGE,
  LINE_HEIGHT_SCALE_RANGE,
  SPACING_SCALE_RANGE,
  BORDER_WIDTH_RANGE,
  SHADOW_STYLES,
} from './resolveTheme';
import type { ThemeDiagnostics, ThemeMode, ThemePack } from './themeTypes';

const PACK_ID_RE = /^(builtin|user)\.[a-z0-9][a-z0-9-]{1,40}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const PREVIEW_RE = /^data:image\/(webp|png);base64,[A-Za-z0-9+/=]+$/;

const TOP_KEYS = new Set([
  'schemaVersion', 'id', 'name', 'author', 'version', 'minTokensVersion', 'modes', 'visual', 'meta',
]);
const MODE_KEYS = new Set(['colors', 'shadows']);
const VISUAL_KEYS = new Set([
  'radiusScale',
  'motionScale',
  'fontFamily',
  // §9.29 多维视觉参数
  'typeScale',
  'lineHeightScale',
  'spacingScale',
  'borderWidth',
  'shadowStyle',
]);
const META_KEYS = new Set(['tags', 'description', 'preview']);
const AUTHOR_KEYS = new Set(['name', 'contact']);

/** 对比度门槛（§6.3） */
export const CONTRAST_TEXT_MIN = 4.5;
export const CONTRAST_UI_MIN = 3;
export const CONTRAST_UI_WARN = 4.5;
export const CONTRAST_BORDER_MIN = 1.5;

/** 预览图上限（base64 文本长度 ≈ 24KB 二进制） */
export const PREVIEW_MAX_CHARS = 34_000;

function cmpVersion(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

function keysOf(obj: unknown): string[] {
  return obj && typeof obj === 'object' ? Object.keys(obj as Record<string, unknown>) : [];
}

/**
 * 全量校验（结构 + 值 + 可读性）。
 *
 * @param raw 任意输入（导入文件解析结果 / 内置包）
 */
export function validateTheme(raw: unknown): ThemeDiagnostics & { ok: boolean } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const done = () => ({ ok: errors.length === 0, errors, warnings });

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push('主题包必须是 JSON 对象');
    return done();
  }
  const pack = raw as Partial<ThemePack>;

  // ── 结构 ──────────────────────────────────────────────────────
  if (pack.schemaVersion !== 1) errors.push(`schemaVersion 必须为 1（当前 ${String(pack.schemaVersion)}）`);
  for (const k of keysOf(pack)) {
    if (!TOP_KEYS.has(k)) errors.push(`未知字段：${k}（主题包只允许声明式字段，禁止 css/js/script 等）`);
  }
  if (typeof pack.id !== 'string' || !PACK_ID_RE.test(pack.id)) {
    errors.push('id 不合法：需形如 builtin.xxx 或 user.xxx（小写字母/数字/连字符）');
  }
  if (!pack.name || typeof pack.name !== 'object' || typeof pack.name['zh-CN'] !== 'string') {
    errors.push('name["zh-CN"] 必填');
  }
  if (typeof pack.version !== 'string' || !SEMVER_RE.test(pack.version)) {
    errors.push('version 必须是 semver（x.y.z）');
  }
  if (pack.minTokensVersion !== undefined) {
    if (typeof pack.minTokensVersion !== 'string' || !SEMVER_RE.test(pack.minTokensVersion)) {
      errors.push('minTokensVersion 必须是 semver');
    } else if (cmpVersion(pack.minTokensVersion, tokensVersion) > 0) {
      errors.push(`minTokensVersion 要求 ≥ ${pack.minTokensVersion}，当前令牌 ${tokensVersion}，请升级应用`);
    }
  }
  for (const k of keysOf(pack.author)) {
    if (!AUTHOR_KEYS.has(k)) errors.push(`author 未知字段：${k}`);
  }

  // ── 值 ────────────────────────────────────────────────────────
  const allowedColorKeys = new Set(Object.keys(themeBase.colors.light));
  const allowedShadowKeys = new Set(Object.keys(themeBase.shadows.light));

  if (!pack.modes || typeof pack.modes !== 'object') {
    errors.push('modes 必填（至少含 light 或 dark 之一）');
  } else {
    for (const mode of keysOf(pack.modes)) {
      if (mode !== 'light' && mode !== 'dark') {
        errors.push(`modes 未知模式：${mode}（只允许 light / dark）`);
        continue;
      }
      const seg = pack.modes[mode as ThemeMode];
      if (!seg || typeof seg !== 'object') {
        errors.push(`modes.${mode} 必须是对象`);
        continue;
      }
      for (const k of keysOf(seg)) {
        if (!MODE_KEYS.has(k)) errors.push(`modes.${mode} 未知字段：${k}`);
      }
      for (const [key, value] of Object.entries(seg.colors ?? {})) {
        if (!allowedColorKeys.has(key)) errors.push(`modes.${mode}.colors 未知键：${key}`);
        else if (!isSafeColorValue(value)) errors.push(`modes.${mode}.colors.${key} 值非法：${String(value)}`);
      }
      for (const [key, value] of Object.entries(seg.shadows ?? {})) {
        if (!allowedShadowKeys.has(key)) errors.push(`modes.${mode}.shadows 未知键：${key}`);
        else if (typeof value !== 'string' || !value.trim() || /[;{}<>\\]|url\s*\(|expression\s*\(/i.test(value)) {
          errors.push(`modes.${mode}.shadows.${key} 值非法`);
        }
      }
    }
    if (keysOf(pack.modes).length === 0) errors.push('modes 至少需含 light 或 dark 之一');
  }

  for (const k of keysOf(pack.visual)) {
    if (!VISUAL_KEYS.has(k)) errors.push(`visual 未知字段：${k}`);
  }
  for (const [key, range] of [
    ['radiusScale', RADIUS_SCALE_RANGE],
    ['motionScale', MOTION_SCALE_RANGE],
    ['typeScale', TYPE_SCALE_RANGE],
    ['lineHeightScale', LINE_HEIGHT_SCALE_RANGE],
    ['spacingScale', SPACING_SCALE_RANGE],
    ['borderWidth', BORDER_WIDTH_RANGE],
  ] as const) {
    const v = pack.visual?.[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`visual.${key} 必须是数字`);
    else if (v < range[0] || v > range[1]) {
      warnings.push(`visual.${key}=${v} 越界，已夹到 ${clamp(v, range[0], range[1])}`);
    }
  }
  if (pack.visual?.fontFamily !== undefined) {
    if (!isFontFamilyId(pack.visual.fontFamily)) {
      errors.push(`visual.fontFamily 必须是 ${DEFAULT_FONT_FAMILY}/system/serif/mono 之一`);
    }
  }
  if (pack.visual?.shadowStyle !== undefined) {
    if (!(SHADOW_STYLES as readonly string[]).includes(pack.visual.shadowStyle)) {
      errors.push(`visual.shadowStyle 必须是 ${SHADOW_STYLES.join('/')} 之一`);
    }
  }

  for (const k of keysOf(pack.meta)) {
    if (!META_KEYS.has(k)) errors.push(`meta 未知字段：${k}`);
  }
  if (pack.meta?.preview !== undefined) {
    if (typeof pack.meta.preview !== 'string' || !PREVIEW_RE.test(pack.meta.preview)) {
      errors.push('meta.preview 必须是 data:image/(webp|png);base64 内联图');
    } else if (pack.meta.preview.length > PREVIEW_MAX_CHARS) {
      errors.push(`meta.preview 过大（${Math.round(pack.meta.preview.length / 1024)}KB > 24KB）`);
    }
  }

  // ── 可读性（两模式都检：缺省段回落基底也可能不达标）──────────────
  if (errors.length === 0) {
    for (const mode of ['light', 'dark'] as const) {
      const resolved = resolveTheme(pack as ThemePack, mode);
      const c = resolved.colors;
      const checks: Array<[string, string, number, 'error' | 'warn']> = [
        ['textPrimary', 'background', CONTRAST_TEXT_MIN, 'error'],
        ['textPrimary', 'surface', CONTRAST_TEXT_MIN, 'error'],
        ['textSecondary', 'background', CONTRAST_TEXT_MIN, 'error'],
        ['textSecondary', 'surface', CONTRAST_TEXT_MIN, 'error'],
        ['textTertiary', 'background', CONTRAST_UI_MIN, 'warn'],
        ['divider', 'background', CONTRAST_BORDER_MIN, 'warn'],
      ];
      for (const [fg, bg, min, level] of checks) {
        const r = contrastOn(c[fg], c[bg]);
        if (r === null) {
          errors.push(`${mode}: 无法解析 ${fg} / ${bg} 颜色值（缺失或非法）`);
        } else if (r < min) {
          const msg = `${mode}: ${fg} 对 ${bg} 对比度 ${r.toFixed(2)}:1 < ${min}:1`;
          if (level === 'error') errors.push(msg);
          else warnings.push(msg);
        }
      }
      for (const key of ['primary', 'accent', 'error', 'success', 'warning']) {
        const best = bestInkOn(c[key]);
        if (!best) {
          errors.push(`${mode}: 无法解析 ${key} 颜色值`);
          continue;
        }
        if (best.ratio < CONTRAST_UI_MIN) {
          errors.push(`${mode}: ${key} 上文字最佳对比度 ${best.ratio.toFixed(2)}:1 < ${CONTRAST_UI_MIN}:1`);
        } else if (best.ratio < CONTRAST_UI_WARN) {
          warnings.push(`${mode}: ${key} 上文字对比度 ${best.ratio.toFixed(2)}:1（未达 AA 正文 4.5，仅满足大字号/UI）`);
        }
      }
    }
  }

  return done();
}

/** 从 JSON 文本解析主题包（导入路径：先解析再校验） */
export function parseThemePack(text: string): { pack: ThemePack | null; diagnostics: ThemeDiagnostics & { ok: boolean } } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { pack: null, diagnostics: { ok: false, errors: ['JSON 解析失败'], warnings: [] } };
  }
  const diagnostics = validateTheme(raw);
  return { pack: diagnostics.ok ? (raw as ThemePack) : null, diagnostics };
}

/** 便于 UI 展示：把颜色键转成「人类可读建议」（对比度失败时提示该调亮还是压暗） */
export function suggestContrastFix(fgValue: string, bgValue: string): string | null {
  const fg = parseColor(fgValue);
  const bg = parseColor(bgValue);
  if (!fg || !bg) return null;
  const bgLight = (bg.r + bg.g + bg.b) / 3 > 128;
  return bgLight ? '建议压暗该前景色（提高与浅底对比）' : '建议提亮该前景色（提高与深底对比）';
}
