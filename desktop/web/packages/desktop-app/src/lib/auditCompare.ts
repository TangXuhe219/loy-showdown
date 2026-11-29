/**
 * 审计判据纯函数（ADR-359）——**零依赖、可单测**。
 *
 * 三个判据：
 * 1. `compareSkillFace`：面板号位板 ids vs 协议池面 ids。**多重集合比较**——协议
 *    `equippedIds` 是传动前顺序，面板 `order` 是传动后顺序，比顺序必假报（ADR-359 探查）。
 * 2. `compareObservedSubset`：敌方「面板技能 ⊆ 已观测施放 ∪ 学习面」——协议不给敌方
 *    携带面，只能做部分证据，不能判「携带面不一致」。
 * 3. `classifyPerformParity`：施放事件↔动作行的闭合等式与丢行分类。
 *
 * 纪律：判据不足返回 `unjudgeable`/`null`，绝不把「无证据」当「一致」或「不一致」。
 */

/** 多重集合差：返回只在 a / 只在 b 里的元素（各保留重复计数，升序输出）。 */
export function multisetDiff(a: readonly number[], b: readonly number[]): { onlyA: number[]; onlyB: number[] } {
  const count = new Map<number, number>();
  for (const x of a) count.set(x, (count.get(x) ?? 0) + 1);
  for (const x of b) count.set(x, (count.get(x) ?? 0) - 1);
  const onlyA: number[] = [];
  const onlyB: number[] = [];
  for (const [id, n] of count) {
    for (let i = 0; i < Math.abs(n); i += 1) {
      if (n > 0) onlyA.push(id);
      else onlyB.push(id);
    }
  }
  onlyA.sort((x, y) => x - y);
  onlyB.sort((x, y) => x - y);
  return { onlyA, onlyB };
}

export type FaceVerdict = 'match' | 'mismatch' | 'unjudgeable';

/**
 * 面板技能面 vs 协议池面（多重集合）。
 *
 * @param panelIds 面板板行 ids（占位过滤后）
 * @param protocolIds 协议 `equippedIds` 原样
 * @param panelSuppressed 板被抑制（未知精灵/学习面预填>4 行等）⇒ 不可判，不报假警
 */
export function compareSkillFace(
  panelIds: readonly number[],
  protocolIds: readonly number[],
  panelSuppressed = false,
): { verdict: FaceVerdict; onlyPanel: number[]; onlyProtocol: number[] } {
  if (panelSuppressed || panelIds.length === 0 || protocolIds.length === 0) {
    return { verdict: 'unjudgeable', onlyPanel: [], onlyProtocol: [] };
  }
  const { onlyA, onlyB } = multisetDiff(panelIds, protocolIds);
  return {
    verdict: onlyA.length === 0 && onlyB.length === 0 ? 'match' : 'mismatch',
    onlyPanel: onlyA,
    onlyProtocol: onlyB,
  };
}

/**
 * 敌方「面板技能」是否能在**部分证据**里被解释：已观测施放 ∪ 学习面。
 *
 * 协议不给敌方携带面（0x131a 池只装我方全队，实测）⇒ 这条**只做提示**：
 * 面板出现「既没观测过、也不在已学面」的技能时记 info，绝不判协议错。
 */
export function compareObservedSubset(
  panelIds: readonly number[],
  observedIds: readonly number[],
  learnedIds: readonly number[],
): { unexplained: number[]; explainable: boolean } {
  if (panelIds.length === 0 || (observedIds.length === 0 && learnedIds.length === 0)) {
    return { unexplained: [], explainable: false };
  }
  const known = new Set<number>([...observedIds, ...learnedIds]);
  return { unexplained: panelIds.filter((id) => !known.has(id)), explainable: true };
}

/**
 * 动作行形态审计（ADR-357/359）——找出「不属于任何已知动作形态」的行。
 *
 * 判据（结构）：
 * - `switch`：结构化 `switchToName` 存在，或行文含 `（换人）/（补位上场）/换上`；
 * - `skill`：**跳过伤害行**（`damageLine=true` 且 kind 也是 skill——局21 假阳性实锤），
 *   其余必须含 `【技能名】`；
 * - 其他 kind 不审（行文多样，无固定判据）。
 */
export function auditActionShapes(
  actions: ReadonlyArray<{
    kind: string;
    text: string;
    damageLine?: boolean;
    switchToName?: string | null;
  }>,
): string[] {
  const bad: string[] = [];
  for (const a of actions) {
    if (a.kind === 'switch') {
      if (a.switchToName) continue;
      if (!/（换人）|（补位上场）|换上/.test(a.text)) bad.push(a.text);
      continue;
    }
    if (a.kind === 'skill') {
      // ★ 局21：伤害行 kind 也是 'skill'（复用行桶），行文是「受到 N 伤害」——
      // 不跳会把每条伤害都报成「语义可疑」（实机 10+ 条假阳性）。
      if (a.damageLine) continue;
      if (!/【.+?】/.test(a.text)) bad.push(a.text);
    }
  }
  return bad;
}

/** 施放对拍计数（与 `protocolTruthFeed.getPerformParityCounters()` 同形）。 */export interface PerformParityCounters {
  rawEt1: number;
  keyEt1: number;
  logicalEt1: number;
  csRows: number;
  dropCatalogsNotReady: number;
  dropBatchException: number;
  dropRetryPendingAtEnd: number;
  dropRetryBudgetExceeded: number;
  dropRetryQueueOverflow: number;
  dropActionSeen: number;
  et1NullSkill: number;
  dedupSeenKey: number;
  dedupReplayWindow: number;
  tailFlushLoss: number;
  pendingRetry: number;
}

/**
 * 闭合等式分类：
 *
 * ```
 * 应产行上限 logicalEt1 = csRows + 各类丢弃
 * 收到 rawEt1 = logicalEt1 + 两级去重 + 目录未就绪 + 结算尾丢 + 批次异常(不可逐条归因)
 * ```
 *
 * @returns `unexplained` = 无法用已知路径解释的差额（>0 说明还有未计数的丢行点——
 *   这本身就是审计要抓的洞，标 `investigate=true`）。
 */
export function classifyPerformParity(c: PerformParityCounters): {
  /** 应产行上限。 */
  expectedRows: number;
  /** 实际产行。 */
  rows: number;
  /** 已归因丢弃合计（不含 pendingRetry 之外的结算尾丢）。 */
  attributedDrops: number;
  /** 应产行里未成行且未归因的数量。 */
  unexplained: number;
  /** 是否要求人工/后续审计（有未归因或批次异常或重试残留）。 */
  investigate: boolean;
  /** 丢失率（unexplained+attributed）/expectedRows；expectedRows=0 时为 0。 */
  lossRatio: number;
  /** warn 级判定（比率≥2% 或存在批次异常/重试残留/结算尾丢）。 */
  warn: boolean;
} {
  const expectedRows = c.logicalEt1;
  const rows = c.csRows;
  const attributedDrops =
    c.dropActionSeen + c.dropRetryBudgetExceeded + c.dropRetryQueueOverflow + c.dropRetryPendingAtEnd;
  const unexplained = Math.max(0, expectedRows - rows - attributedDrops);
  const lossRatio = expectedRows > 0 ? (unexplained + attributedDrops) / expectedRows : 0;
  // investigate = 有任何丢失迹象（含已归因）⇒ 调用方记 info；warn 只在「有未归因」或
  // 丢失率 ≥5%（局22 实参：单条重试预算丢弃=2.4% 就报 warn 过吵，已归因的少量丢弃属正常）。
  const investigate =
    unexplained > 0
    || attributedDrops > 0
    || c.dropBatchException > 0
    || c.dropRetryPendingAtEnd > 0
    || c.tailFlushLoss > 0;
  const warn = unexplained > 0 || lossRatio >= 0.05;
  return { expectedRows, rows, attributedDrops, unexplained, investigate, lossRatio, warn };
}
