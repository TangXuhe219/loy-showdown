/**
 * 主题契约类型（ADR-274 §3.4 / §4.1）
 *
 * 三层模型：基底令牌（tokens.generated.ts `themeBase`）→ 主题包（ThemePack，稀疏覆盖）
 * → 用户覆盖（ThemeOverrides）。解析产物是 ResolvedTheme（纯数据，跨端同构契约）。
 *
 * 约束（C-1~C-7）：主题只替换「值」，键名必须存在于基底；不含代码/布局/文案/请求。
 *
 * ✅ 符合 L1-007/008（令牌单一真相源）、L1-016（键集合单点定义）
 */

/** 生效模式（解析后只有两态） */
export type ThemeMode = 'light' | 'dark';

/** 用户偏好（三态，system 跟随 prefers-color-scheme） */
export type ThemeModePreference = ThemeMode | 'system';

/** 字体族档（枚举，禁止任意字符串：防远程字体 / FOIT） */
export type FontFamilyId = 'harmony' | 'system' | 'serif' | 'mono';

/** 单模式覆盖段（均可缺省；缺省 = 整段回落基底同模式） */
export interface ThemePackMode {
  colors?: Record<string, string>;
  shadows?: Record<string, string>;
}

/**
 * 视觉参数（模式无关）—— ADR-274 §9.29 扩展：主题不止换色。
 *
 * 六个维度各自独立、都可缺省（缺省 = 1 / 基底），非法值由 resolveTheme clamp + 记诊断。
 */
export interface ThemePackVisual {
  /** 圆角倍率 0.5–1.5 */
  radiusScale?: number;
  /** 动效倍率 0–1.5（0 = 关闭动效） */
  motionScale?: number;
  fontFamily?: FontFamilyId;
  /** 字号整体倍率 0.85–1.25（字阶比例不变，只缩放绝对值） */
  typeScale?: number;
  /** 行高倍率 0.9–1.35 */
  lineHeightScale?: number;
  /** 间距节奏倍率 0.85–1.25（影响 padding/gap 的基准） */
  spacingScale?: number;
  /** 描边基准宽度 0–3 px（0 = 无边框风格） */
  borderWidth?: number;
  /** 阴影语言：soft=柔和投影 / flat=无阴影靠描边 / crisp=硬边投影 */
  shadowStyle?: ShadowStyle;
}

/** 阴影语言枚举（决定 shadows.* 的成形方式） */
export type ShadowStyle = 'soft' | 'flat' | 'crisp';

export interface ThemePackMeta {
  tags?: string[];
  description?: string;
  /** 预览图 data URL（≤ 24KB；v1 仅允许 webp/png） */
  preview?: string;
}

/**
 * 主题包（schema v1）。
 *
 * 注意：`modes.light` / `modes.dark` 是**稀疏**覆盖（只写与基底不同的键），
 * 与 ADR-006 的「必须完整定义两套」相反 —— 见 ADR-274 §3.5 取代理由。
 */
export interface ThemePack {
  schemaVersion: number;
  id: string;
  name: Record<string, string>;
  author?: { name?: string; contact?: string };
  version: string;
  minTokensVersion?: string;
  modes: Partial<Record<ThemeMode, ThemePackMode>>;
  visual?: ThemePackVisual;
  meta?: ThemePackMeta;
}

/** 用户对当前主题的稀疏个性化（L2 覆盖层） */
export interface ThemeOverrides {
  accent?: string;
  radiusScale?: number;
  motionScale?: number;
  fontFamily?: FontFamilyId;
}

/** 持久化的选择状态（唯一状态容器持有，L1-014） */
export interface ThemeSelection {
  packId: string;
  mode: ThemeModePreference;
  overrides: ThemeOverrides;
}

/** 校验/解析诊断（不抛错：错误进 diagnostics，由调用方决定阻断或提示） */
export interface ThemeDiagnostics {
  errors: string[];
  warnings: string[];
}

/** 解析结果（跨端同构契约；Web 写 CSS 变量，Android 映射 ColorScheme） */
export interface ResolvedTheme {
  packId: string;
  mode: ThemeMode;
  /** 令牌 JSON 键 → 具体值（hex / rgba） */
  colors: Record<string, string>;
  shadows: Record<string, string>;
  /** 已乘 radiusScale 并取整（px）；`full` 档不参与缩放 */
  radius: Record<string, number>;
  /** 字号倍率（1 = 基底） */
  typeScale: number;
  /** 行高倍率 */
  lineHeightScale: number;
  /** 间距节奏倍率 */
  spacingScale: number;
  /** 描边基准宽度（px） */
  borderWidth: number;
  /** 阴影语言 */
  shadowStyle: ShadowStyle;
  /** 已乘 motionScale 并取整（ms，无单位） */
  durations: Record<string, number>;
  fontFamily: string;
  easing: string;
  /** 可直接写入 `:root` 的 CSS 变量（含单位），applyThemeVars 唯一消费 */
  vars: Record<string, string>;
  diagnostics: ThemeDiagnostics;
}

/** 默认选择（新用户 / 迁移兜底）：内置默认主题 + 浅色（Web 现状默认） */
export const DEFAULT_SELECTION: ThemeSelection = {
  packId: 'builtin.mist',
  mode: 'light',
  overrides: {},
};
