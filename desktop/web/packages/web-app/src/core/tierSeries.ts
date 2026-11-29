/**
 * 精灵梯度分时间序列（ADR-133 P6）——纯函数，逐桶消费既有梯度计算器。
 *
 * 实际实现效果：服务端 `/analytics/tier-series` 返回每桶全量精灵计数行；本模块对
 * 每桶跑既有 `calculatePetTiers`（T0~T3 百分位分组）与 `calculatePetCompositeScore`
 * （胜率×0.5 + 归一化使用率×0.5）——**梯度公式不新造**（L1-016，沿用审计过的计算器），
 * 只做「取该精灵该桶的分与档」的装配。该精灵某桶缺席 → 该点为 null（图上断线，
 * 不猜不补零）。
 *
 * ✅ 符合 L1-003（纯函数装配非业务公式）、L2-004（可独立单测）
 */
import type { PetUsageEntry } from '../api/analytics';
import { calculatePetCompositeScore, calculatePetTiers, type TierLevel } from '../data/tierCalculator';

/** 单桶数据点：score = 梯度综合评分（0~1）；tier = 该桶 T0~T3；缺席 = null。 */
export interface TierPoint {
  bucket: string;
  score: number | null;
  tier: TierLevel | null;
  usage: number;
}

/** 服务端桶结构（entries 与 PetUsageEntry 同型）。 */
export interface TierSeriesBucket {
  bucket: string;
  entries: PetUsageEntry[];
}

/**
 * 取某精灵的梯度序列（桶序 = 传入序）。
 * 名字匹配：精确优先，失败回退 trim + 去零宽归一（与查表边界归一同口径）。
 */
export function tierSeriesFor(buckets: readonly TierSeriesBucket[], petName: string): TierPoint[] {
  const ZERO_WIDTH = new Set([0x200b, 0x200c, 0x200d, 0xfeff]);
  const norm = (s: string) =>
    Array.from(s.trim())
      .filter((ch) => !ZERO_WIDTH.has(ch.codePointAt(0) ?? 0))
      .join('');
  return buckets.map((b) => {
    const entry =
      b.entries.find((e) => e.pet_name === petName) ??
      b.entries.find((e) => norm(e.pet_name) === norm(petName));
    if (!entry) return { bucket: b.bucket, score: null, tier: null, usage: 0 };
    const maxUsage = Math.max(...b.entries.map((e) => e.usage_count), 0);
    const score = calculatePetCompositeScore(entry, maxUsage);
    let tier: TierLevel | null = null;
    for (const g of calculatePetTiers(b.entries)) {
      if (g.pets.some((p) => p.pet_name === entry.pet_name)) {
        tier = g.tier;
        break;
      }
    }
    return { bucket: b.bucket, score, tier, usage: entry.usage_count };
  });
}
