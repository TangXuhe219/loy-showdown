/**
 * ADR-454 后续（2026-12-04）：状态 tick 家族 → 展示名。
 *
 * 协议 `et=3` 的 `effectBase` 是 7 位家族 id（`2007001x` 中毒 / `2007002x` 灼烧 /
 * `2058001x` 冻结；`2007003x` 是黑魔法诅咒。见 `core/battle-core/src/protocol_apply.rs:1243`），
 * 而紧随的 `et=4` 伤害行 `skillId` 已被 /100 截成 `200700`（子型丢失）⇒ 用 tick 家族补来源。
 *
 * 2026-12-04 更正：旧实现把 `2007003x` 当冻结（ADR-455 D4 原文同样写错），导致冻结 tick
 * 漏标、诅咒 tick 误标；冻结的权威家族是 `2058001x`（`effect_names_generated.rs:1624`）。
 */
export function statusFamilyName(base: number | null | undefined): string | null {
  if (typeof base !== 'number' || !Number.isFinite(base)) return null;
  const s = String(Math.trunc(base));
  // 家族 id 2007001=中毒 / 2007002=灼烧 / 2058001=冻结 / 2007003=诅咒；
  // effectId（如 20070010 / 20580010）也按前缀识别。
  if (s.startsWith('2007001')) return '中毒';
  if (s.startsWith('2007002')) return '灼烧';
  if (s.startsWith('2058001')) return '冻结';
  if (s.startsWith('2007003')) return '诅咒';
  return null;
}
