/**
 * 咕噜球键族共享（PetBuild 编辑页/详情页共用；对齐 Flutter BallType，排除 none）。
 *
 * 标签与效果文案走既有 i18n 键族 pet_build_edit_ball_*（zh-CN/en-US 均已存在），
 * 本模块只做「camelCase 存储键 → snake_case i18n 后缀」的映射收口（L1-008）。
 */

/** 咕噜球存储键（与 petBuildStore.ballType / 快照 ball_type 同域） */
export const PET_BALL_KEYS = [
  'normal',
  'advanced',
  'king',
  'beautiful',
  'thermo',
  'photo',
  'net',
  'insulated',
  'sandWashing',
  'transform',
  'darkStar',
  'bellicose',
  'lightCatching',
  'prism',
] as const;

export type PetBallKey = (typeof PET_BALL_KEYS)[number];

/**
 * 跨端咕噜球键归一（2026-12-03 用户「保存后再编辑还是未指定」根因）：
 * Android 旧实现落库 `BallType.name` = PascalCase（`Insulated`/`SandWashing`），
 * Web/Rust 只认小写 camelCase ⇒ 编辑器显示未指定、引擎解析 None（速度 +50 丢失）。
 * 只做大小写归一：已知键映射到 PET_BALL_KEYS；未知值原样返回（不静默丢）。
 * `none`/空 → null（未指定）。
 */
export function normalizeBallTypeKey(value: string | null | undefined): string | null {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v || v.toLowerCase() === 'none') return null;
  const hit = PET_BALL_KEYS.find((k) => k.toLowerCase() === v.toLowerCase());
  return hit ?? v;
}

/** 存储键 → i18n 后缀（pet_build_edit_ball_{suffix} / pet_build_edit_ball_{suffix}_effect） */
const KEY_TO_I18N_SUFFIX: Record<PetBallKey, string> = {
  normal: 'normal',
  advanced: 'advanced',
  king: 'king',
  beautiful: 'beautiful',
  thermo: 'thermo',
  photo: 'photo',
  net: 'net',
  insulated: 'insulated',
  sandWashing: 'sand_washing',
  transform: 'transform',
  darkStar: 'dark_star',
  bellicose: 'bellicose',
  lightCatching: 'light_catching',
  prism: 'prism',
};

/** 咕噜球名称（未知键原样返回，兼容历史数据手填） */
export function ballLabelOf(t: (key: string) => string, key: string): string {
  const suffix = KEY_TO_I18N_SUFFIX[key as PetBallKey] ?? key;
  return t(`pet_build_edit_ball_${suffix}`);
}

/** 咕噜球入场效果描述 */
export function ballEffectOf(t: (key: string) => string, key: string): string {
  const suffix = KEY_TO_I18N_SUFFIX[key as PetBallKey] ?? key;
  return t(`pet_build_edit_ball_${suffix}_effect`);
}
