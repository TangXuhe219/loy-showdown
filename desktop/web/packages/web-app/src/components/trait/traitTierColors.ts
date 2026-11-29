/**
 * 特性评级档位色（5~1 档 + 0=无共识）。
 *
 * 2026-11-25 由 `pages/TraitRatingPage.tsx` 抽到共享层（ADR-408 AD-2：图鉴特性行的
 * 纯净评价卡与评级页消费同一套档色，禁止各造一份）。取 tokens 的 speedTier 组
 * （与速度线多色色阶同一口径）；1 档用 `colors.primary`（禁止写死 hex，L1-007）。
 */
import { colors, speedTier } from '@loyshowdown/shared-ui';

export const RATING_TIER_COLORS: Record<number, string> = {
  5: speedTier.high,
  4: speedTier.midHigh,
  3: speedTier.mid,
  2: speedTier.midLow,
  1: colors.primary,
  0: colors.border, // 暂无共识（无票）区
};
