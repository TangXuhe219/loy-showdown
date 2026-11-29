/**
 * 技能语义声明解析（ADR-358）——**纯函数、零依赖、可单测**。
 *
 * 数据来源 = 游戏 `SKILL_CONF` 的 `desc` 文本，其中内嵌官方语义 token：
 * `<desc_id=1003>脱离</>`（词表 `term_glossaries`：脱离 =「精灵离场，并选择队伍里
 * 一只其他精灵替换入场」）。
 *
 * 为什么可以据此做审计：这是**官方声明**（不是我们从行为反推语义），符合 L1-019
 * 「有据判据」；解析结果只用于**诊断**（换人因果链），不参与任何计算或赋值。
 */

/** 强制离场方向。`opposite` = 强制对手换下；`self` = 自己离场；`either` = 文本未指明。 */
export type ForcedSwitchDirection = 'opposite' | 'self' | 'either';

/** 官方语义 token：脱离（desc_1003）。 */
const DETACH_TOKEN = 'desc_id=1003';
/** 应对类 token（1015 应对状态 / 1016 应对攻击 / 1017 应对防御）。 */
const COUNTER_TOKENS = ['desc_id=1015', 'desc_id=1016', 'desc_id=1017'];

/**
 * ★ ADR-360：该技能的效果是否**以应对成功为前提**（desc 引用应对 token）。
 *
 * 为什么必须区分（局21 假阳性实锤）：【应对！吓退】声明「应对攻击：敌方脱离」——
 * 但只有**应对成功**时才会触发强制换人。全量登记期望会把「应对失败/没触发」误报成
 * 「声明了强制离场却没换人」。故 counter-gated 技能**不做无条件因果审计**（没有可靠的
 * 应对成功事件源时宁可不判，L1-019）。
 */
export function isCounterGated(desc: string | null | undefined): boolean {
  const text = typeof desc === 'string' ? desc : '';
  return COUNTER_TOKENS.some((t) => text.includes(t));
}

/**
 * 从技能描述里解析「脱离」是否被声明，以及方向。
 *
 * 方向判据：token **前面 16 个字符**里出现
 * - 敌方/对手/目标 ⇒ `opposite`
 * - 我方/自身/自己 ⇒ `self`
 * - 都没有 ⇒ `either`（审计时两侧任一换人均可满足）
 *
 * @returns `null` = 该描述没有声明脱离（绝大多数技能）。
 */
export function parseForcedSwitchDirection(desc: string | null | undefined): ForcedSwitchDirection | null {
  const text = typeof desc === 'string' ? desc : '';
  const idx = text.indexOf(DETACH_TOKEN);
  if (idx < 0) return null;
  const before = text.slice(Math.max(0, idx - 16), idx);
  // 大多数写法把方向放在 token 前（吓退：「…：敌方<desc_id=1003>脱离</>」）；也兼容
  // 方向写在 token 后同一子句的写法（「<desc_id=1003>脱离</>：自身离场」）。
  const after = text.slice(idx + DETACH_TOKEN.length, idx + DETACH_TOKEN.length + 24);
  const pick = (s: string): ForcedSwitchDirection | null =>
    /敌方|对手|目标/.test(s) ? 'opposite' : /我方|自身|自己/.test(s) ? 'self' : null;
  return pick(before) ?? pick(after) ?? 'either';
}

/**
 * 协议同步块的伤害↔HP 自洽审计（ADR-358）——**事件级**配对。
 *
 * 关键事实（用本机账本实测修正）：`damage/overflow` 与 `hpChange/hpAfter` 出现在
 * **同一事件的不同行**（et=4 伤害行 vs HP 行，`target` 相同）——逐行配对永远采不到样本
 *（初版就踩了这个坑，用 6 局账本验证时样本数=0）。故按 `target` 聚合后再判。
 *
 * 判据（Rust `PetSyncInfo` 官方语义）：
 * - 非击杀（overflow ≥ 0 / 缺省）：`damage === -hpChange`；
 * - 击杀（overflow < 0）：`damage === -hpChange - overflow`
 *   （例：伤害 91 打死 78 血 ⇒ hpChange=-78, overflow=-13 ⇒ 91 ✓）。
 *
 * 不构成干净样本（缺一侧 / 同 target 多段伤害行）⇒ 跳过，不猜（L1-019）。
 */
export interface SyncAuditMismatch {
  target: number | null;
  damage: number;
  hpChange: number;
  overflow: number;
  expect: number;
}

export interface SyncAuditResult {
  /** 构成干净配对的样本数（分母）。 */
  checks: number;
  mismatches: SyncAuditMismatch[];
}

export function auditSyncRows(
  sync: ReadonlyArray<{ damage?: unknown; hpChange?: unknown; overflow?: unknown; target?: unknown }>,
): SyncAuditResult {
  type Agg = {
    damages: number[];
    overflows: number[];
    hpChanges: number[];
  };
  const byTarget = new Map<number | null, Agg>();
  const keyOf = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  for (const row of sync) {
    const k = keyOf(row.target);
    const agg = byTarget.get(k) ?? { damages: [], overflows: [], hpChanges: [] };
    if (typeof row.damage === 'number') agg.damages.push(row.damage);
    if (typeof row.overflow === 'number') agg.overflows.push(row.overflow);
    if (typeof row.hpChange === 'number') agg.hpChanges.push(row.hpChange);
    byTarget.set(k, agg);
  }
  let checks = 0;
  const mismatches: SyncAuditMismatch[] = [];
  for (const [target, agg] of byTarget) {
    // 干净样本：恰好一条伤害行 + 恰好一条 hpChange 行 + hpChange 为负（有实扣）。
    if (agg.damages.length !== 1 || agg.hpChanges.length !== 1) continue;
    const damage = agg.damages[0];
    const hpChange = agg.hpChanges[0];
    if (!(damage > 0) || !(hpChange < 0)) continue;
    const overflow = agg.overflows.length === 1 ? agg.overflows[0] : 0;
    const expect = overflow < 0 ? -hpChange - overflow : -hpChange;
    checks += 1;
    if (expect !== damage) mismatches.push({ target, damage, hpChange, overflow, expect });
  }
  return { checks, mismatches };
}

/**
 * 单行口径（保留给「本行自带 damage+hpChange」的旧语料/探针使用）。
 *
 * @deprecated ADR-358 起活链路一律用 [`auditSyncRows`]（事件级配对）；本函数只服务
 * 单行同时携带两字段的历史语料。
 */
export function expectedDamageFromSync(row: {
  damage?: unknown;
  hpChange?: unknown;
  overflow?: unknown;
}): number | null {
  const damage = typeof row.damage === 'number' ? row.damage : null;
  const hpChange = typeof row.hpChange === 'number' ? row.hpChange : null;
  if (damage == null || hpChange == null || hpChange >= 0) return null;
  const overflow = typeof row.overflow === 'number' ? row.overflow : 0;
  return overflow < 0 ? -hpChange - overflow : -hpChange;
}
