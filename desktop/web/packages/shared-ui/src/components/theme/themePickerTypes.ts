/**
 * 主题选择器文案包（ADR-274 P1）
 *
 * shared-ui 不引入 i18n 依赖：调用方（web-app / desktop-app）把 `t()` 结果拼成该结构传入，
 * 保证组件库与语言方案解耦（L1-016 隔离变化点）。
 */
export interface ThemePickerLabels {
  title: string;
  modeTitle: string;
  modeSystem: string;
  modeLight: string;
  modeDark: string;
  modeSystemHint: string;
  packTitle: string;
  advancedTitle: string;
  radius: string;
  radiusHint: string;
  motion: string;
  motionHint: string;
  motionOff: string;
  font: string;
  fontHarmony: string;
  fontSystem: string;
  fontSerif: string;
  fontMono: string;
  accent: string;
  accentDefault: string;
  reset: string;
  close: string;
}

/** 圆角倍率预设（0.75 收敛 / 1 默认 / 1.25 柔和） */
export const RADIUS_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0.75, label: '75%' },
  { value: 1, label: '100%' },
  { value: 1.25, label: '125%' },
];

/** 动效倍率预设 */
export const MOTION_PRESETS: ReadonlyArray<{ value: number; labelKey: 'motionOff' | 'default' }> = [
  { value: 0, labelKey: 'motionOff' },
  { value: 1, labelKey: 'default' },
];
