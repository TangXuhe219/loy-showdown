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
