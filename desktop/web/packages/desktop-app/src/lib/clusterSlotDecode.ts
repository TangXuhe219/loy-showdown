/**
 * 簇 id →（侧别，侧内槽位 0 基）的纯解码口（2026-12-02）。
 *
 * 为什么单独成模块：协议侧「谁是 1..6、谁是 401..406」由本局 `myClusterBase()` 决定
 * （两段每局互换），不是固定常量。实测伤害对位曾把 `1..6` 硬编码成 my、`401..406`
 * 硬编码成 enemy——我方 base=401 的局里，我方 `actor=406` 被当成敌方，实测伤害整条被拒，
 * 面板回落模型估算（实机：水炮实测 286 / 61%，面板 233 / 51%）。
 *
 * 口径：只认两段六槽（base..base+5）；供给簇（7-9 / 407-409）与段外 id 一律 null（不猜）。
 * 纯函数、零依赖，Node 冒烟可直载（与 `skillSlotComposition.ts` 同款）。
 */
export type ClusterBase = 1 | 401;

export interface DecodedClusterSlot {
  side: 'my' | 'enemy';
  /** 侧内槽位（0 基）。 */
  slot: number;
}

/** 把任意数值归一成两段基址之一（非 401 一律按 1 处理，与既有 `myClusterBase` 值域一致）。 */
export function normalizeClusterBase(base: number): ClusterBase {
  return base === 401 ? 401 : 1;
}

/**
 * 簇 id →（侧别，槽位）。`myBase` 必须传本局我方段基（1 或 401）。
 *
 * 例：`myBase=401` ⇒ `406 → my/5`、`1 → enemy/0`；
 *     `myBase=1`   ⇒ `1 → my/0`、`406 → enemy/5`。
 */
export function decodeClusterSlotWithBase(
  cluster: number,
  myBase: ClusterBase,
): DecodedClusterSlot | null {
  if (!Number.isInteger(cluster) || cluster <= 0) return null;
  const enemyBase: ClusterBase = myBase === 401 ? 1 : 401;
  if (cluster >= myBase && cluster <= myBase + 5) {
    return { side: 'my', slot: cluster - myBase };
  }
  if (cluster >= enemyBase && cluster <= enemyBase + 5) {
    return { side: 'enemy', slot: cluster - enemyBase };
  }
  return null;
}
