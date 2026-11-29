/**
 * ADR-303 D4：阵容主列表聚合——固定部分相同的**全固定阵容**与**含随机位阵容**合并成一张卡。
 *
 * 用户口径（2026-11-09）：「有些携带随机精灵的阵容的固定精灵其实是一样的，像这类阵容其实
 * 可以放在同一个呈现，这样随机阵容也可以复用 6 固定阵容的卡片」。
 *
 * 分组键 = 服务端算好的**形态级**固定位组成键（`composition_key` 用于全固定行 /
 * `fixed_composition_key` 用于骨架行——同一 uid 空间，前端只做 join 不做归一，L1-016）。
 * 不可分组的行（键为 null：含未识别槽/纯随机队）各自独立成卡（`key` 兜底唯一）。
 *
 * 计数口径：卡面 usage/胜负 = 变体之和（随机局是真实对局，必须计入使用率分母——
 * 否则「用了这套固定位」的样本被低估）；胜率为加权合并（Σwin/Σdecided），
 * 不做算术平均（假精确，L1-019）。
 */
import type { TeamCompositionEntry, TeamSkeletonEntry } from '../api/analytics';

/** 变体 = 全固定一档 + 若干随机构成。 */
export interface TeamVariantGroup {
  /** 分组键（形态级 uid 串；不可分组行用 `solo:<hash>` 兜底，保证唯一）。 */
  key: string;
  /** 全固定阵容行（可空：该固定位只被随机队用过）。 */
  fixed: TeamCompositionEntry | null;
  /** 含随机位变体（按使用次数降序）。 */
  randomVariants: TeamSkeletonEntry[];
  /** 卡面固定位展示名（优先取全固定行；否则取变体 fixed_pet_names）。 */
  fixedPetNames: string[];
  /** 卡面聚合统计（变体求和；胜率加权合并）。 */
  usageCount: number;
  winRate: number;
  winRatePlayer: number | null;
  winRateSufficient: boolean;
  /** 任一成员有公开来源即亮（点卡进第二层看各行来源数）。 */
  hasPublicSource: boolean;
  /** 随机位数量集合（卡面「+N 随机」角标；多构成时取出现最多的槽数或 d 直接展示变体数）。 */
  randomSlotCount: number;
}

/** 单个变体的胜率优先用玩家口径（ADR-176 修订）。 */
function rateOf(v: { win_rate_player?: number | null; win_rate: number }): number {
  return typeof v.win_rate_player === 'number' ? v.win_rate_player : v.win_rate;
}

function decidedOf(v: {
  win_rate_decided?: number;
  win_count?: number;
  loss_count?: number;
}): number {
  if (typeof v.win_rate_decided === 'number') return v.win_rate_decided;
  return (v.win_count ?? 0) + (v.loss_count ?? 0);
}

/**
 * 合并主列表（固定部分分组）。返回顺序 = 组内最大使用次数降序（与原榜单排序语义一致）。
 */
export function groupTeamVariants(
  entries: TeamCompositionEntry[],
  skeletons: TeamSkeletonEntry[],
): TeamVariantGroup[] {
  const groups = new Map<string, TeamVariantGroup>();

  const ensure = (key: string, fixedNames: string[]): TeamVariantGroup => {
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        fixed: null,
        randomVariants: [],
        fixedPetNames: fixedNames,
        usageCount: 0,
        winRate: 0,
        winRatePlayer: null,
        winRateSufficient: false,
        hasPublicSource: false,
        randomSlotCount: 0,
      };
      groups.set(key, g);
    }
    return g;
  };

  for (const e of entries) {
    const key = e.composition_key ?? `solo:${e.team_identity}`;
    const g = ensure(key, e.pet_names ?? []);
    g.fixed = e;
    if (e.has_public_source) g.hasPublicSource = true;
  }
  for (const s of skeletons) {
    const key = s.fixed_composition_key ?? `solo:${s.skeleton_key}`;
    const g = ensure(key, s.fixed_pet_names ?? []);
    g.randomVariants.push(s);
    if (s.has_public_source) g.hasPublicSource = true;
  }

  const out: TeamVariantGroup[] = [];
  for (const g of groups.values()) {
    // 聚合：使用次数求和；胜率 = Σwin / Σdecided（加权，非算术平均）。
    const all = [g.fixed, ...g.randomVariants].filter(Boolean) as Array<
      TeamCompositionEntry | TeamSkeletonEntry
    >;
    let usage = 0;
    let winSum = 0;
    let decidedSum = 0;
    let playerWeight = 0;
    let playerSum = 0;
    let sufficient = false;
    for (const v of all) {
      usage += v.usage_count ?? 0;
      const decided = decidedOf(v);
      if (decided > 0) {
        decidedSum += decided;
        winSum += rateOf(v) * decided;
        if (typeof v.win_rate_player === 'number') {
          playerWeight += decided;
          playerSum += v.win_rate_player * decided;
        }
      }
      if (v.win_rate_sufficient) sufficient = true;
    }
    g.usageCount = usage;
    g.winRate = decidedSum > 0 ? winSum / decidedSum : 0;
    g.winRatePlayer = playerWeight > 0 ? playerSum / playerWeight : null;
    g.winRateSufficient = sufficient && decidedSum > 0;
    g.randomSlotCount = g.randomVariants.reduce((m, s) => Math.max(m, s.random_slots), 0);
    g.randomVariants.sort((a, b) => b.usage_count - a.usage_count);
    if (g.fixedPetNames.length === 0 && g.randomVariants.length > 0) {
      g.fixedPetNames = g.randomVariants[0].fixed_pet_names ?? [];
    }
    out.push(g);
  }
  out.sort((a, b) => b.usageCount - a.usageCount);
  return out;
}
