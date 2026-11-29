/**
 * 梯度计算（纯函数，对齐 Flutter pet_tier_calculator / team_tier_calculator）
 *
 * 精灵梯度：综合评分 = 胜率 × 0.5 + 归一化使用率 × 0.5
 * 阵容梯度：综合评分 = 平滑胜率 × 0.65 + 归一化使用率 × 0.35
 *   - 贝叶斯平滑胜率 = (winCount + 5 × prior) / (usageCount + 5)
 *   - 动态阈值：仅 usageCount ≥ 3 参与梯度划分（其余标记「样本不足」）
 * 百分位划分：T0=前10% / T1=前25% / T2=前50% / T3=剩余
 *
 * ✅ 符合 L1-003（纯函数，无 UI 依赖）、L2-004（可单元测试）
 */
import type { PetUsageEntry, TeamCompositionEntry } from '../api/analytics';

/** 梯度标签与百分位上界（对齐 PetTierLevel/TeamTierLevel） */
export type TierLevel = 'T0' | 'T1' | 'T2' | 'T3';

const TIER_BOUNDS: Array<{ label: TierLevel; upperBound: number }> = [
  { label: 'T0', upperBound: 0.1 },
  { label: 'T1', upperBound: 0.25 },
  { label: 'T2', upperBound: 0.5 },
  { label: 'T3', upperBound: 1.0 },
];

/** 精灵综合评分中胜率的权重（剩余为使用率权重） */
const PET_WIN_RATE_WEIGHT = 0.5;

/** 阵容综合评分中平滑胜率的权重（剩余为使用率权重，用户确认 0.65） */
const TEAM_WIN_RATE_WEIGHT = 0.65;
/** 贝叶斯平滑伪计数 K（相当于 5 局平均胜率的先验） */
const TEAM_SMOOTHING_PSEUDO_COUNT = 5;
/** 梯度计算池硬下限：使用次数 ≥ 3 才参与梯度划分（ADR-241 起同时作榜单「低频」阈值） */
export const TEAM_TIER_MIN_GAMES = 3;

/** 按百分位把「带评分条目」分组为 T0/T1/T2/T3 */
function groupByPercentile<T>(scored: Array<{ entry: T; score: number }>): Array<{ tier: TierLevel; items: T[] }> {
  const groups: Array<{ tier: TierLevel; items: T[] }> = [];
  let startIdx = 0;
  for (const tier of TIER_BOUNDS) {
    const endIdx = Math.ceil(scored.length * tier.upperBound);
    const clampedEnd = endIdx > scored.length ? scored.length : endIdx;
    if (clampedEnd <= startIdx) continue;
    const items = scored.slice(startIdx, clampedEnd).map((s) => s.entry);
    if (items.length > 0) groups.push({ tier: tier.label, items });
    startIdx = clampedEnd;
  }
  return groups;
}

/** 精灵梯度分组（对齐 calculatePetTiers）
 *
 * ADR-176 修订：胜率不足样本不参与梯度；评分优先玩家口径胜率。
 */
export function calculatePetTiers(pets: PetUsageEntry[]): Array<{ tier: TierLevel; pets: PetUsageEntry[] }> {
  const pool = pets.filter((p) => p.win_rate_sufficient !== false);
  if (pool.length === 0) return [];
  const maxUsage = Math.max(...pool.map((p) => p.usage_count));
  const scored = pool
    .map((p) => {
      const normalizedUsage = maxUsage > 0 ? p.usage_count / maxUsage : 0.0;
      const winRate = p.win_rate_player ?? p.win_rate;
      const score = winRate * PET_WIN_RATE_WEIGHT + normalizedUsage * (1 - PET_WIN_RATE_WEIGHT);
      return { entry: p, score };
    })
    .sort((a, b) => b.score - a.score);
  return groupByPercentile(scored).map((g) => ({ tier: g.tier, pets: g.items }));
}

/** 精灵综合评分（对齐 calculateCompositeScore；优先玩家口径胜率） */
export function calculatePetCompositeScore(entry: PetUsageEntry, maxUsageCount: number): number {
  const normalizedUsage = maxUsageCount > 0 ? entry.usage_count / maxUsageCount : 0.0;
  const winRate = entry.win_rate_player ?? entry.win_rate;
  return winRate * PET_WIN_RATE_WEIGHT + normalizedUsage * (1 - PET_WIN_RATE_WEIGHT);
}

/** 贝叶斯平滑胜率（对齐 smoothedTeamWinRate；仅用于梯度评分，列表展示仍用原始胜率）
 *
 * ADR-176 修订：优先玩家口径胜率（服务端已按账号收缩并等权平均）；不足样本由
 * `calculateTeamTiers` 过滤，不参与梯度。
 */
export function smoothedTeamWinRate(entry: TeamCompositionEntry, prior: number): number {
  if (typeof entry.win_rate_player === 'number') return entry.win_rate_player;
  const k = TEAM_SMOOTHING_PSEUDO_COUNT;
  return (entry.win_count + k * prior) / (entry.usage_count + k);
}

/** 阵容梯度分组（对齐 calculateTeamTiers：动态阈值 + 平滑 + 百分位） */
export function calculateTeamTiers(teams: TeamCompositionEntry[]): Array<{ tier: TierLevel; teams: TeamCompositionEntry[] }> {
  // ADR-176 修订：胜率不足样本（判定局/账号闸未过）不参与梯度排名。
  const pool = teams.filter((t) => t.usage_count >= TEAM_TIER_MIN_GAMES && t.win_rate_sufficient !== false);
  if (pool.length === 0) return [];

  const totalWins = pool.reduce((sum, t) => sum + t.win_count, 0);
  const totalGames = pool.reduce((sum, t) => sum + t.usage_count, 0);
  const prior = totalGames > 0 ? totalWins / totalGames : 0.5;

  const maxUsage = Math.max(...pool.map((t) => t.usage_count));
  const scored = pool
    .map((t) => {
      const smoothed = smoothedTeamWinRate(t, prior);
      const normalizedUsage = maxUsage > 0 ? t.usage_count / maxUsage : 0.0;
      const score = smoothed * TEAM_WIN_RATE_WEIGHT + normalizedUsage * (1 - TEAM_WIN_RATE_WEIGHT);
      return { entry: t, score };
    })
    .sort((a, b) => b.score - a.score);
  return groupByPercentile(scored).map((g) => ({ tier: g.tier, teams: g.items }));
}
