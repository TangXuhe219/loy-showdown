/**
 * 队伍分析纯函数（对齐 Flutter pet_position_analyzer 的弱点/抵抗/打击面/攻向 + 简化队友推荐）
 *
 * 供队伍编辑页「阵容分析」区使用。计算委托纯函数（L2-004 可独立测试），UI 仅渲染。
 * - teamWeaknessCounts：每个攻击属性克制（≥2x）的队伍精灵数
 * - teamResistanceCounts：每个攻击属性被抵抗（≤0.5x）的精灵数
 * - teamCoverage：全队攻击技能覆盖的防守属性（1x=覆盖 / 2x=克制）
 * - attackDirectionCounts：物攻/魔攻/双修精灵数
 * - recommendOne：简化队友推荐（补打击面：推荐能 2x 克制最多「未覆盖属性」的候选精灵）
 *
 * ✅ 符合 L1-001（纯逻辑层）、L2-004（可独立测试）
 */
import { chainKeyOf, type BaseStats, type PetFamily } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import { loadTypeChart, multiplierAgainst, type TypeChart } from '../data/typeChartCatalog';

/** 全属性枚举（引擎 18 系口径，对齐 damage_core ElementType / public/data/types.json——
 *  2026-09-15 修正：原 psychic/rock/steel/fairy 为过时命名，真实数据口径为
 *  light/cute/machine/phantom，与 ADR-040 team-advisor 引擎契约一致） */
export const ALL_TYPES = [
  'normal', 'grass', 'fire', 'water', 'light', 'ground', 'ice', 'dragon',
  'electric', 'poison', 'bug', 'fighting', 'flying', 'cute', 'ghost', 'dark',
  'machine', 'phantom',
];

/** 队伍成员分析输入（槽位精灵：家族 + 已选技能） */
export interface TeamMemberInput {
  familyId: number;
  skills: number[];
}

/** 从克制表查单对单倍率（缺省 1.0，对齐 Flutter multiplierOf 兜底） */
function mult(chart: TypeChart, atk: string, def: string): number {
  return chart[atk]?.[def] ?? 1;
}

/** 队伍弱点计数：每个攻击属性下「复合克制倍率 ≥2x」的队伍精灵数。
 *
 * 双属性口径 = 引擎复合公式（[multiplierAgainst] / damage_core `calculate_type_modifier`，
 * DBT-ENGINE-011 拍板）：克制加法叠加 1+weak、抵抗乘法叠加 ×0.5^resist、先加后乘——
 * **一克一抗 = 1.0 自然抵消，不计伪弱点**（旧「任一被克即计」口径会把实际不掉伤害的
 * 双属性精灵也计成被克，已废弃）；双克 3x 同样计弱（≥2 阈值覆盖 2x/3x 两档）。 */
export function teamWeaknessCounts(chart: TypeChart, members: Array<{ types: string[] }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const m of members) {
    for (const atk of ALL_TYPES) {
      if (multiplierAgainst(chart, atk, m.types) >= 2.0 - 0.001) counts[atk] = (counts[atk] ?? 0) + 1;
    }
  }
  return counts;
}

/** 队伍抵抗面计数：每个攻击属性下「复合克制倍率 ≤0.5x」的精灵数。
 *
 * 与 [teamWeaknessCounts] 同一复合口径（DBT-ENGINE-011）：一克一抗 = 1.0 不计抵抗，
 * 双抗 0.25x 计入（≤0.5 阈值覆盖 0.5x/0.25x 两档）。 */
export function teamResistanceCounts(chart: TypeChart, members: Array<{ types: string[] }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const m of members) {
    for (const atk of ALL_TYPES) {
      if (multiplierAgainst(chart, atk, m.types) <= 0.5 + 0.001) counts[atk] = (counts[atk] ?? 0) + 1;
    }
  }
  return counts;
}

/** 队伍打击面：覆盖（≥1x）与克制（2x）的防守属性集合 */
export interface TeamCoverage {
  covered: Set<string>;
  superEffective: Set<string>;
}

/** 全队攻击技能覆盖的防守属性（1x 覆盖 / 2x 克制） */
export function teamCoverage(
  chart: TypeChart,
  skillTypes: string[],
): TeamCoverage {
  const covered = new Set<string>();
  const se = new Set<string>();
  for (const atk of skillTypes) {
    for (const def of ALL_TYPES) {
      const eff = mult(chart, atk, def);
      if (eff >= 2.0 - 0.001) {
        covered.add(def);
        se.add(def);
      } else if (eff >= 1.0 - 0.001) {
        covered.add(def);
      }
    }
  }
  return { covered, superEffective: se };
}

/** 攻向分布：物攻/魔攻/双修精灵数（攻击技能 category 判定） */
export function attackDirectionCounts(
  members: Array<{ skillCategories: string[] }>,
): { physical: number; magical: number; mixed: number } {
  const counts = { physical: 0, magical: 0, mixed: 0 };
  for (const m of members) {
    const hasPhy = m.skillCategories.some((c) => c === 'physical');
    const hasMag = m.skillCategories.some((c) => c === 'magical');
    if (hasPhy && hasMag) counts.mixed += 1;
    else if (hasPhy) counts.physical += 1;
    else if (hasMag) counts.magical += 1;
  }
  return counts;
}

// ──────────────────────────────────────────────
// 系别反查（配队阵容分析点击轻提示 · ADR-312 · 单属性口径）
// ──────────────────────────────────────────────

/**
 * 「克制该系别的属性」：某防守属性的 2x 弱点攻击属性列表（按 [ALL_TYPES] 顺序）。
 *
 * 用于「打击面」chip 点击提示——chip 是**防守属性**，提示回答「谁打它是 2x」。
 * 单属性口径（克制表数值域仅 2/0.5/缺省，故 >1 ⇔ 2x）；双属性的 3x/0.25x 复合见
 * [multiplierAgainst]，那是「某只精灵」的倍率，不属于系别提示（ADR-312 D3）。
 * 与 Android `TypeChartAnalyzer.defenseCounteredBy` 同名同义（L1-012）。
 */
export function defenseCounteredBy(chart: TypeChart, defType: string): string[] {
  return ALL_TYPES.filter((atk) => mult(chart, atk, defType) > 1);
}

/**
 * 「抵抗该系别的属性」：某攻击属性被抵抗（0.5x）的防守属性列表（按 [ALL_TYPES] 顺序）。
 *
 * 用于「抵抗面」chip 点击提示——chip 是**攻击属性**，提示回答「谁防它是 0.5x」。
 * 单属性口径；0x（免疫，当前克制表无此值域）不计入「抵抗」，与 Android
 * `TypeChartAnalyzer.attackResistedBy`（Relation.RESIST）同名同义（L1-012）。
 */
export function attackResistedBy(chart: TypeChart, atkType: string): string[] {
  return ALL_TYPES.filter((def) => {
    const v = mult(chart, atkType, def);
    return v > 0 && v < 1;
  });
}

// ──────────────────────────────────────────────
// 简化队友推荐（补打击面）
// ──────────────────────────────────────────────

export interface RecommendationResult {
  family: PetFamily;
  /** 该候选能 2x 克制的「全队当前未覆盖」属性数（评分） */
  score: number;
  /** 该候选攻击技能能 2x 克制的属性（用于卡片展示） */
  superEffective: string[];
}

/**
 * 简化队友推荐：在候选池（图鉴未上阵链 + 未排除）中，
 * 推荐攻击技能能 2x 克制最多「全队未覆盖属性」的精灵（补打击面）。
 *
 * 对齐 Flutter 语义：补打击面而非人口统计强度（Web 无人口统计数据源，做简化等价）。
 *
 * **同链排除（2026-09-21 修复）**：排除项按 [chainKeyOf]（进化链键）比较——Web 目录的
 * `PetFamily` 是图鉴条目（单物种），若按 `family.id` 排除，会出现「队里已有花衣蝶、
 * 仍推荐同链的小草虫 / 草衣虫」。Flutter `recommendOne`（`existingFamilyIds`）与
 * Android `TeammateRecommender`（`currentFamilyIds`）均为链级，本次对齐二者。
 */
export function recommendOne(params: {
  chart: TypeChart;
  /** 全队当前未覆盖属性（由 teamCoverage 计算） */
  uncovered: Set<string>;
  /** 候选池（图鉴全部条目） */
  candidatePool: PetFamily[];
  /** 已上阵**进化链**键集（`chainKeyOf(family)`；同链排除，对齐 Flutter/Android） */
  excludeChainKeys: Set<string>;
  skillMap: Map<number, SkillEntry>;
  /** 「换一个」已排除**条目** id（条目级：仅排除被否掉的那一条候选） */
  excludedEntryIds?: Set<number>;
}): RecommendationResult | null {
  const { chart, uncovered, candidatePool, excludeChainKeys, skillMap, excludedEntryIds } = params;
  let best: RecommendationResult | null = null;

  for (const family of candidatePool) {
    if (excludeChainKeys.has(chainKeyOf(family))) continue;
    if (excludedEntryIds?.has(family.id)) continue;
    // 家族攻击技能属性（全形态合并去重）
    const atkTypes = new Set<string>();
    for (const form of family.forms) {
      for (const link of form.skills) {
        const skill = skillMap.get(link.skillId);
        if (!skill) continue;
        if (skill.category === 'physical' || skill.category === 'magical') {
          atkTypes.add(skill.type);
        }
      }
    }
    // 该候选能 2x 克制的未覆盖属性数
    let score = 0;
    const se: string[] = [];
    for (const def of uncovered) {
      for (const atk of atkTypes) {
        if (mult(chart, atk, def) >= 2.0 - 0.001) {
          score += 1;
          if (!se.includes(def)) se.push(def);
          break;
        }
      }
    }
    if (score === 0) continue;
    if (!best || score > best.score) {
      best = { family, score, superEffective: se };
    }
  }
  return best;
}

// ──────────────────────────────────────────────
// 打击缺口排序（配队军师保底候选池 · 根修 2026-10-06）
// ──────────────────────────────────────────────

/**
 * 打击缺口攻击属性排序：对每个候选攻击属性 A，计「A 能 2x 克制的、全队当前未覆盖
 * （<1x）防守属性数」，降序取前 topN（0 分不入列；并列按 ALL_TYPES 顺序稳定截断）。
 *
 * 语义：「下一个最值得补的攻击属性」——补打击面视角下候选池的价值排序，与
 * [recommendOne] 的评分口径同源（同样按 2x 克制打分），只是把「评候选精灵」换成
 * 「评攻击属性」。产出为**引擎属性键**（如 `fire`），直接作为配队军师 context 的
 * `gap_types` 上行（服务端 normalize_type 同空间识别，locale 无关）；空数组 = 全覆盖，
 * 调用方不上送该字段。
 *
 * ✅ 符合 L2-004（纯逻辑可独立测试）、L1-003（计算下沉，UI 仅消费）
 */
export function rankCoverageGapTypes(chart: TypeChart, skillTypes: string[], topN: number): string[] {
  const coverage = teamCoverage(chart, skillTypes);
  const uncovered = ALL_TYPES.filter((ty) => !coverage.covered.has(ty));
  if (uncovered.length === 0) return [];
  return ALL_TYPES.map((atk) => ({
    atk,
    score: uncovered.reduce((acc, def) => acc + (mult(chart, atk, def) >= 2.0 - 0.001 ? 1 : 0), 0),
  }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(0, topN))
    .map((x) => x.atk);
}

/** 加载克制表（供组件层调用） */
export async function loadChartForAnalysis(): Promise<TypeChart> {
  return loadTypeChart();
}

// ──────────────────────────────────────────────
// 有效种族值（对齐 Flutter EffectiveStatsCalculator 核心权重语义）
// ──────────────────────────────────────────────

/** 按攻向的六维权重（物攻手/魔攻手/双刀/盾，简化对齐 effective_stats.dart 模板） */
function weightsFor(direction: 'physical' | 'magical' | 'mixed' | 'none'): Record<string, number> {
  switch (direction) {
    case 'physical':
      return { hp: 1, attack: 1, magicAttack: 0.3, defense: 0.6, magicDefense: 0.6, speed: 1 };
    case 'magical':
      return { hp: 1, attack: 0.3, magicAttack: 1, defense: 0.6, magicDefense: 0.6, speed: 1 };
    case 'mixed':
      return { hp: 1, attack: 1, magicAttack: 0.7, defense: 0.5, magicDefense: 0.5, speed: 1 };
    default: // none（盾/辅助）：耐久满权，双攻低权，速度低权
      return { hp: 1, attack: 0.3, magicAttack: 0.3, defense: 1, magicDefense: 1, speed: 0.4 };
  }
}

/** 有效种族值（剔除与攻向无关的"水分"维度的加权和，对齐 Flutter EffectiveStatsCalculator） */
export function effectiveStatsOf(stats: BaseStats, direction: 'physical' | 'magical' | 'mixed' | 'none'): number {
  const w = weightsFor(direction);
  const raw: Record<string, number> = {
    hp: stats.hp,
    attack: stats.attack,
    magicAttack: stats.magicAttack,
    defense: stats.defense,
    magicDefense: stats.magicDefense,
    speed: stats.speed,
  };
  let total = 0;
  for (const k of Object.keys(w)) {
    total += Math.floor(raw[k] * w[k]);
  }
  return total;
}

// ──────────────────────────────────────────────
// 有效种族值 · 5 视角（对齐 Flutter EffectiveStatsProfile 全量模板）
// 用于精灵详情页「有效种族值」视角循环（综合平衡/物攻/魔攻/物防/魔防）
// ──────────────────────────────────────────────

/** 有效种族值视角（对齐 Flutter EffectiveStatsProfile） */
export type EffectiveStatsProfileKey = 'default' | 'physicalAttack' | 'magicAttack' | 'physicalDefense' | 'magicDefense';

/** 视角展示名（i18n 键，消费点 t(label)；对齐 Flutter EffectiveStatsProfile.label） */
export const EFFECTIVE_STATS_PROFILES: Array<{ key: EffectiveStatsProfileKey; label: string }> = [
  { key: 'default', label: 'effective_stats_profile_default' },
  { key: 'physicalAttack', label: 'effective_stats_profile_physical_attack' },
  { key: 'magicAttack', label: 'effective_stats_profile_magic_attack' },
  { key: 'physicalDefense', label: 'effective_stats_profile_physical_defense' },
  { key: 'magicDefense', label: 'effective_stats_profile_magic_defense' },
];

/** 视角六维权重（对齐 Flutter EffectiveStatsCalculator._computeWeights） */
function weightsForProfile(stats: BaseStats, profile: EffectiveStatsProfileKey): Record<string, number> {
  // 综合平衡：双攻/双防由种族值派生环境权重（高项 1.28 / 低项 0.32，平局按物攻/物防优先）
  const attackIsHigher = stats.attack >= stats.magicAttack;
  const defenseIsHigher = stats.defense >= stats.magicDefense;
  // 盾视角：双攻按 max × 0.3 计入"能偶尔反伤"，min 项为 0
  const maxIsAttack = stats.attack >= stats.magicAttack;
  switch (profile) {
    case 'default':
      return {
        hp: 1,
        attack: attackIsHigher ? 1.28 : 0.32,
        magicAttack: attackIsHigher ? 0.32 : 1.28,
        defense: defenseIsHigher ? 1.28 : 0.32,
        magicDefense: defenseIsHigher ? 0.32 : 1.28,
        speed: 1,
      };
    case 'physicalAttack':
      // 特攻 > 80 → 废点扣除（×0）；≤ 80 → 副攻折算（×0.5）；主攻 1.5、双防 0.3
      return { hp: 1, attack: 1.5, magicAttack: stats.magicAttack > 80 ? 0 : 0.5, defense: 0.3, magicDefense: 0.3, speed: 1 };
    case 'magicAttack':
      return { hp: 1, attack: stats.attack > 80 ? 0 : 0.5, magicAttack: 1.5, defense: 0.3, magicDefense: 0.3, speed: 1 };
    case 'physicalDefense':
      // 主防 1.0 / 副防 0.5 / 速度 0.7（盾系节奏维度保留权重）
      return { hp: 1, attack: maxIsAttack ? 0.3 : 0, magicAttack: maxIsAttack ? 0 : 0.3, defense: 1, magicDefense: 0.5, speed: 0.7 };
    case 'magicDefense':
      return { hp: 1, attack: maxIsAttack ? 0.3 : 0, magicAttack: maxIsAttack ? 0 : 0.3, defense: 0.5, magicDefense: 1, speed: 0.7 };
  }
}

/**
 * 计算指定视角的有效种族值（对齐 Flutter EffectiveStatsCalculator.compute：
 * 每维 floor(种族值 × 权重) 后求和，向下取整）。
 */
export function effectiveStatsProfile(stats: BaseStats, profile: EffectiveStatsProfileKey): number {
  const raw: Record<string, number> = {
    hp: stats.hp,
    attack: stats.attack,
    magicAttack: stats.magicAttack,
    defense: stats.defense,
    magicDefense: stats.magicDefense,
    speed: stats.speed,
  };
  const w = weightsForProfile(stats, profile);
  let total = 0;
  for (const k of Object.keys(w)) {
    total += Math.floor(raw[k] * w[k]);
  }
  return total;
}
