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

/** 侧别证据来源（日志留痕：每个 target 靠哪一源定侧，便于「抓到了但没显示」归因）。 */
export type DevotionSideSource = 'owner' | 'roster' | 'enter_lineup' | 'segment' | 'none';

/** 侧别解析证据（调用方从本局状态装配；本模块保持纯函数可单测）。 */
export interface DevotionSideEvidence {
  /** 簇 → playerId（对局池；null = 该簇无池证据）。 */
  ownerOf: (cluster: number) => number | null;
  /** playerId → 侧别（myPlayerId 未定时返回 unknown）。 */
  sideOfPlayer: (playerId: number) => DevotionSide;
  /** 结算 roster 行归属（该侧名单是否含此簇）。 */
  rosterSideOf: (cluster: number) => DevotionSide;
  /** 开局 enter_lineup petId（簇号）归属。 */
  enterLineupSideOf: (cluster: number) => DevotionSide;
  /**
   * 段基解码（我方段基由 clusterOwner 段多数派 / 我方 min 簇派生，**不是**硬编码
   * 「1..6=我」）；无段证据时必须返回 unknown（L1-019 不猜）。
   */
  segmentSideOf: (cluster: number) => DevotionSide;
}

/**
 * 奉献 target 簇 → 侧别（ADR-390 证据链 + ADR-459 补第四源）。
 *
 * 证据优先级：`clusterOwner`（对局池 playerId）→ 结算 roster → 开局 enter_lineup
 * petId → **段基解码**（派生证据，带「无段证据不猜」闸）。
 *
 * ★ 2026-12-06（实机局：敌方奉献 401~405 全被跳过，面板敌方奉献为空）：
 * 前三源在对局中可能整体缺席——对局池只覆盖我方簇（敌方无 playerId）、结算 roster
 * 要到结算才到、enter_lineup 的敌方 petId 可能缺行。旧实现三源皆缺就判 unknown ⇒
 * 协议已累计的敌方奉献被整批丢弃。第四源用与显示侧**同一套**段基解码
 * （`sideOfCluster`：base 由 clusterOwner 段多数派/我方 min 簇派生，无证据返回
 * unknown），不是「1..6=我」硬编码；base=401 的镜像局同样成立。
 *
 * 另修：owner 存在但 `sideOfPlayer` 返回 unknown（myPlayerId 未定）时，旧实现直接
 * 返回 unknown、不再看后面三源；现在继续下探。
 */
export function resolveDevotionTargetSide(
  cluster: number,
  ev: DevotionSideEvidence,
): { side: DevotionSide; source: DevotionSideSource } {
  const owner = ev.ownerOf(cluster);
  if (owner != null) {
    const side = ev.sideOfPlayer(owner);
    if (side !== 'unknown') return { side, source: 'owner' };
  }
  const roster = ev.rosterSideOf(cluster);
  if (roster !== 'unknown') return { side: roster, source: 'roster' };
  const enter = ev.enterLineupSideOf(cluster);
  if (enter !== 'unknown') return { side: enter, source: 'enter_lineup' };
  const segment = ev.segmentSideOf(cluster);
  if (segment !== 'unknown') return { side: segment, source: 'segment' };
  return { side: 'unknown', source: 'none' };
}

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
