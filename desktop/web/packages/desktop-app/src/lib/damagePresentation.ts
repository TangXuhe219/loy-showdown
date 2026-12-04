/**
 * ADR-444 D4.4：伤害呈现解析器（三链单点）。
 *
 * 输入 = 引擎估算（mostLikely / hp% 区间）+ 协议实测（对位 + 技能 + 存活标签）；
 * 输出 = 主值/副值/来源/警示。纯函数（可单测），不做 IO、不读全局。
 *
 * 口径：
 * - 主值优先级：同目标实测 > 估算 > 无（`—` + 原因码）；
 * - 目标不同 ⇒ 主值估算，实测只进 `history`（tooltip/副行），不冒充当前；
 * - 亡宠施放/亡宠受击实测**不作主值**（可展示但标 dead_*，不进估算对比）；
 * - 场下选中（模拟入场）⇒ 只用估算，实测不得作主值；
 * - 估算区间不含实测 ⇒ **仅当无已知条件变化**才 `model_mismatch`（否则只列历史实测）。
 */
export type DamageSource = 'observed' | 'estimate' | 'none';

export interface ObservedDamageView {
  damage: number;
  /** 观测回合（null = 协议未带，不猜）。 */
  round: number | null;
  /** 受击方名（join 不到 ⇒ null）。 */
  targetName: string | null;
  hits: number;
  actorAlive: boolean | null;
  targetAlive: boolean | null;
  atMs: number | null;
}

export interface DamageEstimateView {
  /** 最可能伤害（绝对值；含连击总数）。 */
  mostLikely: number;
  /** HP% 最可能值。 */
  hpPct: number;
  /** HP% 区间（可选；仅确证时携带）。 */
  hpPctMin?: number | null;
  hpPctMax?: number | null;
  /** 绝对值区间（可选）；有它才判「区间是否含实测」。 */
  damageMin?: number | null;
  damageMax?: number | null;
}

export interface DamagePresentationInput {
  estimate: DamageEstimateView | null;
  /** 当前对位（攻方→受方→技能）的实测；null = 无。 */
  observed: ObservedDamageView | null;
  /** 实测受击方是否就是当前目标（由调用方按身份/槽位判定；null = 不可判 ⇒ 按不同目标）。 */
  sameTarget: boolean | null;
  /** 场下选中（模拟入场）：只用估算。 */
  benchSimulation?: boolean;
  /** 已知条件变化（防御技/未建模增伤/等级不可信等）；true ⇒ 不判模型错。 */
  knownConditionChange?: boolean;
}

export interface DamagePresentation {
  source: DamageSource;
  /** 主值（绝对值）；source='none' ⇒ 0（调用方渲染 `—`/原因）。 */
  primary: number;
  /** 主值 HP%（估算口径；实测无百分比 ⇒ 0）。 */
  primaryPct: number;
  /** 无值原因码（source='none' 时）。 */
  reason?: string;
  /** 同目标实测（主值来源时 = 主值；否则作副行）。 */
  observed?: ObservedDamageView;
  /** 历史实测（目标不同/亡宠/场下）：只展示，不参与主值。 */
  history?: ObservedDamageView;
  /** 估算副行（实测作主值时）。 */
  estimate?: DamageEstimateView;
  /** 主值文案（紧凑；HUD/技能格可用）。 */
  label: string;
  /** 副值文案（可空）。 */
  secondary?: string;
  warning?: 'model_mismatch' | 'dead_actor' | 'dead_target' | 'bench_simulation';
}

function observedLabel(o: ObservedDamageView): string {
  const round = o.round != null ? `R${o.round}` : '回合未知';
  const target = o.targetName ? `，对${o.targetName}` : '';
  const hits = o.hits > 1 ? `×${o.hits}段` : '';
  return `实测 ${o.damage}${hits}（${round}${target}）`;
}

function estimateLabel(e: DamageEstimateView, direction: 'my' | 'enemy'): string {
  const pct =
    e.hpPctMin != null && e.hpPctMax != null && e.hpPctMin !== e.hpPctMax
      ? `${e.hpPctMin}~${e.hpPctMax}%`
      : '';
  if (direction === 'my' && e.hpPct > 0) {
    return pct ? `估算 ${pct}` : `估算 ${e.hpPct}%`;
  }
  return pct ? `估算 ${e.mostLikely}（${pct}）` : `估算 ${e.mostLikely}`;
}

/**
 * 解析一条伤害呈现（纯函数）。
 *
 * `direction` 只影响估算文案的主口径（my = 百分比优先 / enemy = 绝对值优先，
 * 与 ADR-367 `formatSkillDamage` 一致）；主值数值本身不变。
 */
export function resolveDamagePresentation(
  input: DamagePresentationInput,
  direction: 'my' | 'enemy',
): DamagePresentation {
  const estimate = input.estimate && input.estimate.mostLikely > 0 ? input.estimate : null;
  const observed = input.observed && input.observed.damage > 0 ? input.observed : null;
  const deadActor = observed?.actorAlive === false;
  const deadTarget = observed?.targetAlive === false;

  if (input.benchSimulation) {
    if (!estimate) {
      return { source: 'none', primary: 0, primaryPct: 0, reason: 'bench_no_estimate', label: '—', warning: 'bench_simulation' };
    }
    return {
      source: 'estimate',
      primary: estimate.mostLikely,
      primaryPct: estimate.hpPct,
      estimate,
      observed: observed ?? undefined,
      label: estimateLabel(estimate, direction),
      secondary: observed ? observedLabel(observed) : undefined,
      warning: 'bench_simulation',
    };
  }

  const sameTarget = input.sameTarget === true;
  const observedUsable = !!observed && !deadActor && !deadTarget && sameTarget;

  if (observedUsable && observed) {
    const warning = (() => {
      if (input.knownConditionChange) return undefined;
      if (!estimate) return undefined;
      const min = estimate.damageMin ?? null;
      const max = estimate.damageMax ?? null;
      if (min == null || max == null) return undefined;
      return observed.damage < min || observed.damage > max ? 'model_mismatch' : undefined;
    })();
    return {
      source: 'observed',
      primary: observed.damage,
      primaryPct: estimate?.hpPct ?? 0,
      observed,
      estimate: estimate ?? undefined,
      label: observedLabel(observed),
      secondary: estimate ? estimateLabel(estimate, direction) : undefined,
      ...(warning ? { warning } : {}),
    };
  }

  // 实测不可作主值（目标不同/亡宠/场下）：主值估算，实测进历史；没有估算才退实测展示。
  if (estimate) {
    const warning = deadActor ? 'dead_actor' : deadTarget ? 'dead_target' : undefined;
    return {
      source: 'estimate',
      primary: estimate.mostLikely,
      primaryPct: estimate.hpPct,
      estimate,
      ...(observed ? { history: observed } : {}),
      label: estimateLabel(estimate, direction),
      secondary: observed ? observedLabel(observed) : undefined,
      ...(warning ? { warning } : {}),
    };
  }
  if (observed) {
    // 没有估算但有实测：如实展示，标亡宠/历史（不作「当前对位主值」语义）。
    return {
      source: 'observed',
      primary: observed.damage,
      primaryPct: 0,
      observed,
      history: observed,
      label: observedLabel(observed),
      ...(deadActor ? { warning: 'dead_actor' as const } : deadTarget ? { warning: 'dead_target' as const } : {}),
    };
  }
  return { source: 'none', primary: 0, primaryPct: 0, reason: 'no_estimate_no_observation', label: '—' };
}
