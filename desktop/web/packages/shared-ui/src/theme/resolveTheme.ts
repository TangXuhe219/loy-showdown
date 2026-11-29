/**
 * 主题解析器（ADR-274 §4.2）—— 纯函数，无 DOM / 无 IO / 无时间。
 *
 * 解析链：基底（themeBase，按 mode）→ 主题包稀疏覆盖 → 用户覆盖 → clamp →
 * ResolvedTheme（含可直接写入 `:root` 的 vars）。
 *
 * 不变量：
 *  - 单向无环；任一层缺键回落上一层，缺失键是正常态（不抛错）；
 *  - 未知键不生效（validator 负责拦成 error；解析器只记 warning，永不写脏变量）；
 *  - `radius.full` 不参与缩放（9999px 类「全圆」语义不能被倍率放大/压扁）。
 *
 * ✅ 符合 L2-004（可脱离平台单测）、L1-009（禁止在渲染入口解析——由状态容器调用一次）
 */
import { themeBase, themeCssVars } from './tokens.generated';
import { isSafeColorValue } from './themeColor';
import type {
  FontFamilyId,
  ResolvedTheme,
  ThemeMode,
  ThemeModePreference,
  ThemeOverrides,
  ThemePack,
} from './themeTypes';

/** 字体族档 → 实际字体栈（只允许枚举档，防远程字体 / 不可控 FOIT） */
export const FONT_STACKS: Record<FontFamilyId, string> = {
  harmony: themeBase.fontFamily,
  system: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
  serif: "Georgia, 'Songti SC', 'SimSun', serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Courier New', monospace",
};

export const DEFAULT_FONT_FAMILY: FontFamilyId = 'harmony';

/** 圆角倍率范围（§3.3：0.5–1.5） */
export const RADIUS_SCALE_RANGE = [0.5, 1.5] as const;
/** 动效倍率范围（0 = 关闭动效） */
export const MOTION_SCALE_RANGE = [0, 1.5] as const;
/** 单个圆角上限（`full` 档除外） */
export const RADIUS_MAX_PX = 40;
/** 单个时长上限 */
export const DURATION_MAX_MS = 1000;

// ── 多维视觉参数范围（§9.29：主题不止换色）──────────────────────────
export const TYPE_SCALE_RANGE = [0.85, 1.25] as const;
export const LINE_HEIGHT_SCALE_RANGE = [0.9, 1.35] as const;
export const SPACING_SCALE_RANGE = [0.85, 1.25] as const;
export const BORDER_WIDTH_RANGE = [0, 3] as const;
export const SHADOW_STYLES = ['soft', 'flat', 'crisp'] as const;
export type ShadowStyleName = (typeof SHADOW_STYLES)[number];

/** 阴影语言成形：soft=原值；flat=无阴影（靠描边分层）；crisp=去模糊（硬边投影）。 */
export function shapeShadow(value: string, style: ShadowStyleName): string {
  if (style === 'soft') return value;
  if (style === 'flat') return 'none';
  // crisp：`0 6px 14px rgba(...)` → `0 6px 0 rgba(...)`；多段时逐段处理
  return value
    .split(/,(?![^(]*\))/)
    .map((part) =>
      part.replace(
        /(\d+(?:\.\d+)?)px(\s+)(\d+(?:\.\d+)?)px(\s+)(\d+(?:\.\d+)?)px/,
        (_m, x, sp1, y, sp2, _blur) => `${x}px${sp1}${y}px${sp2}0px`,
      ),
    )
    .join(',');
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** 偏好 → 生效模式（system 跟随系统实时值） */
export function resolveModePreference(
  preference: ThemeModePreference,
  prefersDark: boolean,
): ThemeMode {
  if (preference === 'system') return prefersDark ? 'dark' : 'light';
  return preference;
}

export function isFontFamilyId(value: unknown): value is FontFamilyId {
  return value === 'harmony' || value === 'system' || value === 'serif' || value === 'mono';
}

/**
 * 解析主题。
 *
 * @param pack       主题包（内置或用户；未通过校验时仍可解析，但 diagnostics 会记录）
 * @param mode       生效模式
 * @param overrides  用户覆盖（L2 层）
 * @param base       基底（默认 tokens 基座；测试可注入）
 */
export function resolveTheme(
  pack: ThemePack,
  mode: ThemeMode,
  overrides: ThemeOverrides = {},
  base: typeof themeBase = themeBase,
): ResolvedTheme {
  const warnings: string[] = [];
  const errors: string[] = [];

  const packMode = pack.modes?.[mode] ?? {};

  // ── 颜色：基底 → 包 → 用户 accent ──────────────────────────────
  const colors: Record<string, string> = { ...base.colors[mode] };
  for (const [key, value] of Object.entries(packMode.colors ?? {})) {
    if (!(key in base.colors[mode])) {
      warnings.push(`未知颜色键已忽略：${key}`);
      continue;
    }
    if (!isSafeColorValue(value)) {
      warnings.push(`非法颜色值已忽略：${key}=${String(value)}`);
      continue;
    }
    colors[key] = value;
  }
  if (overrides.accent !== undefined) {
    if (isSafeColorValue(overrides.accent)) colors.accent = overrides.accent;
    else warnings.push('用户 accent 覆盖值非法，已忽略');
  }

  // ── 阴影 ──────────────────────────────────────────────────────
  const shadows: Record<string, string> = { ...base.shadows[mode] };
  for (const [key, value] of Object.entries(packMode.shadows ?? {})) {
    if (!(key in base.shadows[mode])) {
      warnings.push(`未知阴影键已忽略：${key}`);
      continue;
    }
    if (typeof value !== 'string' || /[;{}<>\\]|url\s*\(|expression\s*\(/i.test(value)) {
      warnings.push(`非法阴影值已忽略：${key}`);
      continue;
    }
    shadows[key] = value;
  }

  // ── 圆角：倍率（包 → 用户）──────────────────────────────────────
  const radiusScale = clamp(
    overrides.radiusScale ?? pack.visual?.radiusScale ?? 1,
    RADIUS_SCALE_RANGE[0],
    RADIUS_SCALE_RANGE[1],
  );
  const radius: Record<string, number> = {};
  for (const [key, value] of Object.entries(base.radius)) {
    radius[key] = key === 'full' ? value : Math.round(clamp(value * radiusScale, 0, RADIUS_MAX_PX));
  }

  // ── 动效：倍率（包 → 用户）──────────────────────────────────────
  const motionScale = clamp(
    overrides.motionScale ?? pack.visual?.motionScale ?? 1,
    MOTION_SCALE_RANGE[0],
    MOTION_SCALE_RANGE[1],
  );
  const durations: Record<string, number> = {};
  for (const [key, value] of Object.entries(base.durations)) {
    durations[key] = Math.round(clamp(value * motionScale, 0, DURATION_MAX_MS));
  }

  // ── 多维视觉参数（§9.29）──────────────────────────────────────
  const typeScale = clamp(pack.visual?.typeScale ?? 1, TYPE_SCALE_RANGE[0], TYPE_SCALE_RANGE[1]);
  const lineHeightScale = clamp(
    pack.visual?.lineHeightScale ?? 1,
    LINE_HEIGHT_SCALE_RANGE[0],
    LINE_HEIGHT_SCALE_RANGE[1],
  );
  const spacingScale = clamp(
    pack.visual?.spacingScale ?? 1,
    SPACING_SCALE_RANGE[0],
    SPACING_SCALE_RANGE[1],
  );
  const borderWidth = Math.round(
    clamp(pack.visual?.borderWidth ?? 1, BORDER_WIDTH_RANGE[0], BORDER_WIDTH_RANGE[1]),
  );
  const shadowStyleRaw = pack.visual?.shadowStyle ?? 'soft';
  const shadowStyle: ShadowStyleName = (SHADOW_STYLES as readonly string[]).includes(shadowStyleRaw)
    ? (shadowStyleRaw as ShadowStyleName)
    : 'soft';
  if (shadowStyle !== shadowStyleRaw) errors.push(`未知阴影语言：${String(shadowStyleRaw)}`);
  for (const [key, value] of Object.entries(shadows)) {
    shadows[key] = shapeShadow(value, shadowStyle);
  }

  // ── 字体族 ────────────────────────────────────────────────────
  const fontId = overrides.fontFamily ?? pack.visual?.fontFamily ?? DEFAULT_FONT_FAMILY;
  const fontFamily = isFontFamilyId(fontId) ? FONT_STACKS[fontId] : FONT_STACKS[DEFAULT_FONT_FAMILY];
  if (!isFontFamilyId(fontId)) errors.push(`未知字体族档：${String(fontId)}`);

  // ── 变量层（唯一写给 applyThemeVars 的形态）─────────────────────
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(colors)) {
    const cssVar = themeCssVars.colors[key as keyof typeof themeCssVars.colors];
    if (cssVar) vars[cssVar] = value;
  }
  for (const [key, value] of Object.entries(shadows)) {
    const cssVar = themeCssVars.shadows[key as keyof typeof themeCssVars.shadows];
    if (cssVar) vars[cssVar] = value;
  }
  for (const [key, value] of Object.entries(radius)) {
    const cssVar = themeCssVars.radius[key as keyof typeof themeCssVars.radius];
    if (cssVar) vars[cssVar] = `${value}px`;
  }
  for (const [key, value] of Object.entries(durations)) {
    const cssVar = themeCssVars.durations[key as keyof typeof themeCssVars.durations];
    if (cssVar) vars[cssVar] = `${value}ms`;
  }
  vars[themeCssVars.fontFamily] = fontFamily;
  vars[themeCssVars.easing] = base.easing;
  // 多维视觉参数（§9.29）：字号/行高/间距/描边由组件 calc() 消费
  vars['--loy-type-scale'] = String(typeScale);
  vars['--loy-lh-scale'] = String(lineHeightScale);
  vars['--loy-space-scale'] = String(spacingScale);
  vars['--loy-border-w'] = `${borderWidth}px`;

  return {
    packId: pack.id,
    mode,
    colors,
    shadows,
    radius,
    typeScale,
    lineHeightScale,
    spacingScale,
    borderWidth,
    shadowStyle,
    durations,
    fontFamily,
    easing: base.easing,
    vars,
    diagnostics: { errors, warnings },
  };
}
