/**
 * 技能栏归属判定（纯函数 · 零依赖 · ADR-473 链路 A）。
 *
 * 对局里一只宠有两套编号：**簇 id**（按侧分段，每局哪侧占低段随机）与**实体 id**（每侧
 * 各自从 1 编起）。两套编号数值可以相同而不是同一只宠。技能栏缓存按簇 id 存取，所以：
 *
 * 1. 一条技能栏先由簇 id 定「属于哪一侧」，归属判定**只在这一侧内**做——对侧永不参与；
 * 2. 「是不是当前出战」只在同一套编号内比：已确认出战簇 ↔ 簇 id，出战实体 ↔ 实体 id。
 *
 * 事故形态（2026-12-13 实机，一局 6 次）：我方 6 号位的技能栏到达时，敌方出战宠的实体 id
 * 恰好也是 6。旧实现写的是「出战实体 === 簇 id 或 出战簇 === 簇 id」且两侧都试，于是
 * 把我方这只的四个技能写到了敌方出战宠的技能面上，下游推断 / 讲解 / 敌方动作列表全跟着错。
 */

export type SkillBarSide = 'my' | 'enemy';
/** 簇的侧别；`unknown` = 判不出（段外 / 证据缺席），一律按「不可用」处理，不猜。 */
export type ClusterSide = SkillBarSide | 'unknown';

export interface SkillBarOwnerProbe {
  /** 技能栏的归属 id（簇空间）。 */
  cluster: number;
  /** 该簇属于哪一侧。 */
  side: ClusterSide;
  /** 该侧已确认的出战簇（未确认 / 出战名对不上 ⇒ null）。 */
  activeCluster: number | null;
  /** 本簇对应的实体 id（名单未到 ⇒ null）。 */
  entity: number | null;
  /** 该侧当前出战实体（未观测 ⇒ null）。 */
  activeEntity: number | null;
}

export type SkillBarOwnerVerdict =
  | { owned: true; via: 'cluster' | 'entity' }
  | { owned: false; reason: 'bad-cluster' | 'not-active' };

/**
 * 这条技能栏是不是「该侧当前出战宠」的。
 * 出战簇命中优先（Rust 已确认的出战位）；出战簇拿不到时才看出战实体——此时比的是
 * 「本簇的实体」与「该侧出战实体」，两边都在同一侧、同一套编号内。
 */
export function judgeSkillBarOwner(p: SkillBarOwnerProbe): SkillBarOwnerVerdict {
  if (p.side === 'unknown') return { owned: false, reason: 'bad-cluster' };
  if (p.activeCluster != null && p.activeCluster === p.cluster) return { owned: true, via: 'cluster' };
  if (p.entity != null && p.activeEntity != null && p.entity === p.activeEntity) {
    return { owned: true, via: 'entity' };
  }
  return { owned: false, reason: 'not-active' };
}

/**
 * 出战实体 → 该侧的簇 id：在「簇 → 实体」表里反查，且只认落在 `side` 这一侧的簇。
 * 实体 id 每侧各自编号，不限定侧别会反查到对侧的同号宠。查不到 ⇒ null（不按名兜底：
 * 同名双宠会串）。
 */
export function findClusterOfEntity(
  side: SkillBarSide,
  entity: number | null | undefined,
  entityOfClusterTable: ReadonlyMap<number, number>,
  sideOfCluster: (cluster: number) => SkillBarSide | null,
): number | null {
  if (entity == null) return null;
  for (const [cluster, tableEntity] of entityOfClusterTable) {
    if (tableEntity === entity && sideOfCluster(cluster) === side) return cluster;
  }
  return null;
}
