/**
 * 数据 · 阵容榜展示口径（ADR-241）。
 *
 * 两件纯逻辑，供 `DataHubPage` 渲染与单测复用：
 * 1. **名次接闸**：数据集级样本不足（活跃账号 <10 或计入场次 <30）时榜单不排名次
 *    ——与精灵表 `showRank` 同口径（ADR-176），阵容侧此前漏项导致 1~3 次的行也排 1~8。
 * 2. **低频折叠**：使用次数 < `TEAM_TIER_MIN_GAMES` 的行折进可展开分组，
 *    阈值复用梯度池硬下限（不新造魔数）。
 *
 * ✅ 符合 L2-004（纯函数可脱离平台单测）、L1-019（不充分不冒充权威）
 */
import type { TeamCompositionEntry } from '../api/analytics';
import { TEAM_TIER_MIN_GAMES } from './tierCalculator';

/** 榜单主列表阈值（= 梯度池硬下限 ≥3 次） */
export const TEAM_LOW_FREQ_THRESHOLD = TEAM_TIER_MIN_GAMES;

export interface TeamRowPartition {
  /** 主列表（使用次数 ≥ 阈值，保持服务端序） */
  main: TeamCompositionEntry[];
  /** 低频组（使用次数 < 阈值，保持服务端序） */
  lowFreq: TeamCompositionEntry[];
}

/** 按使用次数拆主列表 / 低频组（顺序不变，服务端序 = 玩家口径降序）。 */
export function partitionTeamRows(
  teams: TeamCompositionEntry[],
  threshold: number = TEAM_LOW_FREQ_THRESHOLD,
): TeamRowPartition {
  const main: TeamCompositionEntry[] = [];
  const lowFreq: TeamCompositionEntry[] = [];
  for (const entry of teams) {
    if (entry.usage_count >= threshold) main.push(entry);
    else lowFreq.push(entry);
  }
  return { main, lowFreq };
}

/**
 * 名次渲染值：数据集级样本不足 ⇒ `null`（渲染「—」，不是「隐藏行」）。
 * 行本身仍保留（计数供参照，ADR-176）；只有名次/胜率这类权威字段转「—」。
 */
export function teamRankFor(index: number, sampleSufficient: boolean): number | null {
  return sampleSufficient ? index + 1 : null;
}
