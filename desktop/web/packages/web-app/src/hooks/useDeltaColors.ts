/**
 * 涨跌配色（ADR-395 D5）：设置 → 通用 → 涨跌配色（设备级，默认绿涨红跌）。
 *
 * 语义色仍取设计令牌 `success` / `error`，只在「涨/跌」映射上互换，不新增令牌（L1-007/008）。
 */
import { colors } from '@loyshowdown/shared-ui';
import { useUiPreferencesStore } from '../stores/uiPreferencesStore';

export interface DeltaColors {
  up: string;
  down: string;
  flat: string;
}

export function useDeltaColors(): DeltaColors {
  const mode = useUiPreferencesStore((s) => s.deltaColorMode);
  return mode === 'redUp'
    ? { up: colors.error, down: colors.success, flat: colors.textTertiary }
    : { up: colors.success, down: colors.error, flat: colors.textTertiary };
}

/** 按符号取色（0 = 持平色）。 */
export function deltaColor(palette: DeltaColors, sign: number): string {
  if (sign > 0) return palette.up;
  if (sign < 0) return palette.down;
  return palette.flat;
}

/** 文案为「—」（含被舍入成 0 的微差）时用持平色，避免「—」被染成涨/跌色。 */
export function deltaTextColor(palette: DeltaColors, sign: number, text: string): string {
  return text === '—' ? palette.flat : deltaColor(palette, sign);
}
