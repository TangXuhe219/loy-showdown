/**
 * 本地 AI 胜率自适应难度选择器（对齐 Flutter local_ai_difficulty_selector.dart +
 * device_tier_mapping.dart，ADR-014 Phase 1 设备分级 / Phase 2 胜率自适应）。
 *
 * 目标：保持玩家对 AI 胜率 ≥ 55%（< 55% 降一档 / > 70% 升一档）：
 * - 采样窗口：最近 [sampleSize] 场对 AI 对局（默认 10），样本不足 [minSample]（默认 5）
 *   时保持设备基准档位（单场波动不调档）
 * - 动态范围：Free ↔ Standard；Elite 不参与动态调整（ADR-014 §2.5：算力开销大且
 *   多数玩家难以战胜，升降档均不动它）
 * - 设备基准档位：Web 无 TFLite delegate，按 CPU 逻辑核数映射（无硬件加速封顶
 *   Standard：核数 ≥ 4 → Standard，否则 Free），对齐 device_tier_mapping 纯 CPU 分支
 *
 * 纯逻辑数据层：不依赖 UI/引擎，输入「设备基准 + 历史胜率统计」→ 输出本局档位，可单测。
 * ✅ 符合 L1-001（纯逻辑数据层）
 */
import { loadBattleRecords } from '../data/battleRecordStore';

/** AI 难度档位（映射 Rust grade_config：Free/Standard/Elite） */
export type AiTier = 'Free' | 'Standard' | 'Elite';

/** 玩家对 AI 的近期胜率统计（对齐 Flutter LocalAiWinStats，不可变值对象） */
export interface AiWinStats {
  /** 采样窗口内对 AI 的总场数 */
  totalGames: number;
  /** 采样窗口内胜场数 */
  wins: number;
  /** 胜率 0~1（无对局时为 0） */
  winRate: number;
}

/** 阈值集中配置（对齐 LocalAiDifficultySelector 默认参数 + DeviceTierThresholds，勿散落硬编码） */
export const AI_DIFFICULTY_THRESHOLDS = {
  /** 采样窗口大小（最近 N 场对 AI 的对局） */
  sampleSize: 10,
  /** 最小有效样本数：不足时保持设备基准档位 */
  minSample: 5,
  /** 降级阈值：胜率低于此值降一档 */
  downgradeThreshold: 0.55,
  /** 升级阈值：胜率高于此值升一档 */
  upgradeThreshold: 0.7,
  /** Web 无硬件 delegate（纯 CPU）达到 Standard 所需最小逻辑核数 */
  minCoresForStandard: 4,
} as const;

/**
 * 设备基准档位（对齐 device_tier_mapping.selectAiTierForDevice 纯 CPU 分支）：
 * Web 无 TFLite delegate（本地 AI 走 Rust WASM MCTS），以 navigator.hardwareConcurrency
 * 为 CPU 吞吐代理指标：核数 ≥ 4 → Standard，否则 Free；读取失败按 Free 兜底。
 */
export function recommendedAiTier(): AiTier {
  try {
    const cores = navigator.hardwareConcurrency ?? 0;
    return cores >= AI_DIFFICULTY_THRESHOLDS.minCoresForStandard ? 'Standard' : 'Free';
  } catch {
    return 'Free';
  }
}

/**
 * 近 N 场对 AI 胜率统计（对齐 AppDatabase.recentAiBattleWinStats：is_ai_opponent=1
 * 按结束时间降序取 N）。样本口径 matchType=pvp_ai——Flutter 仅 local_ai_battle_page
 * 落 is_ai_opponent=1，军师指导（assistant_sim）不参与胜率自适应；查询失败静默回
 * 空统计（胜率自适应是增强，非对局前置依赖，对齐 _selectAdaptiveConfig catch 分支）。
 */
export function loadRecentAiWinStats(limit = AI_DIFFICULTY_THRESHOLDS.sampleSize): AiWinStats {
  try {
    const recent = loadBattleRecords()
      .filter((r) => r.isAiOpponent === true && r.matchType === 'pvp_ai')
      .slice(0, limit); // loadBattleRecords 已按 endedAt 降序
    const wins = recent.filter((r) => r.result === 'win').length;
    return { totalGames: recent.length, wins, winRate: recent.length === 0 ? 0 : wins / recent.length };
  } catch {
    return { totalGames: 0, wins: 0, winRate: 0 };
  }
}

/** 降一档（最低 Free；Elite 仅防御，实际调用已提前排除） */
function downgrade(tier: AiTier): AiTier {
  switch (tier) {
    case 'Elite':
      return 'Standard';
    case 'Standard':
      return 'Free';
    default:
      return 'Free';
  }
}

/** 升一档（最高 Standard，不升 Elite） */
function upgrade(tier: AiTier): AiTier {
  switch (tier) {
    case 'Free':
      return 'Standard';
    default:
      return tier;
  }
}

/**
 * 依据设备基准档位与历史胜率选择本局 AI 档位（对齐 LocalAiDifficultySelector.selectConfig）：
 * 1. Elite 基准不参与动态调整
 * 2. 样本不足 [minSample] → 保持设备基准
 * 3. 胜率 < [downgradeThreshold] → 降一档
 * 4. 胜率 > [upgradeThreshold] → 升一档
 * 5. 其他 → 保持设备基准
 */
export function selectAiTier(
  baseline: AiTier,
  stats: AiWinStats,
  thresholds: typeof AI_DIFFICULTY_THRESHOLDS = AI_DIFFICULTY_THRESHOLDS,
): AiTier {
  if (baseline === 'Elite') return baseline;
  if (stats.totalGames < thresholds.minSample) return baseline;
  if (stats.winRate < thresholds.downgradeThreshold) return downgrade(baseline);
  if (stats.winRate > thresholds.upgradeThreshold) return upgrade(baseline);
  return baseline;
}

/**
 * 本局推荐档位 = 设备基准 + 胜率自适应（对齐 LocalAiOpponent._selectAdaptiveConfig）。
 * 供 LocalAiBattlePage 挂载时取初始 aiGrade（用户仍可在页面选择 UI 手动改档）。
 */
export function recommendAiTier(stats: AiWinStats = loadRecentAiWinStats()): AiTier {
  return selectAiTier(recommendedAiTier(), stats);
}
