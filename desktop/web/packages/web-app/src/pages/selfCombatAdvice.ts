/**
 * 自对战军师面板的建议行映射（纯函数，`SelfCombatPage` 的「求建议」用）。
 *
 * 实际实现效果：
 * - 把会话态动作统计（wasm `search_action_stats_on_session`）映射成面板行；
 * - `winRate` 直接取 **Rust 闸门后**的值——访问数不足时 Rust 给 `null`，本层不做任何
 *   「样本够不够」的判断，也不补 0 / 补百分比（ADR-460 D4：判定单源在 Rust）；
 *   非有限数（NaN / Infinity / 旧 wasm 的缺字段）一律归一成 `null`，推荐徽标与动作行
 *   拿到的只会是「可显示的数」或 `null`；
 * - GTO 频率 = 该动作访问数 / 全部访问数（搜索分配权重，不是胜率）；
 * - 胜率位文案：有可显示胜率 ⇒ 百分比；否则「样本不足 N 次」（N = 访问次数）。
 *
 * ✅ 符合 L1-003（纯映射）、L1-018（阈值不在前端）、L2-004（纯逻辑可独立单测）
 */
import type { BattleActionStat } from '../wasm/battleCore';

/** 面板动作行。 */
export interface AdviceActionRow {
  /** 动作文案（已按 i18n 渲染） */
  text: string;
  /** 胜率（0~1）；样本不足时为 null */
  winRate: number | null;
  /** 访问次数（样本不足时面板显示它） */
  visits: number;
  /** GTO 频率（visits 占比） */
  gto: number;
}

/** 会话态动作统计 → 面板行（保持 wasm 给的 visits 降序；推荐 = 首行）。 */
export function mapAdviceActionRows(
  stats: BattleActionStat[],
  renderText: (action: Record<string, unknown>) => string,
): AdviceActionRow[] {
  const totalVisits = stats.reduce((a, s) => a + (s.visits || 0), 0);
  return stats.map((s) => ({
    text: renderText(s.action),
    winRate:
      typeof s.win_rate === 'number' && Number.isFinite(s.win_rate)
        ? s.win_rate
        : null,
    visits: s.visits || 0,
    gto: totalVisits > 0 ? (s.visits || 0) / totalVisits : 0,
  }));
}

/**
 * 胜率位文案。`insufficientText` = 调用方按 i18n 渲染好的「样本不足 N 次」（N 已代入）。
 * 胜率为 null / 非数字时一律走样本不足分支——绝不把 null 渲染成 `0%` 或 `NaN%`。
 */
export function adviceRateLabel(
  row: Pick<AdviceActionRow, 'winRate'>,
  insufficientText: string,
): string {
  const w = row.winRate;
  if (typeof w !== 'number' || !Number.isFinite(w)) return insufficientText;
  return `${Math.round(w * 100)}%`;
}
