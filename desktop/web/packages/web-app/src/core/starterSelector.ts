/**
 * 首发选择器（纯 TS 移植 Rust battle-ai StarterSelector + StarterScorer）
 *
 * 对齐 Flutter battle_assistant_provider._analyzeStarters 的 Phase C 升级：
 * - 多维伤害矩阵评分（进攻 × 防守 × 覆盖率 × 速度）→ softmax 概率分布
 * - 我方视角：computeProbabilityDistribution(my, enemy) 得到每只我方精灵首发概率
 * - 敌方视角：computeProbabilityDistribution(enemy, my) 预测敌方首发概率
 *
 * 评分口径（逐条对齐 Rust starter_heuristic.rs score_pet）：
 * - 进攻：我方对该敌方的最大伤害百分比（max_damage_to / 敌方近似 HP）
 * - 防守：1 - 敌方对我方最大伤害百分比
 * - 覆盖率：能造成 >1x 属性克制伤害的敌方数量占比
 * - 速度：我方速度 / 敌方平均速度（钳制 0.1~2.0 后 /2）
 * - 默认权重：进攻 0.35 / 防守 0.35 / 覆盖率 0.15 / 速度 0.15（Rust Default）
 * - 全部技能为非伤害技能时回退 type_based_score（纯属性克制评分）
 *
 * 伤害估算（对齐 Rust estimate_damage）：power × (atk/def) × 属性倍率 × STAB(1.5) × 0.5
 *
 * ✅ 符合 L1-001（纯逻辑层，无 UI/平台依赖）、L2-004（核心可独立单测）
 */
import type { TypeChart } from '../data/typeChartCatalog';

/** 技能类别（对齐 Rust StarterSkillCategory） */
export type StarterSkillCategory = 'physical' | 'magical' | 'defense' | 'status';

/** 首发技能规格（对齐 Rust StarterSkillSpec） */
export interface StarterSkillSpec {
  skillType: string;
  power: number;
  category: StarterSkillCategory;
}

/** 首发精灵规格（对齐 Rust StarterPetSpec；六维使用形态种族值，与 Flutter _buildPetSpecs 一致） */
export interface StarterPetSpec {
  /** 精灵 id（Web 用 formId 字符串，对齐 proto.PetSpec.id = formUid） */
  id: string;
  /** 展示名（概率合并以精灵名为唯一键，对齐 Flutter） */
  name: string;
  speed: number;
  attack: number;
  magicAttack: number;
  defense: number;
  magicDefense: number;
  maxHp: number;
  type1: string;
  type2?: string | null;
  skills: StarterSkillSpec[];
}

/** 评分权重（对齐 Rust StarterScoreWeights） */
export interface StarterScoreWeights {
  offensive: number;
  defensive: number;
  coverage: number;
  speed: number;
}

/** 默认权重（对齐 Rust Default：0.35 / 0.35 / 0.15 / 0.15） */
export const DEFAULT_STARTER_WEIGHTS: StarterScoreWeights = {
  offensive: 0.35,
  defensive: 0.35,
  coverage: 0.15,
  speed: 0.15,
};

/**
 * 属性克制解析器工厂（对齐 Flutter defaultTypeResolver）：
 * 对防守方多属性倍率连乘（双属性同受克制则相乘）；攻击属性非法 / 防守方无属性 → 1.0。
 */
export function makeTypeResolver(chart: TypeChart): (attackType: string, defenderTypes: string[]) => number {
  return (attackType, defenderTypes) => {
    const row = chart[attackType];
    if (!row || defenderTypes.length === 0) return 1.0;
    let mult = 1.0;
    for (const t of defenderTypes) {
      mult *= row[t] ?? 1.0;
    }
    return mult;
  };
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/** 是否为非伤害技能（防守/状态，评分时跳过） */
function isNonDamage(category: StarterSkillCategory): boolean {
  return category === 'defense' || category === 'status';
}

/**
 * 估算技能伤害（对齐 Rust estimate_damage）。
 * 公式：power × (atk / def) × 属性倍率 × STAB(1.5) × 0.5
 */
function estimateDamage(
  attacker: StarterPetSpec,
  defender: StarterPetSpec,
  skill: StarterSkillSpec,
  typeResolver: (attackType: string, defenderTypes: string[]) => number,
): number {
  const isPhysical = skill.category === 'physical';
  const atkStat = isPhysical ? attacker.attack : attacker.magicAttack;
  const defStat = isPhysical ? defender.defense : defender.magicDefense;

  const defenderTypes = [defender.type1];
  if (defender.type2) defenderTypes.push(defender.type2);
  const typeMult = typeResolver(skill.skillType, defenderTypes);

  // STAB：本系技能加成 1.5x
  const stab =
    skill.skillType === attacker.type1 || skill.skillType === attacker.type2 ? 1.5 : 1.0;

  return skill.power * (atkStat / Math.max(1, defStat)) * typeMult * stab * 0.5;
}

/** 攻击方对防守方的最大伤害估计（对齐 Rust max_damage_to） */
function maxDamageTo(
  attacker: StarterPetSpec,
  defender: StarterPetSpec,
  typeResolver: (attackType: string, defenderTypes: string[]) => number,
): number {
  let maxDamage = 0;
  for (const skill of attacker.skills) {
    if (isNonDamage(skill.category)) continue;
    const dmg = estimateDamage(attacker, defender, skill, typeResolver);
    if (dmg > maxDamage) maxDamage = dmg;
  }
  return maxDamage;
}

/** 攻击方对防守方的最佳属性克制倍率（对齐 Rust best_type_multiplier） */
function bestTypeMultiplier(
  attacker: StarterPetSpec,
  defender: StarterPetSpec,
  typeResolver: (attackType: string, defenderTypes: string[]) => number,
): number {
  let bestMult = 0;
  const defenderTypes = [defender.type1];
  if (defender.type2) defenderTypes.push(defender.type2);
  for (const skill of attacker.skills) {
    if (isNonDamage(skill.category)) continue;
    const mult = typeResolver(skill.skillType, defenderTypes);
    if (mult > bestMult) bestMult = mult;
  }
  return bestMult;
}

/** 纯属性克制评分（对齐 Rust type_based_score：全非伤害技能时的回退方案，攻守各 40% + 速度 20%） */
function typeBasedScore(
  myPet: StarterPetSpec,
  enemyTeam: StarterPetSpec[],
  avgEnemySpeed: number,
  typeResolver: (attackType: string, defenderTypes: string[]) => number,
): number {
  let offensiveSum = 0;
  let defensiveSum = 0;
  const myTypes = [myPet.type1, myPet.type2 ?? ''].filter((t) => t !== '');

  for (const enemyPet of enemyTeam) {
    const enemyTypes = [enemyPet.type1, enemyPet.type2 ?? ''].filter((t) => t !== '');

    // 我方精灵属性对敌方精灵的克制
    let bestOffense = 1;
    for (const myType of myTypes) {
      const mult = typeResolver(myType, enemyTypes);
      if (mult > bestOffense) bestOffense = mult;
    }
    offensiveSum += clamp01(bestOffense / 4);

    // 敌方精灵属性对我方的克制（取反：越低越好）
    let bestDefense = 1;
    for (const enemyType of enemyTypes) {
      const mult = typeResolver(enemyType, myTypes);
      if (mult > bestDefense) bestDefense = mult;
    }
    defensiveSum += 1 - clamp01(bestDefense / 4);
  }

  const offensiveScore = offensiveSum / enemyTeam.length;
  const defensiveScore = defensiveSum / enemyTeam.length;
  const speedScore = clamp01(clamp(myPet.speed / avgEnemySpeed, 0.1, 2.0) / 2);

  return 0.4 * offensiveScore + 0.4 * defensiveScore + 0.2 * speedScore;
}

/** 评估单只精灵作为首发的综合评分（对齐 Rust score_pet：进攻/防守/覆盖率/速度加权） */
function scorePet(
  myPet: StarterPetSpec,
  enemyTeam: StarterPetSpec[],
  avgEnemySpeed: number,
  weights: StarterScoreWeights,
  typeResolver: (attackType: string, defenderTypes: string[]) => number,
): number {
  if (enemyTeam.length === 0) return 0.5; // 无敌方信息时中性评分

  let offensiveSum = 0;
  let defensiveSum = 0;
  let coverageCount = 0;
  let hasDamageSkill = false;

  for (const enemyPet of enemyTeam) {
    // 进攻维度：我方对敌方的最大伤害百分比
    const myMaxDamage = maxDamageTo(myPet, enemyPet, typeResolver);
    if (myMaxDamage > 0) hasDamageSkill = true;
    const enemyApproxHp = enemyPet.maxHp * 2 + 100;
    const damagePct = clamp(myMaxDamage / enemyApproxHp, 0, 2);
    offensiveSum += damagePct;

    // 防守维度：敌方对我的最大伤害百分比
    const enemyMaxDamage = maxDamageTo(enemyPet, myPet, typeResolver);
    const myApproxHp = myPet.maxHp * 2 + 100;
    const receivedPct = clamp(enemyMaxDamage / myApproxHp, 0, 2);
    defensiveSum += receivedPct;

    // 覆盖率维度：能否对该精灵造成 >1x 属性克制伤害
    if (bestTypeMultiplier(myPet, enemyPet, typeResolver) > 1) {
      coverageCount += 1;
    }
  }

  // 全部技能为非伤害技能 → 回退纯属性克制评分
  if (!hasDamageSkill) {
    return typeBasedScore(myPet, enemyTeam, avgEnemySpeed, typeResolver);
  }

  // 归一化各维度评分到 [0, 1]
  const n = enemyTeam.length;
  const offensiveScore = clamp01(offensiveSum / n);
  const defensiveScore = 1 - clamp01(defensiveSum / n);
  const coverageScore = coverageCount / n;
  const speedScore = clamp01(clamp(myPet.speed / avgEnemySpeed, 0.1, 2.0) / 2);

  return (
    weights.offensive * offensiveScore +
    weights.defensive * defensiveScore +
    weights.coverage * coverageScore +
    weights.speed * speedScore
  );
}

/** softmax（对齐 Rust StarterSelector.softmax：数值稳定 + 温度钳制 + 全 0 均匀兜底） */
function softmax(scores: Record<string, number>, temperature: number): Map<string, number> {
  const keys = Object.keys(scores);
  if (keys.length === 0) return new Map();

  const temp = temperature <= 0 ? 1e-8 : temperature;
  const maxVal = Math.max(...Object.values(scores));
  const expMap = new Map<string, number>();
  let expSum = 0;
  for (const key of keys) {
    const expVal = Math.exp((scores[key] - maxVal) / temp);
    expSum += expVal;
    expMap.set(key, expVal);
  }

  if (expSum <= 0) {
    const uniformProb = 1 / keys.length;
    return new Map(keys.map((k) => [k, uniformProb]));
  }
  return new Map([...expMap.entries()].map(([k, v]) => [k, v / expSum]));
}

/**
 * 计算每只精灵的首发概率分布（对齐 StarterSelector.compute_probability_distribution）。
 * [myTeam] 待评分阵容；[enemyTeam] 对手阵容（我方视角传 (my, enemy)，预测敌方视角传 (enemy, my)）。
 */
export function computeStarterProbabilityDistribution(
  myTeam: StarterPetSpec[],
  enemyTeam: StarterPetSpec[],
  typeResolver: (attackType: string, defenderTypes: string[]) => number,
  weights: StarterScoreWeights = DEFAULT_STARTER_WEIGHTS,
  temperature = 0.3,
): Map<string, number> {
  if (myTeam.length === 0) return new Map();

  // 预计算敌方平均速度（所有我方精灵共用）
  const avgEnemySpeed =
    enemyTeam.length === 0 ? 1.0 : enemyTeam.reduce((sum, e) => sum + e.speed, 0) / enemyTeam.length;

  const scores: Record<string, number> = {};
  for (const pet of myTeam) {
    scores[pet.id] = scorePet(pet, enemyTeam, avgEnemySpeed, weights, typeResolver);
  }
  return softmax(scores, temperature);
}
