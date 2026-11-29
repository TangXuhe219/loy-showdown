/**
 * 首发分析 · 引擎对位评分（纯 TS 编排，伤害真源 = Rust 引擎 L1-018）。
 *
 * 本模块**不实现伤害公式**：所有伤害数字来自注入的 `PreviewFn`（生产 = wasm
 * `battle_preview_damage_between` 免会话 1v1 预览；测试 = 固定桩）。TS 只负责：
 * - 按「我方实际配置 / 敌方先验配置」组装对比；
 * - 汇总 2~3 个敌方性格/个体假设下的伤害区间（保守看下限、风险看上限）；
 * - 速度先手关系、击杀回合、应对技/防御技提示；
 * - 输出可解释的评分与理由。
 *
 * 口径纪律（L1-019）：
 * - 敌方配置是「使用率先验假设」，不是实测；伤害区间必须随文案标注来源；
 * - 无引擎预览时退化为属性/速度先验，**不伪造伤害数字**；
 * - 击杀回合按区间给出，不把单点估计冒充确定值。
 *
 * ✅ 符合 L1-003（纯逻辑）、L1-018（伤害来自引擎）、L2-004（可单测）
 */
import type { TypeChart } from '../data/typeChartCatalog';
import { multiplierAgainst } from '../data/typeChartCatalog';

/** 技能面（展示/评分用；引擎快照里另有完整字段）。 */
export interface StarterSkillInfo {
  name: string;
  type: string;
  category: string;
  power: number;
  energyCost: number;
  /** 引擎应对类型（counterStatus/counterAttack/...；空 = 无）。 */
  counterType?: string;
  /** 敌方使用率先验（0~1；仅敌方假设面有值，不是实际携带概率）。 */
  priorShare?: number;
}

/** 参战精灵（双方同构；我方 = 实际配置，敌方 = 先验假设配置）。 */
export interface StarterCombatant {
  slot: number;
  name: string;
  formName: string;
  types: string[];
  hp: number;
  attack: number;
  magicAttack: number;
  defense: number;
  magicDefense: number;
  speed: number;
  /** 敌方速度理论区间（我方通常不填；缺省 = 当前 speed）。 */
  speedMin?: number;
  speedMax?: number;
  /** 引擎快照（含 stats + skills；先验主配置）。 */
  snap: Record<string, unknown>;
  /** 敌方防御向假设（HP/双防满个体）——用于「我方伤害」保守下限。 */
  bulkSnap?: Record<string, unknown>;
  /** 敌方进攻向假设（攻/魔攻满个体 + 加速性格）——用于「敌方伤害」风险上限。 */
  offenseSnap?: Record<string, unknown>;
  /** 配置来源：带入队/阵容库/图鉴兜底。 */
  configSource: 'configured' | 'catalog' | 'usage';
  /** 技能面（攻击/防御/状态；敌方带使用率先验）。 */
  skills: StarterSkillInfo[];
  /** 先验性格名（展示用；无 = 未假设）。 */
  natureName?: string | null;
}

/** 免会话伤害预览（attacker 对 defender 的全部攻击技能行）。 */
export type PreviewFn = (
  attackerSnap: Record<string, unknown>,
  defenderSnap: Record<string, unknown>,
) => Array<{ name: string; damage: number }> | null;

export interface DamageRange {
  /** 最佳技能名（按保守下限选）。 */
  skillName: string;
  min: number;
  max: number;
}

export type SpeedRelation = 'first' | 'tie' | 'slow';

export interface LeadEvaluation {
  pet: StarterCombatant;
  target: StarterCombatant;
  /** 我方对敌方伤害区间（null = 无引擎预览/无攻击技）。 */
  myDamage: DamageRange | null;
  /** 敌方对我方伤害区间（null = 同上）。 */
  enemyDamage: DamageRange | null;
  myPct: { min: number; max: number } | null;
  enemyPct: { min: number; max: number } | null;
  myTurns: { min: number; max: number } | null;
  enemyTurns: { min: number; max: number } | null;
  speed: SpeedRelation;
  /** 我方携带的防御技（应对攻击；无 = null）。 */
  counterSkill: StarterSkillInfo | null;
  /** 敌方可能携带的防御技（会应对我方攻击；无 = null）。 */
  enemyDefenseSkill: StarterSkillInfo | null;
  score: number;
  reasons: string[];
}

const isAttack = (s: StarterSkillInfo): boolean =>
  s.category === 'physical' || s.category === 'magical';

const isDefense = (s: StarterSkillInfo): boolean => s.category === 'defense';

/** 显示名（形态名与物种名不同时带括号）。 */
export function combatantLabel(p: StarterCombatant): string {
  const form = (p.formName ?? '').trim();
  return form ? `${p.name}（${form}）` : p.name;
}

/** 速度先手关系：用敌方理论区间判断（上限也快不过 = 稳先手；下限也快不过我方 = 必后手）。 */
export function speedRelation(mySpeed: number, enemy: StarterCombatant): SpeedRelation {
  const max = enemy.speedMax ?? enemy.speed;
  const min = enemy.speedMin ?? enemy.speed;
  if (mySpeed > max) return 'first';
  if (mySpeed < min) return 'slow';
  return 'tie';
}

export function speedRelationText(rel: SpeedRelation, mySpeed: number, enemy: StarterCombatant): string {
  const min = enemy.speedMin ?? enemy.speed;
  const max = enemy.speedMax ?? enemy.speed;
  const range = min === max ? `${max}` : `${min}~${max}`;
  if (rel === 'first') return `速度 ${mySpeed} > 对方上限 ${max}（稳先手）`;
  if (rel === 'slow') return `速度 ${mySpeed} < 对方下限 ${min}（后手）`;
  return `速度 ${mySpeed} 落在对方区间 ${range}（先手取决于其性格/个体）`;
}

/** 预览一次并取某技能伤害；失败/缺行 = 0（不猜）。 */
function previewDamageOf(
  preview: PreviewFn | null,
  attackerSnap: Record<string, unknown>,
  defenderSnap: Record<string, unknown>,
  skillName: string,
): number | null {
  if (!preview) return null;
  try {
    const rows = preview(attackerSnap, defenderSnap);
    if (!rows || rows.length === 0) return null;
    const hit = rows.find((r) => r.name === skillName);
    return hit && Number.isFinite(hit.damage) ? Math.max(0, hit.damage) : null;
  } catch {
    return null;
  }
}

/**
 * 攻击方每个攻击技在多个防守假设下的伤害区间 → 取「保守下限最高」的技能。
 * 保守 = 对手按最能抗的假设（bulkSnap）也能打出多少；上限 = 常规/进攻假设。
 */
function bestDamageRange(
  preview: PreviewFn | null,
  attacker: StarterCombatant,
  attackerSnaps: Record<string, unknown>[],
  defenderSnaps: Record<string, unknown>[],
): DamageRange | null {
  if (!preview) return null;
  const attacks = (attacker.skills ?? []).filter((s) => isAttack(s) && s.power > 0);
  if (attacks.length === 0) return null;

  let best: DamageRange | null = null;
  for (const skill of attacks) {
    let min = Number.POSITIVE_INFINITY;
    let max = 0;
    let saw = false;
    for (const aSnap of attackerSnaps) {
      for (const dSnap of defenderSnaps) {
        const dmg = previewDamageOf(preview, aSnap, dSnap, skill.name);
        if (dmg == null) continue;
        saw = true;
        if (dmg < min) min = dmg;
        if (dmg > max) max = dmg;
      }
    }
    if (!saw || !Number.isFinite(min)) continue;
    const cand: DamageRange = { skillName: skill.name, min, max };
    // 先比保守下限，再比上限（同一只精灵只展示一个「最佳技能」）
    if (
      best == null ||
      cand.min > best.min ||
      (cand.min === best.min && cand.max > best.max) ||
      (cand.min === best.min && cand.max === best.max && cand.skillName < best.skillName)
    ) {
      best = cand;
    }
  }
  return best;
}

/** 区间百分比（对目标 HP；上限 100% 起跳但保留超杀显示）。 */
function pctRange(dmg: DamageRange, hp: number): { min: number; max: number } {
  const safeHp = Math.max(1, hp);
  return { min: (dmg.min / safeHp) * 100, max: (dmg.max / safeHp) * 100 };
}

/** 击杀回合区间：下限 = 用最大伤害（最快），上限 = 用最小伤害（最慢）。 */
function turnRange(dmg: DamageRange, hp: number): { min: number; max: number } {
  const safeHp = Math.max(1, hp);
  const fast = dmg.max > 0 ? Math.ceil(safeHp / dmg.max) : Number.POSITIVE_INFINITY;
  const slow = dmg.min > 0 ? Math.ceil(safeHp / dmg.min) : Number.POSITIVE_INFINITY;
  return { min: fast, max: slow };
}

/** 数字区间文案（整数；无穷 = 「无法击杀」）。 */
export function turnsText(range: { min: number; max: number } | null): string {
  if (!range) return '—';
  if (!Number.isFinite(range.max)) return '无法击杀';
  const min = Math.max(1, Math.round(range.min));
  const max = Math.max(min, Math.round(range.max));
  return min === max ? `${min} 招` : `${min}~${max} 招`;
}

export function pctText(range: { min: number; max: number } | null): string {
  if (!range) return '—';
  const min = Math.max(0, Math.round(range.min));
  const max = Math.max(min, Math.round(range.max));
  return min === max ? `${min}%` : `${min}~${max}%`;
}

interface EvaluateOptions {
  preview: PreviewFn | null;
  chart: TypeChart;
  /** 敌方历史/先验的首回合动作类别（用于应对技评分；null = 无样本）。 */
  enemyLikelyAttack?: boolean;
}

/**
 * 评估「我方某只 vs 敌方某个可能首发」。
 *
 * 评分构成（全部可解释）：
 * - 速度关系（稳先手 +1.6 / 区间 +0.2 / 后手 -1.2）；
 * - 击杀回合差（我方更快击杀为正；跨区间比较取保守侧）；
 * - 伤害占比差；
 * - 我方防御技 vs 敌方可能攻击（+0.8）；敌方防御技 vs 我方攻击（-0.5）；
 * - 无引擎预览时退化为属性克制差值（不伪造伤害）。
 */
export function evaluateLead(
  pet: StarterCombatant,
  target: StarterCombatant,
  opts: EvaluateOptions,
): LeadEvaluation {
  const { preview } = opts;
  const targetDefenseSnaps = [target.snap, ...(target.bulkSnap ? [target.bulkSnap] : [])];
  const targetOffenseSnaps = [target.snap, ...(target.offenseSnap ? [target.offenseSnap] : [])];

  const myDamage = bestDamageRange(preview, pet, [pet.snap], targetDefenseSnaps);
  const enemyDamage = bestDamageRange(preview, target, targetOffenseSnaps, [pet.snap]);

  const myPct = myDamage ? pctRange(myDamage, target.hp) : null;
  const enemyPct = enemyDamage ? pctRange(enemyDamage, pet.hp) : null;
  const myTurns = myDamage ? turnRange(myDamage, target.hp) : null;
  const enemyTurns = enemyDamage ? turnRange(enemyDamage, pet.hp) : null;

  const speed = speedRelation(pet.speed, target);
  const counterSkill = (pet.skills ?? []).find(isDefense) ?? null;
  const enemyDefenseSkill =
    (target.skills ?? [])
      .filter(isDefense)
      .sort((a, b) => (b.priorShare ?? 0) - (a.priorShare ?? 0))[0] ?? null;

  let score = 0;
  score += speed === 'first' ? 1.6 : speed === 'slow' ? -1.2 : 0.2;

  if (myTurns && enemyTurns && Number.isFinite(myTurns.max) && Number.isFinite(enemyTurns.max)) {
    if (myTurns.max <= enemyTurns.min) score += 3;
    else if (myTurns.min >= enemyTurns.max) score -= 3;
    else score += Math.max(-2, Math.min(2, (enemyTurns.max - myTurns.max) * 0.8));
  }
  if (myPct && enemyPct) {
    score += Math.max(
      -2,
      Math.min(2, (myPct.min + myPct.max - enemyPct.min - enemyPct.max) / 50),
    );
  }

  if (counterSkill && opts.enemyLikelyAttack) score += 0.8;
  if (enemyDefenseSkill && myDamage) score -= 0.5;

  // 无引擎预览：只用属性克制差值兜底（不编造伤害/击杀数）
  if (!myDamage || !enemyDamage) {
    score += typeScore(pet, target, opts.chart) * 1.2;
  }

  const reasons: string[] = [];
  reasons.push(speedRelationText(speed, pet.speed, target));
  if (myDamage && myPct && myTurns) {
    reasons.push(
      `你的【${myDamage.skillName}】约打 ${pctText(myPct)}（${turnsText(myTurns)}）`,
    );
  }
  if (enemyDamage && enemyPct && enemyTurns) {
    reasons.push(
      `对方常见【${enemyDamage.skillName}】约打你 ${pctText(enemyPct)}（${turnsText(enemyTurns)}）`,
    );
  }
  if (counterSkill && opts.enemyLikelyAttack) {
    reasons.push(`你可带防御技【${counterSkill.name}】应对其攻击`);
  }
  if (enemyDefenseSkill && myDamage) {
    reasons.push(`对方可能带防御技【${enemyDefenseSkill.name}】应对你的攻击`);
  }
  if (!myDamage) reasons.push('引擎预览未就绪，仅按属性/速度先验排序');

  return {
    pet,
    target,
    myDamage,
    enemyDamage,
    myPct,
    enemyPct,
    myTurns,
    enemyTurns,
    speed,
    counterSkill,
    enemyDefenseSkill,
    score,
    reasons,
  };
}

/** 属性克制差值（我方技能 best 倍率 - 对方技能 best 倍率）。 */
function typeScore(pet: StarterCombatant, target: StarterCombatant, chart: TypeChart): number {
  const bestAtk = (attacker: StarterCombatant, defender: StarterCombatant): number => {
    let best = 0;
    for (const s of (attacker.skills ?? [])) {
      if (!isAttack(s) || s.power <= 0) continue;
      const mult = multiplierAgainst(chart, s.type, defender.types);
      if (mult > best) best = mult;
    }
    return best;
  };
  return bestAtk(pet, target) - bestAtk(target, pet);
}
