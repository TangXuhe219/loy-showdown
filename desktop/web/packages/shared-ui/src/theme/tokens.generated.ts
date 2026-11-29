/**
 * tokens.generated.ts — 由 tools/gen_tokens.py 从 tokens.json (v1.18) 生成，禁止手改。
 * 改视觉 → 先改 packages/design-tokens/tokens.json → 重跑生成器。
 * 手写层（tint 工具 / 别名说明）在 tokens.ts，消费方导入路径不变。
 */

export const tokensVersion = '1.18';

export const colors = {
  primary: 'var(--loy-primary, #5E7EA2)',
  primaryHover: 'var(--loy-primary-hover, #4F6B8C)',
  primarySoft: 'var(--loy-primary-soft, rgba(94,126,162,0.20))',
  secondary: 'var(--loy-secondary, #A8BCD6)',
  accent: 'var(--loy-accent, #ED6F21)',
  onPrimary: 'var(--loy-on-primary, #FFFFFF)',
  background: 'var(--loy-bg, #FBF8F3)',
  backgroundSecondary: 'var(--loy-bg-2, #F4EFE7)',
  surface: 'var(--loy-surface, #FFFFFF)',
  surfaceSecondary: 'var(--loy-surface-2, rgba(0,0,0,0.05))',
  surfaceSecondaryStrong: 'var(--loy-surface-3, rgba(0,0,0,0.10))',
  navBackground: 'var(--loy-nav-bg, rgba(255,255,255,0.88))',
  text: 'var(--loy-text, rgba(0,0,0,0.89))',
  textSecondary: 'var(--loy-text-2, rgba(0,0,0,0.60))',
  textTertiary: 'var(--loy-text-3, rgba(0,0,0,0.40))',
  textFourth: 'var(--loy-text-4, rgba(0,0,0,0.20))',
  border: 'var(--loy-border, rgba(0,0,0,0.20))',
  borderStrong: 'var(--loy-border-strong, rgba(0,0,0,0.20))',
  warning: 'var(--loy-warning, #ED6F21)',
  warningBg: 'var(--loy-warning-bg, rgba(237,111,33,0.10))',
  warningBorder: 'var(--loy-warning-border, rgba(237,111,33,0.30))',
  error: 'var(--loy-error, #E84026)',
  errorBg: 'var(--loy-error-bg, rgba(232,64,38,0.10))',
  errorBorder: 'var(--loy-error-border, rgba(232,64,38,0.30))',
  success: 'var(--loy-success, #64BB5C)',
  info: 'var(--loy-info, #2196F3)',
  traitActive: 'var(--loy-trait-active, #00695C)',
  traitActiveBg: 'var(--loy-trait-active-bg, #E0F2F1)',
  markClear: 'var(--loy-mark-clear, #E84026)',
  type: {
    normal: '#90A4B8',
    grass: '#6BB85C',
    fire: '#DD6E50',
    water: '#5B9BD5',
    light: '#5BA8D5',
    ground: '#B0965E',
    ice: '#6FCAD8',
    dragon: '#D05268',
    electric: '#D0AC28',
    poison: '#9C64BC',
    bug: '#94AC44',
    fighting: '#D4844A',
    flying: '#64B4CC',
    cute: '#D06898',
    ghost: '#7C64A4',
    dark: '#A45474',
    machine: '#45C49C',
    phantom: '#888BDD',
  },
} as const;

/** 暗色调色板静态镜像（tokens.json `colorsDark`，原始值无 var()）：程序化消费专用
 *  （暗色属性色、canvas 按主题绘制等）。缺键（挂账项）不生成。 */
export const colorsDark = {
  primary: '#7E9CC0',
  primaryHover: '#91ACC9',
  primarySoft: 'rgba(126,156,192,0.20)',
  secondary: '#A8BCD6',
  accent: '#ED6F21',
  onPrimary: '#1B1917',
  background: '#1B1917',
  backgroundSecondary: '#26231F',
  surface: '#2A2E34',
  surfaceSecondary: 'rgba(255,255,255,0.05)',
  surfaceSecondaryStrong: 'rgba(255,255,255,0.10)',
  navBackground: 'rgba(42,46,52,0.88)',
  text: 'rgba(255,255,255,0.89)',
  textSecondary: 'rgba(255,255,255,0.60)',
  textTertiary: 'rgba(255,255,255,0.40)',
  textFourth: 'rgba(255,255,255,0.20)',
  border: 'rgba(255,255,255,0.20)',
  borderStrong: 'rgba(255,255,255,0.20)',
  warning: '#ED6F21',
  warningBg: 'rgba(237,111,33,0.10)',
  warningBorder: 'rgba(237,111,33,0.30)',
  error: '#E84026',
  errorBg: 'rgba(232,64,38,0.10)',
  errorBorder: 'rgba(232,64,38,0.30)',
  success: '#64BB5C',
  type: {
    normal: '#A8BACE',
    grass: '#84CC74',
    fire: '#EE8868',
    water: '#7AB5E5',
    light: '#7EC0E8',
    ground: '#C4AC74',
    ice: '#8DDFE8',
    dragon: '#E46C80',
    electric: '#E0C448',
    poison: '#B480D0',
    bug: '#ACC460',
    fighting: '#E89C60',
    flying: '#80CCDE',
    cute: '#E484B4',
    ghost: '#9480BC',
    dark: '#BC6C8C',
    machine: '#5DD8B0',
    phantom: '#A0A4EC',
  },
} as const;

/** 浅色调色板静态镜像（tokens.json `colors` 原始值，无 var() 包装）：canvas 2D、
 *  clipboard 注入 DOM 等 CSS 变量不可达场景专用；普通 DOM 样式请用 colors（随主题切换）。 */
export const colorsStatic = {
  primary: '#5E7EA2',
  primaryHover: '#4F6B8C',
  primarySoft: 'rgba(94,126,162,0.20)',
  secondary: '#A8BCD6',
  accent: '#ED6F21',
  onPrimary: '#FFFFFF',
  background: '#FBF8F3',
  backgroundSecondary: '#F4EFE7',
  surface: '#FFFFFF',
  surfaceSecondary: 'rgba(0,0,0,0.05)',
  surfaceSecondaryStrong: 'rgba(0,0,0,0.10)',
  navBackground: 'rgba(255,255,255,0.88)',
  text: 'rgba(0,0,0,0.89)',
  textSecondary: 'rgba(0,0,0,0.60)',
  textTertiary: 'rgba(0,0,0,0.40)',
  textFourth: 'rgba(0,0,0,0.20)',
  border: 'rgba(0,0,0,0.20)',
  borderStrong: 'rgba(0,0,0,0.20)',
  warning: '#ED6F21',
  warningBg: 'rgba(237,111,33,0.10)',
  warningBorder: 'rgba(237,111,33,0.30)',
  error: '#E84026',
  errorBg: 'rgba(232,64,38,0.10)',
  errorBorder: 'rgba(232,64,38,0.30)',
  success: '#64BB5C',
  info: '#2196F3',
  traitActive: '#00695C',
  traitActiveBg: '#E0F2F1',
  markClear: '#E84026',
} as const;

/** 间距（Flutter Spacing 4vp 基线网格）（tokens.json `spacing`）。 */
export const spacing = {
  hairline: 1,
  chip: 2,
  micro: 3,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  section: 48,
  s6: 6,
  s10: 10,
  s14: 14,
  s18: 18,
  s28: 28,
  s40: 40,
} as const;

/** 圆角（Flutter AppRadius / M3 Expressive）（tokens.json `borderRadius`）。 */
export const borderRadius = {
  sm: 'var(--loy-radius-sm, 4px)',
  md: 'var(--loy-radius-md, 8px)',
  lg: 'var(--loy-radius-lg, 12px)',
  xl: 'var(--loy-radius-xl, 16px)',
  xxl: 'var(--loy-radius-xxl, 20px)',
  xxxl: 'var(--loy-radius-xxxl, 24px)',
  card: 'var(--loy-radius-card, 28px)',
  ctrl: 'var(--loy-radius-ctrl, 12px)',
  pill: 'var(--loy-radius-pill, 20px)',
  full: 'var(--loy-radius-full, 9999px)',
  ico: 'var(--loy-radius-ico, 11px)',
  chip: 'var(--loy-radius-chip, 9px)',
  r6: 'var(--loy-radius-r6, 6px)',
  r10: 'var(--loy-radius-r10, 10px)',
  r14: 'var(--loy-radius-r14, 14px)',
  r18: 'var(--loy-radius-r18, 18px)',
  round: 'var(--loy-radius-round, 999px)',
} as const;

/** 阴影（v1.4 卡片无框线 + 浅窄阴影）（tokens.json `shadows`）。 */
export const shadows = {
  card: 'var(--loy-shadow-card, 0 2px 6px rgba(0,0,0,0.06))',
  sm: 'var(--loy-shadow-sm, 0 1px 2px rgba(0,0,0,0.05))',
  md: 'var(--loy-shadow-md, 0 3px 8px rgba(0,0,0,0.06))',
  lg: 'var(--loy-shadow-lg, 0 6px 14px rgba(0,0,0,0.08))',
  xl: 'var(--loy-shadow-xl, 0 12px 24px rgba(0,0,0,0.09))',
  product: 'var(--loy-shadow-product, 3px 5px 30px rgba(0,0,0,0.22))',
} as const;

/** 动效时长与缓动（tokens.json `animation`）。 */
export const animation = {
  durationMicro: 'var(--loy-dur-micro, 100ms)',
  durationFast: 'var(--loy-dur-fast, 150ms)',
  durationNormal: 'var(--loy-dur-normal, 300ms)',
  durationSlow: 'var(--loy-dur-slow, 500ms)',
  easing: 'var(--loy-ease, cubic-bezier(0.4, 0, 0.2, 1))',
  easingEnter: 'var(--loy-ease-enter, cubic-bezier(0, 0, 0.2, 1))',
  easingExit: 'var(--loy-ease-exit, cubic-bezier(0.4, 0, 1, 1))',
  easingMove: 'var(--loy-ease-move, cubic-bezier(0.33, 0, 0.25, 1))',
  collapse: 'var(--loy-dur-collapse, 220ms)',
  durationSwitch: 'var(--loy-dur-switch, 220ms)',
  scaleEnter: 0.985,
  pressScale: 0.96,
  liftHover: 3,
  battle: {
    floatDuration: 'var(--loy-dur-battle-float-duration, 900ms)',
    floatRise: 'var(--loy-motion-battle-float-rise, 40px)',
    popDuration: 'var(--loy-dur-battle-pop-duration, 150ms)',
    overshoot: 'var(--loy-ease-battle-overshoot, cubic-bezier(0.34, 1.56, 0.64, 1))',
    lungeDuration: 'var(--loy-dur-battle-lunge-duration, 260ms)',
    lungeDistance: 'var(--loy-motion-battle-lunge-distance, 18px)',
    shakeDuration: 'var(--loy-dur-battle-shake-duration, 320ms)',
    shakeDistance: 'var(--loy-motion-battle-shake-distance, 6px)',
    flashDuration: 'var(--loy-dur-battle-flash-duration, 180ms)',
    swapDuration: 'var(--loy-dur-battle-swap-duration, 560ms)',
    swapDistance: 'var(--loy-motion-battle-swap-distance, 72px)',
    statusCastDuration: 'var(--loy-dur-battle-status-cast-duration, 360ms)',
    statusCastRise: 'var(--loy-motion-battle-status-cast-rise, 10px)',
    guardDuration: 'var(--loy-dur-battle-guard-duration, 300ms)',
    guardDistance: 'var(--loy-motion-battle-guard-distance, 10px)',
    resonanceDuration: 'var(--loy-dur-battle-resonance-duration, 620ms)',
    resonanceRise: 'var(--loy-motion-battle-resonance-rise, 12px)',
    faintDuration: 'var(--loy-dur-battle-faint-duration, 520ms)',
    faintCollapseDuration: 'var(--loy-dur-battle-faint-collapse-duration, 720ms)',
    faintShakeDistance: 'var(--loy-motion-battle-faint-shake-distance, 5px)',
    faintEndScale: 'var(--loy-motion-battle-faint-end-scale, 0.72)',
    faintEndOpacity: 'var(--loy-motion-battle-faint-end-opacity, 0.2)',
    hpTrailDuration: 'var(--loy-dur-battle-hp-trail-duration, 600ms)',
  },
} as const;

/** 图标几何（HarmonyOS HarmonyIconMetrics）（tokens.json `icon`）。 */
export const icon = {
  standard: 24,
  safeArea: 22,
  stroke: 1.5,
  thinStroke: 1.3,
  gap: 1.3,
  outerRadius: 3,
  innerRadius: 1.5,
  solidBadge: 8,
} as const;

/** 组件/布局尺寸（含 HarmonyOS 指南约束值）（tokens.json `dimensions`）。 */
export const dimensions = {
  globalNavHeight: 56,
  subNavHeight: 48,
  stickyBarHeight: 56,
  searchInputHeight: 40,
  iconButtonSize: 40,
  minTouchTarget: 40,
  contentMaxWidth: 1280,
  textContentMaxWidth: 960,
  dialogMaxWidth: 400,
  bottomNavHeight: 84,
  bottomNavMinContentHeight: 48,
} as const;

/** 响应式断点（各端禁用硬编码断点数值）（tokens.json `breakpoints`）。 */
export const breakpoints = {
  tablet: 600,
  desktop: 840,
  large: 1200,
} as const;

/** 章节标题（顶部分隔粗线 + 上内距 + 专用字号档；Web PanelLabel 与 Android 共用）（tokens.json `sectionLabel`）。 */
export const sectionLabel = {
  topBorderWidth: 1.5,
  paddingTop: 16,
  fontSize: 22,
  fontWeight: 600,
  letterSpacing: -0.3,
} as const;

/** 品牌主标题（首页大标题字号/字重/字距；Web 与 Android 共用）（tokens.json `brandTitle`）。 */
export const brandTitle = {
  fontSize: 36,
  fontWeight: 600,
  letterSpacing: -0.5,
} as const;

/** 下拉筛选控件（触发框内边距/圆角/字号/最小宽/描边；Web Dropdown 与 Android FilterDropdown 共用）（tokens.json `controlDropdown`）。 */
export const controlDropdown = {
  compactPaddingTop: 7,
  compactPaddingBottom: 7,
  compactPaddingStart: 9,
  compactPaddingEnd: 26,
  compactRadius: 12,
  compactFontSize: 13,
  compactMinWidth: 78,
  borderWidth: 1.5,
  labelFontSize: 12,
  labelGap: 4,
} as const;

/** 精灵网格/卡片令牌（列数按断点分级 + cqi 流式字号）（tokens.json `cardGrid`）。 */
export const cardGrid = {
  columnsCompact: 4,
  columnsMedium: 5,
  columnsExpanded: 6,
  columnsWide: 8,
  cardRadius: 16,
  imageRadius: 10,
  cardPadding: 6,
  titleGap: 3,
  titleMarginTop: 4,
  iconRowGap: 2,
  typeIconSize: 14,
  numberFontSize: 'clamp(8px, 2.6cqi, 9px)',
  nameFontSize: 'clamp(9px, 5cqi, 14px)',
  badgeFontSize: 'clamp(9px, 4cqi, 11px)',
} as const;

/** 配队编辑页精灵卡令牌（列数 3/2/1 + 技能能耗角标；ADR-380）（tokens.json `teamCard`）。 */
export const teamCard = {
  columnsMax: 3,
  cardRadius: 16,
  cardGap: 8,
  cardPaddingWide: 12,
  cardPaddingNarrow: 8,
  skillIconSizeWide: 44,
  skillIconSizeNarrow: 36,
  skillIconSizeMin: 28,
  skillIconRadius: 10,
  costBadgeSize: 16,
  costBadgeFontSize: 10,
  typeIconSize: 16,
  typeTintDarkPct: 12,
} as const;

/** 配队编辑页共鸣魔法行令牌（ADR-380）（tokens.json `teamMagicRow`）。 */
export const teamMagicRow = {
  iconSize: 30,
} as const;

/** 技能检查卡费用分布柱状图令牌（ADR-380）（tokens.json `costChart`）。 */
export const costChart = {
  height: 92,
  gap: 4,
} as const;

/** 队伍检查卡 peek/pin 浮层令牌（ADR-380）（tokens.json `peekPanel`）。 */
export const peekPanel = {
  maxWidth: 400,
  maxHeightVh: 60,
  hoverCloseDelayMs: 200,
  anchorOffset: 8,
} as const;

/** 多条件结果列表卡令牌（主卡 + 特性/技能子卡）（tokens.json `listCard`）。 */
export const listCard = {
  primaryAvatarSize: 44,
  primaryAvatarRadius: 11,
  typeIconSize: 14,
  formCountFontSize: 11,
  subCardIndent: 56,
  subCardPaddingV: 8,
  subCardPaddingH: 12,
  subCardRadius: 10,
  subCardFontSize: 13,
  traitIconSize: 20,
  skillIconSize: 20,
  skillIconRadius: 6,
  skillIconFontSize: 10,
} as const;

/** 图鉴工具栏按钮令牌（tokens.json `toolbar`）。 */
export const toolbar = {
  searchBtnPaddingV: 8,
  searchBtnPaddingH: 14,
  searchBtnRadius: 12,
  searchBtnFontSize: 13,
  clearBtnPaddingV: 10,
  clearBtnPaddingH: 18,
  clearBtnRadius: 12,
  clearBtnFontSize: 14,
  sortBtnSize: 32,
  sortBtnRadius: 10,
  sortBtnFontSize: 14,
  controlGap: 6,
} as const;

/** 速度线五档分级色（low 档消费方引 colors.primary，勿写死）（tokens.json `speedTier`）。 */
export const speedTier = {
  high: '#E84026',
  midHigh: '#ED6F21',
  mid: '#FF9800',
  midLow: '#64BB5C',
  low: '#5E7EA2',
} as const;

/** 战斗语义状态色（固定不随主题；双端散落硬编码收敛，分歧项见 tokens.json 组说明）（tokens.json `battleState`）。 */
export const battleState = {
  positive: '#4CAF50',
  negative: '#F44336',
  danger: '#E53935',
  stun: '#FF9800',
  warn: '#F57C00',
  poison: '#9C27B0',
  info: '#2196F3',
  gold: '#FFC107',
  freeze: '#00BCD4',
  paralysis: '#FFB300',
  parasite: '#E91E63',
  weak: '#9C4A45',
  resist: '#3E7A37',
} as const;

/** 18 系属性浅色背景 + 暗色 chip 底（手工移植实色，非可推导合成）（tokens.json `typeBackground`）。 */
export const typeBackground = {
  normal: '#EDF1F5',
  grass: '#ECF6E8',
  fire: '#FDEDE6',
  water: '#E8F2FB',
  light: '#E8F2FA',
  ground: '#F4EFE0',
  ice: '#E8F6FA',
  dragon: '#FCE8EC',
  electric: '#FCF6D8',
  poison: '#F4ECF8',
  bug: '#F0F6E0',
  fighting: '#FCEEE0',
  flying: '#E8F4FA',
  cute: '#FCEEF4',
  ghost: '#F0ECF8',
  dark: '#F8ECF0',
  machine: '#E8F8F2',
  phantom: '#F0F0FC',
  chipDark: '#1E293B',
} as const;

/** 排名/奖牌语义色（数据可视化域，对齐 Flutter _medalColors）（tokens.json `ranking`）。 */
export const ranking = {
  medalGold: '#FFD700',
  medalSilver: '#C0C0C0',
  medalBronze: '#CD7F32',
  metallicGold: '#D4AF37',
} as const;

/** 浮窗域语义色（压在游戏上的独立深色视觉语境，固定不随主题）（tokens.json `overlay`）。 */
export const overlay = {
  surface: '#1F2933',
  accent: '#4A90D9',
  textSecondary: '#555555',
  danger: '#D94A4A',
  grey: '#8C8C8C',
  warning: '#FFA726',
  warningInk: '#5B3A00',
  ink: '#222222',
  deepBg: '#1A1A2E',
  whiteTranslucent: '#CCFFFFFF',
} as const;

/** 排版（tokens.json `typography`，HarmonyOS Sans 回退链 + 完整层级）。 */
export const typography = {
  fontFamily: "var(--loy-font-family, 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif)",
  h1: { fontSize: 30, fontWeight: 700, lineHeight: 1.2 } as const,
  h2: { fontSize: 24, fontWeight: 700, lineHeight: 1.25 } as const,
  h3: { fontSize: 20, fontWeight: 700, lineHeight: 1.3 } as const,
  body: { fontSize: 16, fontWeight: 400, lineHeight: 1.5 } as const,
  bodySmall: { fontSize: 14, fontWeight: 400, lineHeight: 1.43 } as const,
  bodySecondary: { fontSize: 13, fontWeight: 400, lineHeight: 1.5 } as const,
  caption: { fontSize: 12, fontWeight: 400, lineHeight: 1.33 } as const,
  captionSecondary: { fontSize: 11, fontWeight: 400, lineHeight: 1.45 } as const,
  tiny: { fontSize: 10, fontWeight: 400, lineHeight: 1.4 } as const,
  displayLarge: { fontSize: 56, fontWeight: 300, lineHeight: 1.07 } as const,
  displayMedium: { fontSize: 48, fontWeight: 300, lineHeight: 1.1 } as const,
  displaySmall: { fontSize: 38, fontWeight: 300, lineHeight: 1.16 } as const,
  titleLarge: { fontSize: 18, fontWeight: 500, lineHeight: 1.33 } as const,
  titleMedium: { fontSize: 16, fontWeight: 500, lineHeight: 1.38 } as const,
  titleSmall: { fontSize: 14, fontWeight: 500, lineHeight: 1.43 } as const,
  titleTab: { fontSize: 15, fontWeight: 500, lineHeight: 1.33 } as const,
  labelLarge: { fontSize: 12, fontWeight: 500, lineHeight: 1.33 } as const,
  labelMedium: { fontSize: 12, fontWeight: 500, lineHeight: 1.2 } as const,
  labelSmall: { fontSize: 12, fontWeight: 500, lineHeight: 1.2 } as const,
  letterSpacing: { display: -0.44, title: -0.22, body: -0.14, label: -0.1, code: 4 } as const,
} as const;

export type ColorTokens = typeof colors;
export type ColorsDarkTokens = typeof colorsDark;
export type ColorsStaticTokens = typeof colorsStatic;
export type SpacingTokens = typeof spacing;
export type BorderRadiusTokens = typeof borderRadius;
export type ShadowTokens = typeof shadows;
export type AnimationTokens = typeof animation;
export type IconTokens = typeof icon;
export type DimensionsTokens = typeof dimensions;
export type BreakpointsTokens = typeof breakpoints;
export type SectionLabelTokens = typeof sectionLabel;
export type BrandTitleTokens = typeof brandTitle;
export type ControlDropdownTokens = typeof controlDropdown;
export type CardGridTokens = typeof cardGrid;
export type TeamCardTokens = typeof teamCard;
export type TeamMagicRowTokens = typeof teamMagicRow;
export type CostChartTokens = typeof costChart;
export type PeekPanelTokens = typeof peekPanel;
export type ListCardTokens = typeof listCard;
export type ToolbarTokens = typeof toolbar;
export type SpeedTierTokens = typeof speedTier;
export type BattleStateTokens = typeof battleState;
export type TypeBackgroundTokens = typeof typeBackground;
export type RankingTokens = typeof ranking;
export type OverlayTokens = typeof overlay;
export type TypographyTokens = typeof typography;

/** 主题基座（tokens.json 原始值 + 双模式）：供 resolveTheme 解析使用。
 *  键名与 tokens.json 一致（与主题包 JSON 1:1）；业务代码勿直读，一律用上方 var() 版本。 */
export const themeBase = {
  colors: {
    light: {
      primary: '#5E7EA2',
      primaryHover: '#4F6B8C',
      primarySoft: 'rgba(94,126,162,0.20)',
      secondary: '#A8BCD6',
      accent: '#ED6F21',
      onPrimary: '#FFFFFF',
      background: '#FBF8F3',
      backgroundSecondary: '#F4EFE7',
      surface: '#FFFFFF',
      surfaceSecondary: 'rgba(0,0,0,0.05)',
      surfaceSecondaryStrong: 'rgba(0,0,0,0.10)',
      navBackground: 'rgba(255,255,255,0.88)',
      textPrimary: 'rgba(0,0,0,0.89)',
      textSecondary: 'rgba(0,0,0,0.60)',
      textTertiary: 'rgba(0,0,0,0.40)',
      textFourth: 'rgba(0,0,0,0.20)',
      divider: 'rgba(0,0,0,0.20)',
      dividerStrong: 'rgba(0,0,0,0.20)',
      warning: '#ED6F21',
      warningBg: 'rgba(237,111,33,0.10)',
      warningBorder: 'rgba(237,111,33,0.30)',
      error: '#E84026',
      errorBg: 'rgba(232,64,38,0.10)',
      errorBorder: 'rgba(232,64,38,0.30)',
      success: '#64BB5C',
      info: '#2196F3',
      traitActive: '#00695C',
      traitActiveBg: '#E0F2F1',
      markClear: '#E84026',
    },
    dark: {
      primary: '#7E9CC0',
      primaryHover: '#91ACC9',
      primarySoft: 'rgba(126,156,192,0.20)',
      secondary: '#A8BCD6',
      accent: '#ED6F21',
      onPrimary: '#1B1917',
      background: '#1B1917',
      backgroundSecondary: '#26231F',
      surface: '#2A2E34',
      surfaceSecondary: 'rgba(255,255,255,0.05)',
      surfaceSecondaryStrong: 'rgba(255,255,255,0.10)',
      navBackground: 'rgba(42,46,52,0.88)',
      textPrimary: 'rgba(255,255,255,0.89)',
      textSecondary: 'rgba(255,255,255,0.60)',
      textTertiary: 'rgba(255,255,255,0.40)',
      textFourth: 'rgba(255,255,255,0.20)',
      divider: 'rgba(255,255,255,0.20)',
      dividerStrong: 'rgba(255,255,255,0.20)',
      warning: '#ED6F21',
      warningBg: 'rgba(237,111,33,0.10)',
      warningBorder: 'rgba(237,111,33,0.30)',
      error: '#E84026',
      errorBg: 'rgba(232,64,38,0.10)',
      errorBorder: 'rgba(232,64,38,0.30)',
      success: '#64BB5C',
      info: '#2196F3',
      traitActive: '#00695C',
      traitActiveBg: '#E0F2F1',
      markClear: '#E84026',
    },
  },
  shadows: {
    light: {
      card: '0 2px 6px rgba(0,0,0,0.06)',
      sm: '0 1px 2px rgba(0,0,0,0.05)',
      md: '0 3px 8px rgba(0,0,0,0.06)',
      lg: '0 6px 14px rgba(0,0,0,0.08)',
      xl: '0 12px 24px rgba(0,0,0,0.09)',
      product: '3px 5px 30px rgba(0,0,0,0.22)',
    },
    dark: {
      card: '0 2px 6px rgba(0,0,0,0.06)',
      sm: '0 1px 2px rgba(0,0,0,0.05)',
      md: '0 3px 8px rgba(0,0,0,0.06)',
      lg: '0 6px 14px rgba(0,0,0,0.08)',
      xl: '0 12px 24px rgba(0,0,0,0.09)',
      product: '3px 5px 30px rgba(0,0,0,0.22)',
    },
  },
  radius: {
    sm: 4,
    md: 8,
    lg: 12,
    xl: 16,
    xxl: 20,
    xxxl: 24,
    card: 28,
    ctrl: 12,
    pill: 20,
    full: 9999,
    ico: 11,
    chip: 9,
    r6: 6,
    r10: 10,
    r14: 14,
    r18: 18,
    round: 999,
  },
  durations: {
    micro: 100,
    fast: 150,
    normal: 300,
    slow: 500,
    collapse: 220,
    switch: 220,
  },
  fontFamily: '\'Noto Sans SC\', \'PingFang SC\', \'Microsoft YaHei\', sans-serif',
  easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
} as const;

/** JSON 令牌键 → CSS 变量名（唯一映射；主题覆盖值经此写入变量层）。 */
export const themeCssVars = {
  colors: {
    primary: '--loy-primary',
    primaryHover: '--loy-primary-hover',
    primarySoft: '--loy-primary-soft',
    secondary: '--loy-secondary',
    accent: '--loy-accent',
    onPrimary: '--loy-on-primary',
    background: '--loy-bg',
    backgroundSecondary: '--loy-bg-2',
    surface: '--loy-surface',
    surfaceSecondary: '--loy-surface-2',
    surfaceSecondaryStrong: '--loy-surface-3',
    navBackground: '--loy-nav-bg',
    textPrimary: '--loy-text',
    textSecondary: '--loy-text-2',
    textTertiary: '--loy-text-3',
    textFourth: '--loy-text-4',
    divider: '--loy-border',
    dividerStrong: '--loy-border-strong',
    warning: '--loy-warning',
    warningBg: '--loy-warning-bg',
    warningBorder: '--loy-warning-border',
    error: '--loy-error',
    errorBg: '--loy-error-bg',
    errorBorder: '--loy-error-border',
    success: '--loy-success',
    info: '--loy-info',
    traitActive: '--loy-trait-active',
    traitActiveBg: '--loy-trait-active-bg',
    markClear: '--loy-mark-clear',
  },
  shadows: {
    card: '--loy-shadow-card',
    sm: '--loy-shadow-sm',
    md: '--loy-shadow-md',
    lg: '--loy-shadow-lg',
    xl: '--loy-shadow-xl',
    product: '--loy-shadow-product',
  },
  radius: {
    sm: '--loy-radius-sm',
    md: '--loy-radius-md',
    lg: '--loy-radius-lg',
    xl: '--loy-radius-xl',
    xxl: '--loy-radius-xxl',
    xxxl: '--loy-radius-xxxl',
    card: '--loy-radius-card',
    ctrl: '--loy-radius-ctrl',
    pill: '--loy-radius-pill',
    full: '--loy-radius-full',
    ico: '--loy-radius-ico',
    chip: '--loy-radius-chip',
    r6: '--loy-radius-r6',
    r10: '--loy-radius-r10',
    r14: '--loy-radius-r14',
    r18: '--loy-radius-r18',
    round: '--loy-radius-round',
  },
  durations: {
    micro: '--loy-dur-micro',
    fast: '--loy-dur-fast',
    normal: '--loy-dur-normal',
    slow: '--loy-dur-slow',
    collapse: '--loy-dur-collapse',
    switch: '--loy-dur-switch',
  },
  fontFamily: '--loy-font-family',
  easing: '--loy-ease',
} as const;
