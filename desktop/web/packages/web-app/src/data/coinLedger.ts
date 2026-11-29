/**
 * 洛奕币明细的纯展示逻辑（ADR-422 D5）：reason → i18n key、金额格式化、发放口跳转。
 *
 * 无 React / 无网络（L2-004），可脱离页面单测。
 *
 * 口径（ADR-422）：
 * - **未知 reason 不回退「其他」**：返回 null，页面显示原始 key（可复制、可排查，L1-019）；
 * - 金额数值（发放口 +N / 每日上限）**不在这里**：由服务端 `sources` 下发（L1-018），
 *   本文件只管文案 key 与客户端跳转路径；
 * - 新增 reason 时必须**同时**补 i18n 文案（中/英）与 `COIN_REASON_KNOWN`，否则会裸 key 上屏。
 */

/**
 * 已知 reason 词表（2026-11-28 生产 `coin_transactions` 实测 14 个）。
 * `trait_rating_pending` 是结算前的 0 币占位行，服务端已过滤；文案仍保留，
 * 防未来放开过滤时裸 key 上屏。
 */
export const COIN_REASON_KNOWN = [
  'daily_login',
  'login',
  'trait_first_rating',
  'trait_quiz',
  'trait_flash_complete',
  'publish_content',
  'match_reward',
  'match',
  'draft_mode_reward',
  'invitation_inviter',
  'invitation_invitee',
  'official_compensation',
  'floating_assistant',
  'trait_rating_pending',
] as const;

const KNOWN_REASONS: ReadonlySet<string> = new Set<string>(COIN_REASON_KNOWN);

/** reason 的 i18n key；未知返回 null（页面回退显示原始 reason）。 */
export function coinReasonI18nKey(reason: string): string | null {
  return KNOWN_REASONS.has(reason) ? `coin_reason_${reason}` : null;
}

/**
 * 金额展示：正数 `+5`、负数 `-5`、零 `0`（零行服务端已过滤，此处仅防御）。
 * 用普通连字符（与 i18n 文案、等宽对齐一致），不用 U+2212。
 */
export function formatCoinDelta(amount: number): string {
  if (amount > 0) return `+${amount}`;
  if (amount < 0) return `-${Math.abs(amount)}`;
  return '0';
}

/**
 * 发放口 → 站内跳转路径；null = 没有对应可去页面（只作来源说明）。
 *
 * 路径必须指向**真实存在的路由**（`App.tsx`）：特性评级 `/trait-rating`（首评与每日一问同域）、
 * 阵容广场 `/teams`、发布文章 `/articles/editor`。
 */
export const COIN_SOURCE_ROUTES: Readonly<Record<string, string | null>> = {
  daily_login: null,
  trait_first_rating: '/trait-rating',
  trait_quiz: '/trait-rating',
  publish_lineup: '/teams',
  publish_article: '/articles/editor',
  official_compensation: null,
};

/** 发放口跳转路径（未知 key → null，不猜）。 */
export function coinSourceRoute(key: string): string | null {
  return COIN_SOURCE_ROUTES[key] ?? null;
}
