/**
 * 对位分析器（TS 移植 lib/application/matchup_analyzer.dart 理想模式）
 *
 * 核心逻辑（对齐 Flutter，2026-08-22 移植）：
 * - 攻防博弈（纳什均衡）：
 *   * 攻击方：物攻技能性格加物攻(+20%) / 魔攻加魔攻，满个体 60
 *   * 防守方：个体 HP60/物防60/魔防60/速度60/物攻0/魔攻0，
 *     试 3 种抵抗性格（HP+/物防+/魔防+）取伤害最低
 *   * 选防守方最优抵抗后伤害最高的技能
 * - 速度判定（独立维度）：双方性格加速度(+20%) + 满速度个体 60
 * - 关系判定：Counter（后手换入吃一击仍能保证击倒）/ Check（同时入场保证击倒）
 *   基于回合推导（_determineRelationship + _canKillBeforeDeath）
 * - 能量上限过滤：能耗 > 10 的技能实战放不出，排除
 * - 特性威力修正：通过 traitPowerResolver 接入 3 个威力通道
 *   （traitPowerPercentDelta / powerPercentDelta / fixedPowerDelta），
 *   对齐 Flutter StaticEstimator 的特性覆盖范围。
 *
 * ✅ 符合 L1-001（纯逻辑层，无 UI 依赖）
 */
import { calculatePetStats, neutralNature, type NatureModifier, type Stats } from '../wasm/damageCore';
import { battlePreviewDamageBetween } from '../wasm/battleCore';
import { chainKeyOf, isLeaderForm } from '../data/petCatalog';
import type { PetFamily } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';

/** PVP 平衡等级 */
/** 本系加成（洛克王国 1.25） */
/** 默认能量上限（能耗超过此值实战放不出） */
const ENERGY_CAP = 10;

/** 防守方专用个体（HP/物防/魔防/速度满，物攻/魔攻 0） */
const DEFENDER_IVS: Stats = { hp: 60, attack: 0, magicAttack: 0, defense: 60, magicDefense: 60, speed: 60 };
/** 满个体（攻击方） */
const BALANCED_IVS: Stats = { hp: 60, attack: 60, magicAttack: 60, defense: 60, magicDefense: 60, speed: 60 };
/** 防守方抵抗性格候选 */
const DEFENDER_NATURES: NatureModifier[] = [
  { increased: 'hp', decreased: null },
  { increased: 'defense', decreased: null },
  { increased: 'magicDefense', decreased: null },
];
/** 速度判定性格（加速度） */
const SPEED_NATURE: NatureModifier = { increased: 'speed', decreased: null };

/** 对位关系 */
export type Relationship = 'counter' | 'check' | 'neutral' | 'checkedBy' | 'counteredBy';

/** 单对对位结果（defender = 当前精灵 subject，attacker = 对方） */
export interface MatchupResult {
  relationship: Relationship;
  /** 对方家族 id */
  familyId: number;
  /** 对方形态 id（实战模式 top-N 截断模拟需要定位敌方形态对象） */
  attackerFormId?: number;
  /** 对方形态名 */
  name: string;
  /** 对方家族名（立绘解析前缀；对齐 Flutter MatchupListTile 的 PetSpriteImage(pet, form)） */
  familyName: string;
  /** 对方形态对象（立绘解析用，与 [attackerFormId] 同源；2026-09-10 取代原 Bwiki iconUrl） */
  attackerForm: PetFamily['forms'][number];
  /** subject → 对方 最佳技能名/伤害/百分比/击杀回合 */
  defenderBestSkillName: string;
  defenderToAttackerDamage: number;
  defenderToAttackerDamagePercent: number;
  defenderKoHits: number | null;
  /** 对方 → subject 最佳技能名/伤害/百分比/击杀回合 */
  attackerBestSkillName: string;
  attackerToDefenderDamage: number;
  attackerToDefenderDamagePercent: number;
  attackerKoHits: number | null;
  defenderSpeed: number;
  attackerSpeed: number;
  defenderIsFaster: boolean;
  defenderHpAfterSwitchIn: number;
  defenderHpPercentAfterSwitchIn: number;
}

/** 对位汇总（克星 / 猎物 / 均势） */
export interface MatchupSummary {
  predators: MatchupResult[];
  preys: MatchupResult[];
  neutrals: MatchupResult[];
}

/** 关系强度（counter 5 > check 4 > neutral 3 > checkedBy 2 > counteredBy 1） */
function strength(r: Relationship): number {
  switch (r) {
    case 'counter': return 5;
    case 'check': return 4;
    case 'neutral': return 3;
    case 'checkedBy': return 2;
    case 'counteredBy': return 1;
  }
}

/** 获取形态攻击技能（基础+技能石，攻击类，威力>0，能耗≤上限） */
function attackSkillsOf(form: PetFamily['forms'][number], skillMap: Map<number, SkillEntry>): SkillEntry[] {
  const result: SkillEntry[] = [];
  for (const link of form.skills) {
    // 仅基础/技能石/传说（对齐 Flutter baseSkills + stoneSkills）
    if (link.learnMethod === 'bloodline') continue;
    const skill = skillMap.get(link.skillId);
    if (!skill) continue;
    if (skill.category !== 'physical' && skill.category !== 'magical') continue;
    if (skill.power == null || skill.power <= 0) continue;
    if (skill.costBase > ENERGY_CAP) continue; // 能耗超上限放不出
    result.push(skill);
  }
  return result;
}

/** 形态速度（性格加速度 + 满个体） */
function speedOf(form: PetFamily['forms'][number]): number {
  return calculatePetStats(form.baseStats, BALANCED_IVS, SPEED_NATURE).speed;
}

/**
 * 表单 → 引擎 1v1 快照 Pet（stats = 实际六维（性格/个体已折算）；skills = 攻击技能集，
 * 供多技能特性通道（冻土/齐鸣等）完整可见）。
 */
function toSnapPet(
  form: PetFamily['forms'][number],
  nature: NatureModifier,
  ivs: Stats,
  attackSkills: SkillEntry[],
) {
  const st = calculatePetStats(form.baseStats, ivs, nature);
  return {
    name: form.petName,
    types: [form.primaryType, form.secondaryType].filter(Boolean) as string[],
    trait_name: form.trait?.name ?? null,
    hp: st.hp,
    attack: st.attack,
    magic_attack: st.magicAttack,
    defense: st.defense,
    magic_defense: st.magicDefense,
    speed: st.speed,
    skills: attackSkills.map((s) => ({
      name: s.name,
      power: s.power ?? 0,
      type: s.type,
      category: s.category === 'magical' ? 'magical' : 'physical',
      priority: s.priority ?? 0,
      energy_cost: s.costBase ?? 0,
    })),
  };
}

/**
 * 找攻击方对防守方伤害最高的技能（攻防博弈：攻击最大化 + 防守最优抵抗）。
 *
 * 伤害来源 = 引擎免会话预览（previewDamages）：攻击方性格按技能类别
 * （物攻+/魔攻+）二选一；防守方试 3 种抵抗性格取伤害最低（最优抵抗）。
 *
 * 性能（2026-10-11 优化批）：preview 一次返回攻击方**全部技能**的伤害行——
 * 原实现「每技能 × 每防守性格」重复调用同一 (attackerSnap, defenderSnap) 组合
 * 却只取一行，调用量 = 技能数 × 3；现改为「每防守性格 × 每攻击类别」只调一次、
 * 行按技能名查表累乘最小值。**数值语义不变**：每技能仍取 3 种抵抗性格下的
 * 最小伤害，再选该最小值最大的技能（等价性由 tests/matchup-adr096 对拍锁定）。
 */
function findBestAttack(
  attackerForm: PetFamily['forms'][number],
  defenderForm: PetFamily['forms'][number],
  skillMap: Map<number, SkillEntry>,
): { skillName: string; damage: number; defenderHp: number; koHits: number | null } {
  const attackSkills = attackSkillsOf(attackerForm, skillMap);
  if (attackSkills.length === 0) {
    const neutralDefender = calculatePetStats(defenderForm.baseStats, DEFENDER_IVS, neutralNature());
    return { skillName: '无攻击技能', damage: 0, defenderHp: neutralDefender.hp, koHits: null };
  }
  const defenderAttackSkills = attackSkillsOf(defenderForm, skillMap);
  const bestDefenderHp = calculatePetStats(defenderForm.baseStats, DEFENDER_IVS, neutralNature()).hp;

  const attackerSnapByCategory = {
    physical: toSnapPet(attackerForm, { increased: 'attack', decreased: null }, BALANCED_IVS, attackSkills),
    magical: toSnapPet(attackerForm, { increased: 'magicAttack', decreased: null }, BALANCED_IVS, attackSkills),
  };
  const defenderSnaps = DEFENDER_NATURES.map((n) =>
    toSnapPet(defenderForm, n, DEFENDER_IVS, defenderAttackSkills),
  );

  // 每防守性格 × 存在技能的攻击类别 → 一次 preview，取全部技能行查表
  const minDamageBySkill = new Map<string, number>();
  for (const defenderSnap of defenderSnaps) {
    for (const category of ['physical', 'magical'] as const) {
      if (!attackSkills.some((s) => s.category === category)) continue;
      const rows = battlePreviewDamageBetween({
        my: { pets: [attackerSnapByCategory[category]] },
        enemy: { pets: [defenderSnap] },
      });
      const byName = new Map(rows.map((r) => [r.name, r.damage]));
      for (const skill of attackSkills) {
        if (skill.category !== category) continue;
        const d = byName.get(skill.name) ?? 0;
        const prev = minDamageBySkill.get(skill.name);
        if (prev === undefined || d < prev) minDamageBySkill.set(skill.name, d);
      }
    }
  }

  let bestDamage = 0;
  let bestSkillName = attackSkills[0].name;
  for (const skill of attackSkills) {
    const d = minDamageBySkill.get(skill.name) ?? 0;
    if (d > bestDamage) {
      bestDamage = d;
      bestSkillName = skill.name;
    }
  }

  const koHits = bestDamage > 0 ? Math.ceil(bestDefenderHp / bestDamage) : null;
  return { skillName: bestSkillName, damage: bestDamage, defenderHp: bestDefenderHp, koHits };
}

/** 判断 B 能否在阵亡前击杀 A（回合模拟，最多 10 回合） */
function canKillBeforeDeath(
  bRemainingHp: number,
  aDamagePerHit: number,
  bDamagePerHit: number,
  aHp: number,
  bIsFaster: boolean,
): boolean {
  let bHp = bRemainingHp;
  let aHpCurrent = aHp;
  for (let turn = 0; turn < 10; turn++) {
    if (bIsFaster) {
      aHpCurrent -= bDamagePerHit;
      if (aHpCurrent <= 0) return true;
      bHp -= aDamagePerHit;
      if (bHp <= 0) return false;
    } else {
      bHp -= aDamagePerHit;
      if (bHp <= 0) return false;
      aHpCurrent -= bDamagePerHit;
      if (aHpCurrent <= 0) return true;
    }
  }
  return false;
}

/** 判定对位关系（B=subject 相对于 A=other） */
function determineRelationship(
  bToADamage: number,
  aToBDamage: number,
  bHp: number,
  aHp: number,
  bIsFaster: boolean,
): Relationship {
  const bKoHits = bToADamage > 0 ? Math.ceil(aHp / bToADamage) : null;
  const aKoHits = aToBDamage > 0 ? Math.ceil(bHp / aToBDamage) : null;
  const bCanOhko = bKoHits != null && bKoHits <= 1;
  const bCan2Hko = bKoHits != null && bKoHits <= 2;
  const aCanOhko = aKoHits != null && aKoHits <= 1;

  // Counter 判定（B 后手换入面对 A）
  const bHpAfterSwitchIn = bHp - aToBDamage;
  let bCountersA = false;
  if (bHpAfterSwitchIn > 0) {
    if (bIsFaster && bCan2Hko && bHpAfterSwitchIn > bHp * 0.66) {
      bCountersA = true;
    } else if (
      bKoHits != null &&
      canKillBeforeDeath(bHpAfterSwitchIn, aToBDamage, bToADamage, aHp, bIsFaster)
    ) {
      bCountersA = true;
    }
  }

  // Check 判定（双方同时入场）
  let bChecksA = false;
  if (bIsFaster) {
    if (bCanOhko) bChecksA = true;
    else if (bCan2Hko && bHp - aToBDamage > 0) bChecksA = true;
  } else {
    if (bCanOhko && bHp - aToBDamage > 0) bChecksA = true;
    else if (bCan2Hko && bHp - 2 * aToBDamage > 0) bChecksA = true;
  }

  // 对称判定（A 对 B）
  const aHpAfterSwitchIn = aHp - bToADamage;
  let aCountersB = false;
  if (aHpAfterSwitchIn > 0) {
    if (
      !bIsFaster &&
      aKoHits != null &&
      aKoHits <= 2 &&
      aHpAfterSwitchIn > aHp * 0.66
    ) {
      aCountersB = true;
    } else if (
      aKoHits != null &&
      canKillBeforeDeath(aHpAfterSwitchIn, bToADamage, aToBDamage, bHp, !bIsFaster)
    ) {
      aCountersB = true;
    }
  }

  let aChecksB = false;
  if (!bIsFaster) {
    if (aCanOhko) aChecksB = true;
    else if (aKoHits != null && aKoHits <= 2 && aHp - bToADamage > 0) aChecksB = true;
  } else {
    if (aCanOhko && aHp - bToADamage > 0) aChecksB = true;
    else if (aKoHits != null && aKoHits <= 2 && aHp - 2 * bToADamage > 0) aChecksB = true;
  }

  // 优先级：counter > check > neutral
  if (bCountersA) return 'counter';
  if (bChecksA) return 'check';
  if (aCountersB) return 'counteredBy';
  if (aChecksB) return 'checkedBy';
  return 'neutral';
}

/** 单对对位分析（subject=defender，other=attacker） */
export function analyzeMatchup(
  subjectForm: PetFamily['forms'][number],
  otherFamily: PetFamily,
  otherForm: PetFamily['forms'][number],
  skillMap: Map<number, SkillEntry>,
): MatchupResult {
  const bToA = findBestAttack(subjectForm, otherForm, skillMap);
  const aToB = findBestAttack(otherForm, subjectForm, skillMap);

  const defenderSpeed = speedOf(subjectForm);
  const attackerSpeed = speedOf(otherForm);
  const defenderIsFaster = defenderSpeed > attackerSpeed;

  const attackerHp = bToA.defenderHp; // other 防守 HP
  const defenderHp = aToB.defenderHp; // subject 防守 HP
  const defenderHpAfterSwitchIn = defenderHp - aToB.damage;

  const relationship = determineRelationship(bToA.damage, aToB.damage, defenderHp, attackerHp, defenderIsFaster);

  return {
    relationship,
    familyId: otherFamily.id,
    attackerFormId: otherForm.formId,
    name: otherForm.petName,
    familyName: otherFamily.name,
    attackerForm: otherForm,
    defenderBestSkillName: bToA.skillName,
    defenderToAttackerDamage: bToA.damage,
    defenderToAttackerDamagePercent: attackerHp === 0 ? 0 : (bToA.damage / attackerHp) * 100,
    defenderKoHits: bToA.koHits,
    attackerBestSkillName: aToB.skillName,
    attackerToDefenderDamage: aToB.damage,
    attackerToDefenderDamagePercent: defenderHp === 0 ? 0 : (aToB.damage / defenderHp) * 100,
    attackerKoHits: aToB.koHits,
    defenderSpeed,
    attackerSpeed,
    defenderIsFaster,
    defenderHpAfterSwitchIn,
    defenderHpPercentAfterSwitchIn: defenderHp === 0 ? 0 : (defenderHpAfterSwitchIn / defenderHp) * 100,
  };
}

/** 判断新结果是否更优（最高阶优先 + 关系强度） */
function isBetterResult(
  newResult: MatchupResult,
  newIsHighest: boolean,
  currentBest: MatchupResult | null,
  currentBestIsHighest: boolean,
): boolean {
  if (!currentBest) return true;
  if (newIsHighest !== currentBestIsHighest) return newIsHighest;
  return strength(newResult.relationship) > strength(currentBest.relationship);
}

/**
 * 链内对位候选形态（携带所属条目）：**排除首领形态**（2026-09-10 修复）。
 *
 * 为什么必须排除：首领形态 = 对战内临时进化的最终形态（用户确认 2026-09-03「不计入常驻最高阶」），
 * 其实测 `evolution_stage` 恒高于普通形态（当前数据 35 个含首领家族全部如此）。若把首领形态计入
 * 「最高阶」判定，则该链的 `maxStage` 只由首领形态独占 ⇒ 整链代表形态被首领形态占据
 * （对位列表显示「圣光迪莫」而非「迪莫」），且首领形态无本地立绘/头像资源 ⇒ 错图或首字占位。
 *
 * 异常数据（某条目仅有首领形态）回退该条目全形态，保证链仍有展示代表。
 */
function chainCandidates(
  families: PetFamily[],
): Array<{ family: PetFamily; form: PetFamily['forms'][number] }> {
  const out: Array<{ family: PetFamily; form: PetFamily['forms'][number] }> = [];
  for (const family of families) {
    const normal = family.forms.filter((f) => !isLeaderForm(f));
    const forms = normal.length > 0 ? normal : family.forms;
    for (const form of forms) out.push({ family, form });
  }
  return out;
}

/**
 * 按进化链归并全图鉴（跳过 subject 自身所属整条链）。
 *
 * 分组键 = [chainKeyOf]；返回值保持目录顺序（`Map` 迭代序 = 首次插入序），
 * 保证候选序确定性（与引擎侧「同分取候选序首个」的确定性口径一致）。
 */
function groupByChain(families: PetFamily[], subjectFamily: PetFamily): PetFamily[][] {
  const subjectKey = chainKeyOf(subjectFamily);
  const groups = new Map<string, PetFamily[]>();
  for (const family of families) {
    const key = chainKeyOf(family);
    if (key === subjectKey) continue;
    const list = groups.get(key);
    if (list) list.push(family);
    else groups.set(key, [family]);
  }
  return [...groups.values()];
}

/**
 * 对位列表排序（ADR-096 ③，2026-10-11 用户语义裁定）。
 *
 * - 优势（preys）：counter 优先 → 我方击杀发数升序（确1 最前；**对敌伤害超过击杀线后
 *   无区分度——只要能确1，200% 与 100% 等价**）→ 同档内按**承受伤害% 升序**
 *   （换入吃对方最高伤害技能，被打得越少越好）→ familyId 尾键（同分确定性）。
 * - 劣势（predators）：counteredBy 优先 → 对方击杀发数升序（杀我越快威胁越大）
 *   → familyId 尾键（用户未点名劣势次级语义，仅补确定性）。
 */
function sortPredators(list: MatchupResult[]): void {
  list.sort((a, b) => {
    const pa = a.relationship === 'counteredBy' ? 0 : 1;
    const pb = b.relationship === 'counteredBy' ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const ko = (a.attackerKoHits ?? 999) - (b.attackerKoHits ?? 999);
    if (ko !== 0) return ko;
    return a.familyId - b.familyId;
  });
}

function sortPreys(list: MatchupResult[]): void {
  list.sort((a, b) => {
    const pa = a.relationship === 'counter' ? 0 : 1;
    const pb = b.relationship === 'counter' ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const ko = (a.defenderKoHits ?? 999) - (b.defenderKoHits ?? 999);
    if (ko !== 0) return ko;
    const tankA = a.attackerToDefenderDamagePercent;
    const tankB = b.attackerToDefenderDamagePercent;
    if (tankA !== tankB) return tankA - tankB;
    return a.familyId - b.familyId;
  });
}

/** 单对分析器（理想 [analyzeMatchup] / 带配置 [analyzeMatchupWithBuilds] 的公共形状） */
type AnalyzeOneFn = (
  family: PetFamily,
  form: PetFamily['forms'][number],
) => MatchupResult;

/**
 * 按进化链遍历并择优（generator：同步消费方一次收全；分帧消费方可逐链让出主线程）。
 * 每链产出一个进度点（`row` = 该链择优代表，null = 无候选/无代表）。
 */
function* iterateChainBests(
  subjectFamily: PetFamily,
  allFamilies: PetFamily[],
  analyzeOne: AnalyzeOneFn,
): Generator<{ done: number; total: number; row: MatchupResult | null }> {
  const chains = groupByChain(allFamilies, subjectFamily);
  const total = chains.length;
  let done = 0;
  for (const families of chains) {
    let best: MatchupResult | null = null;
    let bestIsHighest = false;
    // 链内候选形态：仅普通形态（排除首领），跨物种取最大 stage 作「最高阶」判定；
    // 链级 maxStage 是关键——按条目各算各的会让每个低阶物种在自己条目内恒为「最高阶」，
    // 择优退化为「同关系强度取首个」，低阶物种照样成行（即用户报告的混排）。
    const candidates = chainCandidates(families);
    if (candidates.length > 0) {
      const maxStage = Math.max(...candidates.map((c) => c.form.evolutionStage ?? 1));
      for (const { family, form } of candidates) {
        const isHighest = (form.evolutionStage ?? 1) === maxStage;
        const result = analyzeOne(family, form);
        if (isBetterResult(result, isHighest, best, bestIsHighest)) {
          best = result;
          bestIsHighest = isHighest;
        }
      }
    }
    done++;
    yield { done, total, row: best };
  }
}

/** 择优行 → 三桶 + 排序（分桶口径与排序键见 [sortPredators]/[sortPreys]） */
function bucketAndSort(rows: MatchupResult[]): MatchupSummary {
  const predators: MatchupResult[] = [];
  const preys: MatchupResult[] = [];
  const neutrals: MatchupResult[] = [];
  for (const best of rows) {
    switch (best.relationship) {
      case 'counter':
      case 'check':
        preys.push(best);
        break;
      case 'checkedBy':
      case 'counteredBy':
        predators.push(best);
        break;
      default:
        neutrals.push(best);
    }
  }
  sortPredators(predators);
  sortPreys(preys);
  return { predators, preys, neutrals };
}

/** 分帧选项（2026-10-11 优化批：首次全量计算不再冻结页面，链间让出主线程） */
export interface MatchupChunkOptions {
  /** 进度回调（done/total = 已完成链数/总链数） */
  onProgress?: (done: number, total: number) => void;
  /** 相邻两次让出的最大间隔毫秒（默认 40；让出本身 ≈ setTimeout(0) 开销） */
  yieldEveryMs?: number;
}

/** 分帧驱动 generator（时间片让出 + 进度上报；复用于理想/带配置两 chunked 入口） */
async function collectChunked(
  subjectFamily: PetFamily,
  allFamilies: PetFamily[],
  analyzeOne: AnalyzeOneFn,
  opts?: MatchupChunkOptions,
): Promise<MatchupSummary> {
  const rows: MatchupResult[] = [];
  const yieldEvery = opts?.yieldEveryMs ?? 40;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let lastYield = now();
  for (const { done, total, row } of iterateChainBests(subjectFamily, allFamilies, analyzeOne)) {
    if (row) rows.push(row);
    const t = now();
    if (t - lastYield >= yieldEvery) {
      opts?.onProgress?.(done, total);
      await new Promise((resolve) => setTimeout(resolve, 0));
      lastYield = now();
    }
  }
  return bucketAndSort(rows);
}

/**
 * 批量分析当前精灵 vs 全部图鉴（对齐 Flutter analyzeAllMatchups）。
 * **按进化链去重**（跳过自身所属链），同链取最优结果（= 用户确认 2026-07-24 口径）。
 */
export function analyzeAllMatchups(
  subjectFamily: PetFamily,
  subjectForm: PetFamily['forms'][number],
  allFamilies: PetFamily[],
  skillMap: Map<number, SkillEntry>,
): MatchupSummary {
  const rows: MatchupResult[] = [];
  for (const { row } of iterateChainBests(subjectFamily, allFamilies, (family, form) =>
    analyzeMatchup(subjectForm, family, form, skillMap),
  )) {
    if (row) rows.push(row);
  }
  return bucketAndSort(rows);
}

/** 批量分析（分帧版）：链间让出主线程 + 进度回调；结果与同步版逐字段一致。 */
export function analyzeAllMatchupsChunked(
  subjectFamily: PetFamily,
  subjectForm: PetFamily['forms'][number],
  allFamilies: PetFamily[],
  skillMap: Map<number, SkillEntry>,
  opts?: MatchupChunkOptions,
): Promise<MatchupSummary> {
  return collectChunked(
    subjectFamily,
    allFamilies,
    (family, form) => analyzeMatchup(subjectForm, family, form, skillMap),
    opts,
  );
}

// ══════════════════════════════════════════════════════════════════════
//  实战模式（对齐 Flutter analyzeAllMatchupsWithBuilds / 模拟升级）
// ══════════════════════════════════════════════════════════════════════

/**
 * 显式精灵配置（实战模式注入）。
 *
 * 我方 = 本地阵容中该精灵的配置；敌方 = 服务端「常见配置」（share 聚合 / template 兜底）。
 * `skills` 为空数组时按参考端口径**退回技能池全部攻击技能**。
 */
export interface MatchupBuild {
  /** 性格修正（静态估算用） */
  nature: NatureModifier;
  /** 性格名（WASM 快照用；null → 中性）。与 `nature` 同源，仅载体不同 */
  natureName: string | null;
  /** 个体值（0-60 真实加点） */
  ivs: Stats;
  /** 已解析的配置技能（空数组 = 退回技能池） */
  skills: SkillEntry[];
}

/** 配置技能 → 可用的攻击技能（对齐 attackSkillsOf 的过滤口径，但作用于显式技能列表） */
function filterAttackSkills(skills: SkillEntry[]): SkillEntry[] {
  return skills.filter(
    (s) =>
      (s.category === 'physical' || s.category === 'magical') &&
      s.power != null &&
      s.power > 0 &&
      s.costBase <= ENERGY_CAP,
  );
}

/**
 * 找攻击方对防守方伤害最高的技能（实战模式版本）。
 *
 * 与理想版 [findBestAttack] 的差异（对齐 Flutter `_findBestAttackWithBuilds`）：
 * - 攻防双方**直用传入配置的性格/个体**（不再有「防守方试 3 种抵抗性格取最低」的博弈循环）；
 * - 防守方无配置（subject 未在本地阵容中）时**仍走理想版 3 性格循环**（保守回退）；
 * - 伤害来源 = 引擎免会话预览（previewDamages），与本文件理想版同源。
 */
function findBestAttackWithBuilds(
  attackerForm: PetFamily['forms'][number],
  attackerBuild: MatchupBuild | null,
  defenderForm: PetFamily['forms'][number],
  defenderBuild: MatchupBuild | null,
  attackSkills: SkillEntry[],
  skillMap: Map<number, SkillEntry>,
): { skillName: string; damage: number; defenderHp: number; koHits: number | null } {
  const attackerNature = attackerBuild?.nature ?? neutralNature();
  const attackerIvs = attackerBuild?.ivs ?? BALANCED_IVS;
  const defenderNature = defenderBuild?.nature ?? neutralNature();
  const defenderIvs = defenderBuild?.ivs ?? DEFENDER_IVS;

  if (attackSkills.length === 0) {
    const hp = calculatePetStats(defenderForm.baseStats, defenderIvs, defenderNature).hp;
    return { skillName: '无攻击技能', damage: 0, defenderHp: hp, koHits: null };
  }

  const defenderAttackSkills = attackSkillsOf(defenderForm, skillMap);
  const bestDefenderHp = calculatePetStats(defenderForm.baseStats, defenderIvs, defenderNature).hp;
  const attackerSnap = toSnapPet(attackerForm, attackerNature, attackerIvs, attackSkills);
  const defenderSnapVariants = defenderBuild
    ? [toSnapPet(defenderForm, defenderNature, defenderIvs, defenderAttackSkills)]
    : DEFENDER_NATURES.map((n) => toSnapPet(defenderForm, n, DEFENDER_IVS, defenderAttackSkills));

  // 性能（2026-10-11 优化批）：每防守性格变体只调一次 preview（返回全部技能行查表），
  // 原实现每技能 × 每变体重复调用；数值语义不变（每技能取各变体下最小伤害后择优）。
  const minDamageBySkill = new Map<string, number>();
  for (const defenderSnap of defenderSnapVariants) {
    const rows = battlePreviewDamageBetween({
      my: { pets: [attackerSnap] },
      enemy: { pets: [defenderSnap] },
    });
    const byName = new Map(rows.map((r) => [r.name, r.damage]));
    for (const skill of attackSkills) {
      const d = byName.get(skill.name) ?? 0;
      const prev = minDamageBySkill.get(skill.name);
      if (prev === undefined || d < prev) minDamageBySkill.set(skill.name, d);
    }
  }

  let bestDamage = 0;
  let bestSkillName = attackSkills[0].name;
  for (const skill of attackSkills) {
    const d = minDamageBySkill.get(skill.name) ?? 0;
    if (d > bestDamage) {
      bestDamage = d;
      bestSkillName = skill.name;
    }
  }

  const koHits = bestDamage > 0 ? Math.ceil(bestDefenderHp / bestDamage) : null;
  return { skillName: bestSkillName, damage: bestDamage, defenderHp: bestDefenderHp, koHits };
}

/**
 * 单对对位分析（实战模式；subject=defender，other=attacker）。
 *
 * 对齐 Flutter `_analyzeMatchupWithBuilds`：
 * - 我方技能：配置攻击技能优先，配置为空 → 技能池全部攻击技能；
 * - 敌方技能：**恒为技能池全部攻击技能**（不使用常见配置里的技能名）。
 */
export function analyzeMatchupWithBuilds(
  subjectForm: PetFamily['forms'][number],
  otherFamily: PetFamily,
  otherForm: PetFamily['forms'][number],
  skillMap: Map<number, SkillEntry>,
  subjectBuild: MatchupBuild | null,
  enemyBuild: MatchupBuild | null,
): MatchupResult {
  const subjectSkills =
    subjectBuild && subjectBuild.skills.length > 0
      ? filterAttackSkills(subjectBuild.skills)
      : attackSkillsOf(subjectForm, skillMap);
  const bToA = findBestAttackWithBuilds(subjectForm, subjectBuild, otherForm, enemyBuild, subjectSkills, skillMap);
  const aToB = findBestAttackWithBuilds(otherForm, enemyBuild, subjectForm, subjectBuild, attackSkillsOf(otherForm, skillMap), skillMap);

  const defenderSpeed = calculatePetStats(
    subjectForm.baseStats,
    subjectBuild?.ivs ?? BALANCED_IVS,
    subjectBuild?.nature ?? neutralNature(),
  ).speed;
  const attackerSpeed = calculatePetStats(
    otherForm.baseStats,
    enemyBuild?.ivs ?? BALANCED_IVS,
    enemyBuild?.nature ?? neutralNature(),
  ).speed;
  const defenderIsFaster = defenderSpeed > attackerSpeed;

  const attackerHp = bToA.defenderHp;
  const defenderHp = aToB.defenderHp;
  const defenderHpAfterSwitchIn = defenderHp - aToB.damage;

  const relationship = determineRelationship(bToA.damage, aToB.damage, defenderHp, attackerHp, defenderIsFaster);

  return {
    relationship,
    familyId: otherFamily.id,
    attackerFormId: otherForm.formId,
    name: otherForm.petName,
    familyName: otherFamily.name,
    attackerForm: otherForm,
    defenderBestSkillName: bToA.skillName,
    defenderToAttackerDamage: bToA.damage,
    defenderToAttackerDamagePercent: attackerHp === 0 ? 0 : (bToA.damage / attackerHp) * 100,
    defenderKoHits: bToA.koHits,
    attackerBestSkillName: aToB.skillName,
    attackerToDefenderDamage: aToB.damage,
    attackerToDefenderDamagePercent: defenderHp === 0 ? 0 : (aToB.damage / defenderHp) * 100,
    attackerKoHits: aToB.koHits,
    defenderSpeed,
    attackerSpeed,
    defenderIsFaster,
    defenderHpAfterSwitchIn,
    defenderHpPercentAfterSwitchIn: defenderHp === 0 ? 0 : (defenderHpAfterSwitchIn / defenderHp) * 100,
  };
}

/**
 * 批量对位分析（实战模式；对齐 Flutter `analyzeAllMatchupsWithBuilds`）。
 *
 * 链级去重、择优、分桶、排序与理想版 [analyzeAllMatchups] **完全一致**（共享
 * [iterateChainBests] / [bucketAndSort]），仅单对计算走配置路径。
 * [enemyBuildOf] 返回 null 时该形态按理想口径参与比较（服务端两级兜底保证通常非 null）。
 */
export function analyzeAllMatchupsWithBuilds(
  subjectFamily: PetFamily,
  subjectForm: PetFamily['forms'][number],
  allFamilies: PetFamily[],
  skillMap: Map<number, SkillEntry>,
  subjectBuild: MatchupBuild | null,
  enemyBuildOf: (form: PetFamily['forms'][number]) => MatchupBuild | null,
): MatchupSummary {
  const rows: MatchupResult[] = [];
  for (const { row } of iterateChainBests(subjectFamily, allFamilies, (family, form) =>
    analyzeMatchupWithBuilds(subjectForm, family, form, skillMap, subjectBuild, enemyBuildOf(form)),
  )) {
    if (row) rows.push(row);
  }
  return bucketAndSort(rows);
}

/** 批量对位分析（实战模式 · 分帧版）：结果与同步版逐字段一致。 */
export function analyzeAllMatchupsWithBuildsChunked(
  subjectFamily: PetFamily,
  subjectForm: PetFamily['forms'][number],
  allFamilies: PetFamily[],
  skillMap: Map<number, SkillEntry>,
  subjectBuild: MatchupBuild | null,
  enemyBuildOf: (form: PetFamily['forms'][number]) => MatchupBuild | null,
  opts?: MatchupChunkOptions,
): Promise<MatchupSummary> {
  return collectChunked(
    subjectFamily,
    allFamilies,
    (family, form) =>
      analyzeMatchupWithBuilds(subjectForm, family, form, skillMap, subjectBuild, enemyBuildOf(form)),
    opts,
  );
}

/** 单次模拟的双向结果（正向我方打敌方 / 反向敌方打我）。 */
export interface MatchupSimulationPair {
  /** 我方 → 敌方（Rust estimator：defenderHp = 敌方最大生命） */
  myToEnemy: { damage: number; hitCount: number; defenderHp: number; koHits: number | null };
  /** 敌方 → 我方（Rust estimator：defenderHp = 我方最大生命） */
  enemyToMe: { damage: number; hitCount: number; defenderHp: number; koHits: number | null };
}

/**
 * 用「截断模拟」结果替换单条对位（对齐 Flutter `_simulateMatchup` 的字段折算）。
 *
 * 折算口径（与参考端 `matchup_analyzer.dart:494-542` 一致）：
 * - 模拟返回的是 maxTurns 回合**累计伤害**，而 `koHits` 按**每回合平均伤害**推导
 *   ⇒ 统一折算为每回合平均伤害，`damage` / `damagePercent` / `koHits` / 关系判定同源；
 * - 速度与两侧最佳技能名**沿用静态结果**（模拟不改变速度判定，也不回填技能名）；
 * - `neutrals` 永不升级；升级后的**重新分桶与重排由调用方**（[analyzeRealMatchups]）负责。
 *
 * ✅ HP 口径（ADR-096 ①，2026-10-11 用户裁定推翻 2026-09-10「严格复刻参考端」裁决）：
 * 模拟返回 `myToEnemy.defenderHp` = **敌方**最大生命、`enemyToMe.defenderHp` = **我方**最大生命，
 * 故喂给 [determineRelationship] 的 `bHp`（我方 HP）取 `enemyToMe.defenderHp`、`aHp`（敌方 HP）
 * 取 `myToEnemy.defenderHp`，三个百分比分母同口径。修正前参考端把两者取反（HP 镜像），
 * 导致「我方换入被一击带走（承伤 ≥100%）仍判 counter」与百分比错乱——按基准分层
 * （用户拍板 > 参考端形态）不再保真该缺陷。
 */
export function applySimulationToResult(
  original: MatchupResult,
  pair: MatchupSimulationPair,
): MatchupResult {
  const myTurns = Math.min(Math.max(pair.myToEnemy.hitCount, 1), 999);
  const myPerTurn = pair.myToEnemy.damage / myTurns;
  const enemyTurns = Math.min(Math.max(pair.enemyToMe.hitCount, 1), 999);
  const enemyPerTurn = pair.enemyToMe.damage / enemyTurns;

  // HP 归位（ADR-096 ①）：myHp = 敌方最大生命（我方打它视角的 defenderHp）；
  // enemyHp = 我方最大生命（敌方打我视角的 defenderHp）
  const myHp = pair.myToEnemy.defenderHp;
  const enemyHp = pair.enemyToMe.defenderHp;
  const myPerTurnInt = Math.round(myPerTurn);
  const enemyPerTurnInt = Math.round(enemyPerTurn);

  const relationship = determineRelationship(
    myPerTurnInt,
    enemyPerTurnInt,
    enemyHp,
    myHp,
    original.defenderIsFaster,
  );

  const defenderHpAfterSwitchIn = enemyHp - enemyPerTurnInt;

  return {
    ...original,
    relationship,
    defenderToAttackerDamage: Math.floor(myPerTurn),
    defenderToAttackerDamagePercent: myHp === 0 ? 0 : (myPerTurn / myHp) * 100,
    defenderKoHits: pair.myToEnemy.koHits,
    attackerToDefenderDamage: Math.floor(enemyPerTurn),
    attackerToDefenderDamagePercent: enemyHp === 0 ? 0 : (enemyPerTurn / enemyHp) * 100,
    attackerKoHits: pair.enemyToMe.koHits,
    defenderHpAfterSwitchIn,
    defenderHpPercentAfterSwitchIn: enemyHp === 0 ? 0 : (defenderHpAfterSwitchIn / enemyHp) * 100,
  };
}

/**
 * 重新分桶 + 重排（ADR-096 ②）：实战模式 top-10 模拟升级后，行的 `relationship` 可能变化
 * （如镜像修正后「我方换入被一击带走」的行从 counter 降为 checkedBy/neutral），必须重新
 * 归桶并按统一排序键重排，否则出现「优势列表挂着 Countered 徽章」的矛盾展示。
 *
 * 升级行（引擎模拟值）与未升级行（静态估算值）在同列表混排：排序键（击杀发数/伤害%）
 * 语义同构、仅数据源精度不同，可比较——口径混合属已知取舍，登记于 ADR-096 ②
 * （不做「重排后再追升新晋前 10」的二次迭代）。
 */
export function reflowMatchupSummary(summary: MatchupSummary): MatchupSummary {
  return bucketAndSort([...summary.predators, ...summary.preys, ...summary.neutrals]);
}
