/**
 * Theme hook providing access to design tokens.
 * Components should use this hook rather than importing tokens directly
 * to support future theme switching (light/dark).
 *
 * ✅ 符合 L1-004（先设计数据流与状态管理，再编写 UI）
 * ✅ 符合 L2-011（逻辑超限提取为 custom hook）
 */

import { useMemo } from 'react';
import { colors, spacing, typography, shadows } from '../theme/tokens';
import type { ColorTokens, SpacingTokens, TypographyTokens, ShadowTokens } from '../theme/tokens';

export interface Theme {
  colors: ColorTokens;
  spacing: SpacingTokens;
  typography: TypographyTokens;
  shadows: ShadowTokens;
}

/**
 * Returns the current theme object containing all design tokens.
 * Currently returns static tokens; will support dynamic theme switching in the future.
 */
export function useTheme(): Theme {
  return useMemo(
    () => ({
      colors,
      spacing,
      typography,
      shadows,
    }),
    [],
  );
}