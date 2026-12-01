/**
 * 奉献层数按侧聚合（纯函数，无 IO）。
 *
 * ★ 2026-12-01（本局账本实证 `ledger_1796127132661_735904_1`）：协议把**同一个队伍级
 * 绝对值**挂在同侧不同承受方簇上（吸血 target1=5 / target3=4），旧实现按 target 相加
 * ⇒ 面板显示 ×9，队伍真值 5。两种族语义不同：
 * - **base 族**（`206400x0`，`sync.stack_result` 绝对值）= 队伍级累计，同侧多簇取 **max**；
 * - **实例族**（`2017245x`，ADD/CHANGE 正向增量）= 每簇「获得次数」，同侧多簇 **sum**
 *   才等于本局总授予次数（DBT-PROTO-077 对表口径）。
 *
 * `targets_json` 用行内 `base` 数组标出来源（core/protocol-wire/src/devotion_state.rs）；
 * 缺省 = 纯实例族。任一同侧 target 带 base ⇒ 该 kind 一律按 max 取（base 真源压过实例）。
 *
 * ✅ 符合 L1-016（聚合单点）、L1-019（未知侧不猜、不静默）
 */

export type DevotionSide = 'my' | 'enemy' | 'unknown';

export interface DevotionTargetRow {
  target: number;
  devotions: Readonly<Record<string, number>>;
  /** 该行来自 base 族的 kind 列表；缺省/空 = 全部来自实例族。 */
  base?: readonly string[];
}

export interface DevotionAggregate {
  my: Record<string, number>;
  enemy: Record<string, number>;
  /** 每侧参与聚合的 target 数（0 = 该侧无观测，消费端不得把「未观测」当 0 覆盖引擎）。 */
  mapped: { my: number; enemy: number };
  /** 侧别不可证的 target（不聚合，调用方留痕）。 */
  unmapped: number[];
  /** 定侧结果（诊断留痕用：`1→my / 3→my`）。 */
  resolved: Array<{ target: number; side: 'my' | 'enemy' }>;
}

interface SideBuckets {
  /** kind → 该侧出现的所有值（base 与实例分开记，聚合时分流）。 */
  values: Map<string, { fromBase: number[]; fromInstance: number[] }>;
  targets: number;
}

function emptyBuckets(): SideBuckets {
  return { values: new Map(), targets: 0 };
}

/**
 * @param rows   协议 `devotion_state` 的 targets 数组（未映射侧别的原样传入）
 * @param sideOf target 簇 → 侧别（调用方用 roster/簇主/首发阵容 petId 证据判定）
 */
export function aggregateDevotionsBySide(
  rows: readonly DevotionTargetRow[] | null | undefined,
  sideOf: (target: number) => DevotionSide,
): DevotionAggregate {
  const sides: Record<'my' | 'enemy', SideBuckets> = {
    my: emptyBuckets(),
    enemy: emptyBuckets(),
  };
  const unmapped: number[] = [];
  const resolved: Array<{ target: number; side: 'my' | 'enemy' }> = [];
  for (const row of rows ?? []) {
    if (!row || !Number.isFinite(row.target)) continue;
    const side = sideOf(row.target);
    if (side === 'unknown') {
      unmapped.push(row.target);
      continue;
    }
    resolved.push({ target: row.target, side });
    const bucket = sides[side];
    bucket.targets += 1;
    const baseKinds = new Set(row.base ?? []);
    for (const [kind, raw] of Object.entries(row.devotions ?? {})) {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) continue;
      let entry = bucket.values.get(kind);
      if (!entry) {
        entry = { fromBase: [], fromInstance: [] };
        bucket.values.set(kind, entry);
      }
      (baseKinds.has(kind) ? entry.fromBase : entry.fromInstance).push(n);
    }
  }
  const total = (bucket: SideBuckets): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const [kind, entry] of bucket.values) {
      // base 是队伍级绝对值：同侧多簇取 max；base 出现即压过实例（base 真源）。
      // 只有纯实例族的 kind 才按获得次数求和。
      const value = entry.fromBase.length > 0
        ? Math.max(...entry.fromBase)
        : entry.fromInstance.reduce((a, b) => a + b, 0);
      if (value > 0) out[kind] = value;
    }
    return out;
  };
  return {
    my: total(sides.my),
    enemy: total(sides.enemy),
    mapped: { my: sides.my.targets, enemy: sides.enemy.targets },
    unmapped,
    resolved,
  };
}
