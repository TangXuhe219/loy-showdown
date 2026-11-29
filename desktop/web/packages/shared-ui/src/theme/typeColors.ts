/**
 * 属性类型颜色系统（对齐 Flutter lib/theme/type_colors.dart）。
 *
 * 2026-08-22 对齐说明：
 * - 属性集由「宝可梦式」（psychic/rock/steel/fairy）改为游戏真实 18 系
 *   （light/cute/machine/phantom 等），见 assets/seed_data/types.json。
 * - 品牌色 = Flutter typeBrandColors（莫兰迪降饱，S≈52-58% / L≈55-62%）。
 * - 浅色背景 = Flutter typeSurfaceColors（品牌色 8% 叠白底）。
 * - 文字色按亮度自动选择黑/白（等价 Flutter typeTextColor 的 luminance 判定）。
 *
 * ✅ 符合 L1-007（禁止硬编码配置）、L1-008（配置集中管理）
 */

import { colors, colorsDark, typeBackground } from './tokens.generated';

/** 游戏真实 18 系属性 */
export type ElementType =
  | 'normal'
  | 'grass'
  | 'fire'
  | 'water'
  | 'light'
  | 'ground'
  | 'ice'
  | 'dragon'
  | 'electric'
  | 'poison'
  | 'bug'
  | 'fighting'
  | 'flying'
  | 'cute'
  | 'ghost'
  | 'dark'
  | 'machine'
  | 'phantom';

/** 属性展示元信息 */
export interface TypeColorInfo {
  /** 属性标识（英文枚举名，与 seed 数据一致） */
  type: ElementType;
  /** 中文标签（对齐 types.json name_zh；i18n 场景请用 i18nKey + t()） */
  label: string;
  /** i18n key（用于 t(typeConfig[type].i18nKey) 获取国际化标签） */
  i18nKey: string;
  /** 属性品牌色 */
  color: string;
  /** 浅色背景（品牌色 8% 叠白底） */
  background: string;
  /** 在品牌色上的文字色（按亮度自动判定） */
  textColor: string;
}

/** 相对亮度计算（等价 Flutter Color.computeLuminance，阈值 0.4） */
function luminance(hex: string): number {
  const c = hex.replace('#', '');
  const r = parseInt(c.slice(0, 2), 16) / 255;
  const g = parseInt(c.slice(2, 4), 16) / 255;
  const b = parseInt(c.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 品牌色上文字：亮度 > 0.4 用黑，否则用白（与 Flutter typeTextColor 一致） */
function textColorFor(hex: string): string {
  return luminance(hex) > 0.4 ? '#000000' : '#FFFFFF'; /* @theme-fixed: 彩色/深色底上的固定白字（底色非主题表面） */
}

/** 属性浅色背景（tokens.json v1.8 `typeBackground` 组：Flutter typeSurfaceColors 手工移植实色，
 *  非「品牌色 8% 叠白」可推导值——见 tokens.json 组说明的 L1-019 口径登记） */
const typeBackgrounds: Record<ElementType, string> = {
  normal: typeBackground.normal,
  grass: typeBackground.grass,
  fire: typeBackground.fire,
  water: typeBackground.water,
  light: typeBackground.light,
  ground: typeBackground.ground,
  ice: typeBackground.ice,
  dragon: typeBackground.dragon,
  electric: typeBackground.electric,
  poison: typeBackground.poison,
  bug: typeBackground.bug,
  fighting: typeBackground.fighting,
  flying: typeBackground.flying,
  cute: typeBackground.cute,
  ghost: typeBackground.ghost,
  dark: typeBackground.dark,
  machine: typeBackground.machine,
  phantom: typeBackground.phantom,
};

/** 18 系属性展示信息（标签对齐 types.json；i18nKey 对应翻译文件 type_name_xxx） */
export const typeColorMap: Record<ElementType, TypeColorInfo> = {
  normal:   { type: 'normal',   label: '普通', i18nKey: 'type_name_normal',   color: colors.type.normal,   background: typeBackgrounds.normal,   textColor: textColorFor(colors.type.normal) },
  grass:    { type: 'grass',    label: '草',   i18nKey: 'type_name_grass',    color: colors.type.grass,    background: typeBackgrounds.grass,    textColor: textColorFor(colors.type.grass) },
  fire:     { type: 'fire',     label: '火',   i18nKey: 'type_name_fire',     color: colors.type.fire,     background: typeBackgrounds.fire,     textColor: textColorFor(colors.type.fire) },
  water:    { type: 'water',    label: '水',   i18nKey: 'type_name_water',    color: colors.type.water,    background: typeBackgrounds.water,    textColor: textColorFor(colors.type.water) },
  light:    { type: 'light',    label: '光',   i18nKey: 'type_name_light',    color: colors.type.light,    background: typeBackgrounds.light,    textColor: textColorFor(colors.type.light) },
  ground:   { type: 'ground',   label: '地',   i18nKey: 'type_name_ground',   color: colors.type.ground,   background: typeBackgrounds.ground,   textColor: textColorFor(colors.type.ground) },
  ice:      { type: 'ice',      label: '冰',   i18nKey: 'type_name_ice',      color: colors.type.ice,      background: typeBackgrounds.ice,      textColor: textColorFor(colors.type.ice) },
  dragon:   { type: 'dragon',   label: '龙',   i18nKey: 'type_name_dragon',   color: colors.type.dragon,   background: typeBackgrounds.dragon,   textColor: textColorFor(colors.type.dragon) },
  electric: { type: 'electric', label: '电',   i18nKey: 'type_name_electric', color: colors.type.electric, background: typeBackgrounds.electric, textColor: textColorFor(colors.type.electric) },
  poison:   { type: 'poison',   label: '毒',   i18nKey: 'type_name_poison',   color: colors.type.poison,   background: typeBackgrounds.poison,   textColor: textColorFor(colors.type.poison) },
  bug:      { type: 'bug',      label: '虫',   i18nKey: 'type_name_bug',      color: colors.type.bug,      background: typeBackgrounds.bug,      textColor: textColorFor(colors.type.bug) },
  fighting: { type: 'fighting', label: '武',   i18nKey: 'type_name_fighting', color: colors.type.fighting, background: typeBackgrounds.fighting, textColor: textColorFor(colors.type.fighting) },
  flying:   { type: 'flying',   label: '翼',   i18nKey: 'type_name_flying',   color: colors.type.flying,   background: typeBackgrounds.flying,   textColor: textColorFor(colors.type.flying) },
  cute:     { type: 'cute',     label: '萌',   i18nKey: 'type_name_cute',     color: colors.type.cute,     background: typeBackgrounds.cute,     textColor: textColorFor(colors.type.cute) },
  ghost:    { type: 'ghost',    label: '幽',   i18nKey: 'type_name_ghost',    color: colors.type.ghost,    background: typeBackgrounds.ghost,    textColor: textColorFor(colors.type.ghost) },
  dark:     { type: 'dark',     label: '恶',   i18nKey: 'type_name_dark',     color: colors.type.dark,     background: typeBackgrounds.dark,     textColor: textColorFor(colors.type.dark) },
  machine:  { type: 'machine',  label: '机械', i18nKey: 'type_name_machine',  color: colors.type.machine,  background: typeBackgrounds.machine,  textColor: textColorFor(colors.type.machine) },
  phantom:  { type: 'phantom',  label: '幻',   i18nKey: 'type_name_phantom',  color: colors.type.phantom,  background: typeBackgrounds.phantom,  textColor: textColorFor(colors.type.phantom) },
};

/** 全部属性（用于筛选遍历） */
export const allElementTypes: ElementType[] = Object.keys(typeColorMap) as ElementType[];

// ── 暗色主题变体（2026-09-09 增补，对齐 Flutter lib/theme/type_colors.dart） ──

/** 暗色模式属性品牌色（tokens.json v1.8 `colorsDark.type` 静态镜像：浅色品牌色提亮 L+12-15%；
 *  原为本地手抄 18 值，已收敛为生成产物引用） */
export const typeBrandColorsDark: Record<ElementType, string> = {
  normal: colorsDark.type.normal,
  grass: colorsDark.type.grass,
  fire: colorsDark.type.fire,
  water: colorsDark.type.water,
  light: colorsDark.type.light,
  ground: colorsDark.type.ground,
  ice: colorsDark.type.ice,
  dragon: colorsDark.type.dragon,
  electric: colorsDark.type.electric,
  poison: colorsDark.type.poison,
  bug: colorsDark.type.bug,
  fighting: colorsDark.type.fighting,
  flying: colorsDark.type.flying,
  cute: colorsDark.type.cute,
  ghost: colorsDark.type.ghost,
  dark: colorsDark.type.dark,
  machine: colorsDark.type.machine,
  phantom: colorsDark.type.phantom,
};

/** TypeChip 统一暗色底色（tokens.json v1.8 `typeBackground.chipDark`；暗色档不逐属性铺 8% 浅底，统一深板岩） */
export const typeChipBackgroundDark = typeBackground.chipDark;

/** 当前是否暗色主题（html[data-theme='dark']；无 DOM 环境（SSR/测试）恒浅色。
 * 内联样式随渲染读取，主题切换依赖宿主重渲染（App 按 themeStore 切 data-theme 时全局重渲染）） */
export function isDarkTheme(): boolean {
  return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark';
}

/**
 * 获取属性颜色信息（未知属性兜底 normal）。
 * 与 Flutter 端「firstWhere orElse → normal」兜底策略一致。
 * @param dark 缺省按当前 data-theme 取对应档位（TypeChip/TypeIcon 等经此自动获得暗色变体）
 */
export function getTypeColor(type: string, dark: boolean = isDarkTheme()): TypeColorInfo {
  const info = typeColorMap[type as ElementType] ?? typeColorMap.normal;
  if (!dark) return info;
  const brand = typeBrandColorsDark[info.type];
  return { ...info, color: brand, textColor: textColorFor(brand), background: typeChipBackgroundDark };
}

/**
 * 获取属性的 i18n 标签（通过 t() 函数翻译）。
 * 用法：const typeName = getTypeName(t, pet.primaryType);
 */
export function getTypeName(t: (key: string) => string, type: string): string {
  const info = typeColorMap[type as ElementType];
  return info ? t(info.i18nKey) : t('type_name_normal');
}
