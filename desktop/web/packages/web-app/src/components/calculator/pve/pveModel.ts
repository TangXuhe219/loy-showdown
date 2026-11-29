/**
 * PVE 野怪性格推算 · 前端数据模型（2026-10-26 重做）
 *
 * 实际实现效果：
 * - 我方验证配置 = 精灵 + 形态 + 性格 + 个体加点（×6 存储）+ 培养三轴（等级/星级/成长）
 *   + 技能；可整体来自「精灵配置」（PetBuild）或手动选择；
 * - 面板六维一律经 `calculatePetStatsAt` 由 Rust Core 公式计算（L1-018），UI 不写公式；
 * - 推荐候选 = 已保存配置 + 当前手动配置，统一转成 Rust 规划器入参
 *   （本系/克制倍率在 UI 侧查表折算后传入，规划器只做正向枚举）。
 *
 * ✅ 符合 L1-003（计算下沉 Rust Core）、L1-018（培养规则单一真相源）、L2-011（口径复用）
 */
import type { PetFamily, PetFormEntry } from '../../../data/petCatalog';
import type { SkillEntry } from '../../../data/skillCatalog';
import type { TypeChart } from '../../../data/typeChartCatalog';
import type { PetBuild } from '../../../data/petBuildStore';
import type { SlotIvs } from '../../../data/teamStore';
import { natureToStats } from '../../../core/natureLookup';
import {
  calculatePetStatsAt,
  cultivationRules,
  parseNatureModifier,
  type NatureModifier,
  type PveObservation,
  type PveObservedSkill,
  type Stats,
  type VerificationCandidate,
} from '../../../wasm/damageCore';

/** 培养默认口径（真源 Rust cultivationRules；禁止在此硬编码 60/5/50） */
const RULES = cultivationRules();
export const PVE_DEFAULT_CULTIVATION = {
  level: RULES.pvp_level,
  stage: RULES.pvp_standard_stage,
  growth: RULES.growth_level_per_stage * RULES.pvp_standard_stage,
};

/** 我方面板/推算用的单只配置 */
export interface PveMyConfig {  familyId: number | null;
  /** 形态下标（family.forms；PetBuild.formId 同语义） */
  formIndex: number;
  /** 性格完整名（"胆小 速度+ 物攻-"） */
  nature: string | null;
  /** 个体加点（内部 ×6，与 IvEditor 同源） */
  ivs: SlotIvs;
  level: number;
  stage: number;
  growth: number;
  /** 技能 id（最多 4） */
  skills: number[];
  /** 来源配置 id（PetBuild.id；手动 = null） */
  sourceId: string | null;
  /** 来源展示名（配置描述 / 空） */
  sourceLabel: string | null;
}

/** 单回合观测行（2026-11-05 用户口径：按回合记录——野怪用防御等状态技可记录，
 *  受影响回合显式排除出推算，剩余血量按血条整数百分比录入） */
export interface PveRoundRow {
  /** 我方该回合使用的技能（含状态技；null = 未录） */
  ourSkillId: number | null;
  /** 我方该回合实测单段伤害（0 = 未录） */
  ourDamage: number;
  /** 我方该回合造成的伤害占敌方总血量%（血条掉格读数；0 = 未录）。
   *  只做血量账与校验（可反推剩余%），不单独产生伤害约束。 */
  ourDamagePct: number;
  /** 野怪该回合使用的技能（含防御/状态技；攻击技才有伤害；null = 未录） */
  wildSkillId: number | null;
  /** 野怪该回合实测单段伤害（0 = 未录 / 状态技无伤害） */
  wildDamage: number;
  /** 本回合我方攻/防/速修正%（特性/状态，如迪莫「最好的伙伴」克制伤害后 +20%）：
   *  攻击修正作用于我方伤害观测的面板攻击、防御修正作用于我方受击观测的面板防御。 */
  ourStatPct: number;
  /** 本回合敌方攻/防/速修正%（旧口径：同时作用于敌方攻击与防御；四字段非 0 时被覆盖） */
  enemyStatPct: number;
  /** 我方**出手时**的攻击修正%（特性在第 N 回合出手前已生效的层数） */
  ourAtkPct: number;
  /** 我方**受击时**的防御修正%（敌方本回合出手前已生效的层数 = 出手时 +1） */
  ourDefPct: number;
  /** 敌方出手时的攻击修正% */
  enemyAtkPct: number;
  /** 敌方受击时的防御修正% */
  enemyDefPct: number;
  /** 本回合我方命中为「精准打击」（伤害按 ×2 记录，比对前 ÷2 还原） */
  crit: boolean;
  /** 本回合存在**无法量化**的攻防等级/状态变化 → 该回合双方伤害观测排除出推算
   *  （能量化就填上面的修正%，别用这个逃生舱；血量%证据不受影响仍采用） */
  hasStatus: boolean;
  /** 本回合结算后野怪剩余血量%（血条整数百分比读数，1~99；0 = 未录） */
  remainingPercent: number;
}

/** 空回合行 */
export function emptyRoundRow(): PveRoundRow {
  return {
    ourSkillId: null,
    ourDamage: 0,
    ourDamagePct: 0,
    wildSkillId: null,
    wildDamage: 0,
    ourStatPct: 0,
    enemyStatPct: 0,
    crit: false,
    ourAtkPct: 0,
    ourDefPct: 0,
    enemyAtkPct: 0,
    enemyDefPct: 0,
    hasStatus: false,
    remainingPercent: 0,
  };
}

/** 先手关系录入值 */
export type PveFirstMover = 'unknown' | 'enemy_first' | 'our_first';

/** 增益/减益效果对推断的数值影响（按 stat 折算；百分比单位 = %）。
 *  攻/防/速百分比作用于对应观测量；威力增减走 Rust fixed_power_delta 通道；
 *  克制/抵抗倍率为**替换值**（覆盖图鉴倍率，仅对应克制/被抵抗的命中）。 */
export interface PveBuffImpact {
  atkPct?: number;
  matkPct?: number;
  defPct?: number;
  mdefPct?: number;
  spdPct?: number;
  powerDelta?: number;
  /** 克制系数替换值（如 250/350）。 */
  typeMultOverride?: number;
  /** 抵抗系数替换值（如 40/25，替代默认 50）。 */
  resistMultOverride?: number;
}

/** 增益/减益效果目录（S5 远行四刻骰子 + 赛季预设；仅收录影响逐发伤害/速度推断的条目——
 *  生息/源流/节流/连动/侵蚀/高效/精通/惊喜/大成功/大失败不作用于单发命中，不参与推断）。 */
export interface PveBuffEffect {
  id: string;
  labelKey: string;
  impact: PveBuffImpact;
}

export const PVE_BUFF_EFFECTS: PveBuffEffect[] = [
  { id: 'dice_basic', labelKey: 'pve_buff_dice_basic', impact: { atkPct: 10, matkPct: 10 } },
  { id: 'dice_strong_attack', labelKey: 'pve_buff_dice_strong_attack', impact: { atkPct: 25, matkPct: 25 } },
  { id: 'dice_phys_boost', labelKey: 'pve_buff_dice_phys_boost', impact: { atkPct: 100 } },
  { id: 'dice_magic_boost', labelKey: 'pve_buff_dice_magic_boost', impact: { matkPct: 100 } },
  { id: 'dice_omni', labelKey: 'pve_buff_dice_omni', impact: { atkPct: 30, matkPct: 30, defPct: 30, mdefPct: 30, spdPct: 30 } },
  { id: 'dice_guard', labelKey: 'pve_buff_dice_guard', impact: { defPct: 25, mdefPct: 25 } },
  { id: 'dice_speed_up', labelKey: 'pve_buff_dice_speed_up', impact: { spdPct: 50 } },
  { id: 'dice_craft', labelKey: 'pve_buff_dice_craft', impact: { powerDelta: 20 } },
  { id: 'dice_strong_craft', labelKey: 'pve_buff_dice_strong_craft', impact: { powerDelta: 40 } },
  { id: 'dice_super_effective', labelKey: 'pve_buff_dice_super_effective', impact: { typeMultOverride: 2.5 } },
  { id: 'dice_strong_super_effective', labelKey: 'pve_buff_dice_strong_super_effective', impact: { typeMultOverride: 3.5 } },
  { id: 'dice_resist', labelKey: 'pve_buff_dice_resist', impact: { resistMultOverride: 0.4 } },
  { id: 'dice_strong_resist', labelKey: 'pve_buff_dice_strong_resist', impact: { resistMultOverride: 0.25 } },
];

/** 汇总一组效果的某维百分比（同维**加法叠算**——叠算语义未实证，登记 DBT-ENGINE-039）。 */
function sumPct(effects: PveBuffEffect[], key: keyof PveBuffImpact): number {
  return effects.reduce((sum, e) => sum + ((e.impact[key] as number | undefined) ?? 0), 0);
}

/** 攻击/防御系增益总倍率（1 + Σ%）。 */
function statMult(effects: PveBuffEffect[], key: keyof PveBuffImpact): number {
  return 1 + sumPct(effects, key) / 100;
}

/** 空配置（默认培养口径，未选精灵） */
export function emptyPveConfig(): PveMyConfig {
  return {
    familyId: null,
    formIndex: 0,
    nature: null,
    ivs: {},
    ...PVE_DEFAULT_CULTIVATION,
    skills: [],
    sourceId: null,
    sourceLabel: null,
  };
}

/** 家族 + 形态解析（越界回退主形态） */
export function formOfFamily(family: PetFamily | null, formIndex: number): PetFormEntry | null {
  if (!family) return null;
  return family.forms[formIndex] ?? family.mainForm;
}

/** 形态双属性 */
export function typesOfForm(form: PetFormEntry | null): string[] {
  if (!form) return [];
  return [form.primaryType, form.secondaryType].filter((t): t is string => Boolean(t));
}

/** 个体加点（×6）→ 原始个体（0~10） */
export function rawIvsOf(ivs: SlotIvs): Stats {
  const raw = (v: number | undefined) => Math.round((v ?? 0) / 6);
  return {
    hp: raw(ivs.hp),
    attack: raw(ivs.attack),
    magicAttack: raw(ivs.magicAttack),
    defense: raw(ivs.defense),
    magicDefense: raw(ivs.magicDefense),
    speed: raw(ivs.speed),
  };
}

/** 公式个体（原始 × (min(星级,5)+1)——觉醒阶段倍率封顶 5 星口径 ×6，ADR-290） */
export function effectiveIvsOf(raw: Stats, stage: number): Stats {
  const k = Math.min(stage, RULES.pvp_standard_stage) + 1;
  return {
    hp: raw.hp * k,
    attack: raw.attack * k,
    magicAttack: raw.magicAttack * k,
    defense: raw.defense * k,
    magicDefense: raw.magicDefense * k,
    speed: raw.speed * k,
  };
}

/** 我方实际面板（Rust Core 公式；未选精灵返回 null） */
export function configStats(config: PveMyConfig, family: PetFamily | null): Stats | null {
  const form = formOfFamily(family, config.formIndex);
  if (!form) return null;
  return calculatePetStatsAt(
    form.baseStats,
    rawIvsOf(config.ivs),
    natureModifierOf(config.nature),
    config.level,
    config.stage,
    'normal',
    config.growth,
  );
}

/** 性格名 → 增减维：优先按性格名前缀解析（NatureStatSelector 的 name 前缀恒为
 *  中文功能名，不受 UI 语言影响）；失败再回退 token 解析（兼容旧数据 / 纯中文串）。 */
export function natureModifierOf(nature: string | null): NatureModifier {
  const pair = natureToStats(nature);
  if (pair) return { increased: pair[0], decreased: pair[1] };
  return parseNatureModifier(nature);
}

/** 性格 / 规划器属性名统一用 snake_case（Rust DTO）；UI 性格对象为 camelCase。 */
const STAT_CAMEL_TO_SNAKE: Record<string, string> = {
  hp: 'hp',
  attack: 'attack',
  magicAttack: 'magic_attack',
  defense: 'defense',
  magicDefense: 'magic_defense',
  speed: 'speed',
};

/** 属性名归一到 snake_case（已是 snake_case 则原样返回）。 */
export function statSnake(stat: string): string {
  return STAT_CAMEL_TO_SNAKE[stat] ?? stat;
}

/** 属性 i18n key（pve_stat_speed 等）。 */
export function statLabelKey(stat: string): string {
  return `pve_stat_${statSnake(stat)}`;
}

/** 精灵配置（PetBuild）→ PVE 配置（缺失家族/形态返回 null） */
export function configFromBuild(build: PetBuild, families: PetFamily[]): PveMyConfig | null {
  const family = families.find((f) => f.id === build.petId) ?? null;
  if (!family) return null;
  const formIndex = Math.max(0, Math.min(family.forms.length - 1, build.formId ?? 0));
  return {
    familyId: build.petId,
    formIndex,
    nature: build.nature,
    ivs: build.ivs ? { ...build.ivs } : {},
    level: build.level ?? PVE_DEFAULT_CULTIVATION.level,
    stage: build.breakthroughStage ?? PVE_DEFAULT_CULTIVATION.stage,
    growth: build.growthLevel ?? PVE_DEFAULT_CULTIVATION.growth,
    skills: [...build.skills].slice(0, 4),
    sourceId: build.id,
    sourceLabel: build.description || build.petName,
  };
}

/** 配置展示名（精灵名 · 形态名） */
export function configTitle(config: PveMyConfig, family: PetFamily | null): string {
  const form = formOfFamily(family, config.formIndex);
  if (!form) return config.sourceLabel ?? '—';
  return form.formName ? `${form.petName} · ${form.formName}` : form.petName;
}

/** 攻方技能属性 → 防守方属性组的克制倍率（与计算器主区同口径） */
export function typeModifierOf(
  chart: TypeChart | null,
  skillType: string | undefined,
  defTypes: string[],
): number {
  if (!chart || !skillType) return 1;
  let weak = 0;
  let resist = 0;
  for (const dt of defTypes) {
    const m = chart[skillType]?.[dt] ?? 1;
    if (m > 1) weak++;
    else if (m < 1) resist++;
  }
  let mod = 1 + weak;
  for (let i = 0; i < resist; i++) mod *= 0.5;
  return mod;
}

/** 是否攻击技能 */
export function isAttackSkill(skill: SkillEntry | null | undefined): skill is SkillEntry {
  return !!skill && (skill.category === 'physical' || skill.category === 'magical');
}

/** 形态技能池（去重；仅攻击技能；保留习得方式供技能池分组） */
export function attackPoolOfForm(
  form: PetFormEntry | null,
  skillMap: Map<number, SkillEntry>,
): Array<{ skill: SkillEntry; method: string }> {
  if (!form) return [];
  const seen = new Set<number>();
  const out: Array<{ skill: SkillEntry; method: string }> = [];
  for (const link of form.skills) {
    if (seen.has(link.skillId)) continue;
    seen.add(link.skillId);
    const skill = skillMap.get(link.skillId);
    if (isAttackSkill(skill)) out.push({ skill, method: link.learnMethod });
  }
  return out;
}

/** 形态全量技能池（去重；含防御/状态技——回合观测需要记录野怪用防御，
 *  2026-11-05 用户口径「野怪使用防御没法记录」） */
export function allSkillsOfForm(
  form: PetFormEntry | null,
  skillMap: Map<number, SkillEntry>,
): SkillEntry[] {
  if (!form) return [];
  const seen = new Set<number>();
  const out: SkillEntry[] = [];
  for (const link of form.skills) {
    if (seen.has(link.skillId)) continue;
    seen.add(link.skillId);
    const skill = skillMap.get(link.skillId);
    if (skill) out.push(skill);
  }
  return out;
}

/** 配置技能全集（含状态技，供回合观测我方下拉；按配置技能顺序） */
export function allSkillsOfConfig(
  config: PveMyConfig,
  skillMap: Map<number, SkillEntry>,
): SkillEntry[] {
  return config.skills
    .map((id) => skillMap.get(id) ?? null)
    .filter((s): s is SkillEntry => s != null);
}

/** 已选技能里可参与推算的攻击技能 */
export function attackSkillsOfConfig(
  config: PveMyConfig,
  skillMap: Map<number, SkillEntry>,
): SkillEntry[] {
  return config.skills
    .map((id) => skillMap.get(id) ?? null)
    .filter((s): s is SkillEntry => isAttackSkill(s));
}

/** 单技能 → 规划器技能描述（本系 / 克制按当前我方形态与野怪属性折算）。
 *
 * 系数模式（骰子克制/抵抗）：`se*` 在图鉴判定克制时替换为 250%/350%；
 * `resist*` 在图鉴判定抵抗时替换为 40%/25%；`chart` = 图鉴默认。 */
export function observedSkillOf(
  skill: SkillEntry,
  attackerTypes: string[],
  defenderTypes: string[],
  chart: TypeChart | null,
  coeffMode: PveCoeffMode = 'chart',
  fixedPowerDelta = 0,
): PveObservedSkill {
  const chartMult = typeModifierOf(chart, skill.type, defenderTypes);
  let typeModifier = chartMult;
  if (coeffMode === 'se250' && chartMult > 1) typeModifier = 2.5;
  else if (coeffMode === 'se350' && chartMult > 1) typeModifier = 3.5;
  else if (coeffMode === 'resist40' && chartMult < 1) typeModifier = 0.4;
  else if (coeffMode === 'resist25' && chartMult < 1) typeModifier = 0.25;
  return {
    name: skill.name,
    power: skill.power ?? 0,
    category: skill.category === 'magical' ? 'magical' : 'physical',
    same_type: attackerTypes.includes(skill.type) ? true : false,
    type_modifier: typeModifier,
    attack_defense_rank_modifier: 1,
    final_modifier: 1,
    fixed_power_delta: fixedPowerDelta,
  };
}

/** 我方配置 → 规划器候选 */
export function candidateFromConfig(
  config: PveMyConfig,
  family: PetFamily | null,
  skillMap: Map<number, SkillEntry>,
  chart: TypeChart | null,
  wildTypes: string[],
  id: string,
  name: string,
): VerificationCandidate | null {
  const form = formOfFamily(family, config.formIndex);
  if (!form) return null;
  const myTypes = typesOfForm(form);
  return {
    id,
    name,
    base: form.baseStats,
    level: config.level,
    breakthrough_stage: config.stage,
    growth_level: config.growth,
    nature: natureModifierOf(config.nature),
    raw_ivs: rawIvsOf(config.ivs),
    skills: attackSkillsOfConfig(config, skillMap).map((s) =>
      observedSkillOf(s, myTypes, wildTypes, chart),
    ),
  };
}

/** 精灵配置 → 规划器候选（PVE 推荐列表用） */
export function candidateFromBuild(
  build: PetBuild,
  families: PetFamily[],
  skillMap: Map<number, SkillEntry>,
  chart: TypeChart | null,
  wildTypes: string[],
): VerificationCandidate | null {
  const config = configFromBuild(build, families);
  if (!config) return null;
  const family = families.find((f) => f.id === build.petId) ?? null;
  return candidateFromConfig(
    config,
    family,
    skillMap,
    chart,
    wildTypes,
    build.id,
    `${build.description || build.petName}（Lv${config.level} / ${config.stage}星）`,
  );
}

/** 观测语义标签（与 bundle.observations 同序；结果区把排除依据下标映射成可读标签） */
export interface PveObservationLabel {
  kind: 'our_damage' | 'wild_damage' | 'hp_percent' | 'speed';
  /** 回合号（1-based）；先手关系 = null */
  round: number | null;
}

/** 回合观测行 → Rust 推定引擎观测（我方攻/防/速全部由配置自动算）。
 *
 * - 我方技能：单段伤害约束野怪防御维；`hasStatus` 回合的双方伤害观测**不产约束**
 *   （状态技改攻防等级，伤害偏离裸面板口径；血量%证据不受影响）；
 * - 野怪技能：伤害约束野怪攻击维（我方防御由配置算）；
 * - 剩余血量%：与截至该回合的**累计实际伤害**配对 → `wild_hp_percent`
 *   （整数百分比显示，容差核对在 Rust 引擎；累计伤害含被排除回合的实际伤害——
 *   实际结算值与状态无关，血量账永远真实）；
 * - 先手关系：我方速度由配置算（役级口径，非逐回合）。
 */
/** 克制/抵抗系数模式（骰子替换图鉴倍率）。 */
export type PveCoeffMode = 'chart' | 'se250' | 'se350' | 'resist40' | 'resist25';

/** 一侧的增益/减益选择（勾选的效果 id + 克制/抵抗系数模式）。 */
export interface PveSideBuffs {
  effectIds: string[];
  coeffMode: PveCoeffMode;
}

export const DEFAULT_SIDE_BUFFS: PveSideBuffs = { effectIds: [], coeffMode: 'chart' };

/**
 * 野怪面板系数的**历史位置**（已下线，2026-11-07 · ADR-310/311）。
 *
 * 这里曾定义 `WILD_PANEL_COEFF = { defense: 1.65, magicDefense: 1.65,
 * attack: 2.70, magicAttack: 2.70, hpMulEncounter: 2.35 }`，用于把野怪观测伤害
 * 折回「0 星裸面板」口径再喂 `infer_wild_nature`。
 *
 * 来源核对同行工具后该口径**已被证伪**：壳子面板不是「0 星面板 × 常数」，而是
 * `Round(((等级/100+0.5)*种族*(1+性格)+10)*K)`，且 `K` **逐精灵不同**
 * （深蓝鲸 2.199 / 伊雷龙 2.567 / 蟹蟹椰 2.578 / 果冻 2.431）。
 *
 * 现行口径：
 * - **普通野怪** ⇒ `inferWildNature`，观测伤害**原样透传**（前端不做任何系数折算）；
 * - **奇遇壳子** ⇒ `inferShellNature`（Rust Core `shell_panel` 是唯一真源）。
 *
 * 禁止恢复任何前端系数折算（L1-016 一条规则一处实现）。
 */

/** 我方/野怪 HP 观测不受增益影响（目录无生命类效果）；先手/速度观测受双方速度增益。 */
export function buildObservations(args: {
  config: PveMyConfig;
  stats: Stats;
  rounds: PveRoundRow[];
  firstMover: PveFirstMover;
  myTypes: string[];
  wildTypes: string[];
  skillMap: Map<number, SkillEntry>;
  chart: TypeChart | null;
  ourBuffs: PveSideBuffs;
  enemyBuffs: PveSideBuffs;
  /** 我方是否具备「造成克制伤害后攻防速 +20%」类特性（迪莫「最好的伙伴」等） */
  ourTraitOnSe?: boolean;
}): { observations: PveObservation[]; labels: PveObservationLabel[] } {
  const { config, stats, rounds, firstMover, myTypes, wildTypes, skillMap, chart } = args;
  const ourTraitOnSe = args.ourTraitOnSe === true;
  /** 每层特性加成（攻 / 防 / 速各 +20%），与引擎 pve_turn_sim::TRAIT_STACK_BONUS 同值 */
  const TRAIT_STEP = 0.2;
  /** 当前累计特性层数（跨回合保持；本回合我方造成克制伤害则 +1） */
  let traitStacks = 0;
  const ourEffects = args.ourBuffs.effectIds
    .map((id) => PVE_BUFF_EFFECTS.find((e) => e.id === id))
    .filter((e): e is PveBuffEffect => e != null);
  const enemyEffects = args.enemyBuffs.effectIds
    .map((id) => PVE_BUFF_EFFECTS.find((e) => e.id === id))
    .filter((e): e is PveBuffEffect => e != null);

  // 我方攻击/速度增益：直接作用在喂给引擎的面板值（i32 取整）
  const ourAtkMult = statMult(ourEffects, 'atkPct');
  const ourMatkMult = statMult(ourEffects, 'matkPct');
  const ourSpdMult = statMult(ourEffects, 'spdPct');
  const ourDefMult = statMult(ourEffects, 'defPct');
  const ourMdefMult = statMult(ourEffects, 'mdefPct');
  const ourPowerDelta = sumPct(ourEffects, 'powerDelta');
  // 敌方增益：防御类按比例折算观测伤害（伤害 ∝ 1/防御，线性可折；±1 取整误差登记）；
  // 攻击类同样折算野怪打我方的观测伤害；速度类折算先手观测的我方速度。
  const enemyDefMult = statMult(enemyEffects, 'defPct');
  const enemyMdefMult = statMult(enemyEffects, 'mdefPct');
  const enemyAtkMult = statMult(enemyEffects, 'atkPct');
  const enemyMatkMult = statMult(enemyEffects, 'matkPct');
  const enemySpdMult = statMult(enemyEffects, 'spdPct');
  const enemyPowerDelta = sumPct(enemyEffects, 'powerDelta');

  const out: PveObservation[] = [];
  const labels: PveObservationLabel[] = [];
  let cumulativeDamage = 0;
  /** 血量账（百分比口径）：本回合若填了「打掉敌方血量%」则据此累计，用于反推剩余% */
  let cumulativePct = 0;
  rounds.forEach((round, roundIdx) => {
    const ourSkill = round.ourSkillId != null ? skillMap.get(round.ourSkillId) ?? null : null;
    const wildSkill = round.wildSkillId != null ? skillMap.get(round.wildSkillId) ?? null : null;
    // 血量账：实际结算伤害与状态无关，永远累计
    cumulativeDamage += round.ourDamage;
    cumulativePct += Math.max(0, round.ourDamagePct);
    // 本回合我方技能是否造成克制（决定特性是否触发）
    const ourSkillForSe = round.ourSkillId != null ? skillMap.get(round.ourSkillId) ?? null : null;
    const isSeRound =
      ourTraitOnSe &&
      isAttackSkill(ourSkillForSe) &&
      round.ourDamage > 0 &&
      typeModifierOf(chart, ourSkillForSe.type, wildTypes) > 1;
    // 特性时序（引擎口径 pve_turn_sim，2026-11-06 用户拍板「不需手工填」）：
    // 我方出手用「出手时」层数；我方受击用「受击时」层数（我方先手时已 +1 层）。
    const stacksAtOurHit = traitStacks;
    const stacksAtTheirHit =
      firstMover === 'our_first' ? traitStacks + (isSeRound ? 1 : 0) : traitStacks;
    const autoOurAtkPct = stacksAtOurHit * TRAIT_STEP * 100;
    const autoOurDefPct = stacksAtTheirHit * TRAIT_STEP * 100;
    // 四字段优先（手工覆盖逃生舱）；未填则用引擎推出的特性层数
    const pick = (specific: number, fallback: number) => (specific !== 0 ? specific : fallback);
    const ourAtkPct = pick(round.ourAtkPct, round.ourStatPct || autoOurAtkPct);
    const ourDefPct = pick(round.ourDefPct, round.ourStatPct || autoOurDefPct);
    const enemyAtkPct = pick(round.enemyAtkPct, round.enemyStatPct);
    const enemyDefPct = pick(round.enemyDefPct, round.enemyStatPct);
    const ourRoundMult = 1 + Math.max(0, ourAtkPct) / 100;
    const ourDefRoundMult = 1 + Math.max(0, ourDefPct) / 100;
    const enemyRoundMult = 1 + Math.max(0, enemyDefPct) / 100;
    const enemyAtkRoundMult = 1 + Math.max(0, enemyAtkPct) / 100;
    const roundNo = roundIdx + 1;
    if (!round.hasStatus) {
      if (isAttackSkill(ourSkill) && round.ourDamage > 0) {
        // 精准打击 = 伤害 ×2（实测口径），比对前 ÷2 还原成常规伤害
        const ourDamageForModel = round.crit ? Math.round(round.ourDamage / 2) : round.ourDamage;
        const isMag = ourSkill.category === 'magical';
        const baseStat = isMag ? stats.magicAttack * ourMatkMult : stats.attack * ourAtkMult;
        const stat = Math.round(baseStat * ourRoundMult);
        // 敌方防御增益/修正折算观测伤害：伤害 ∝ 1/防御 ⇒ 折回裸面板口径需 **乘** 防御倍率。
        // 野怪面板本身（壳子 K 模型 / 普通 0 星）由 Rust Core 持有，前端**不再**乘任何系数。
        const enemyDefScale = (ourSkill.category === 'magical' ? enemyMdefMult : enemyDefMult) * enemyRoundMult;
        out.push({
          kind: 'our_skill_damage',
          our_level: config.level,
          our_offensive_stat: stat,
          skill: observedSkillOf(ourSkill, myTypes, wildTypes, chart, args.ourBuffs.coeffMode, ourPowerDelta),
          observed_damage: Math.round(ourDamageForModel * enemyDefScale),
        });
        labels.push({ kind: 'our_damage', round: roundNo });
      }
      if (isAttackSkill(wildSkill) && round.wildDamage > 0) {
        const isMag = wildSkill.category === 'magical';
        const baseDef = isMag ? stats.magicDefense * ourMdefMult : stats.defense * ourDefMult;
        const ourDefStat = Math.round(baseDef * ourDefRoundMult);
        // 敌方攻击增益/修正：观测伤害含该倍率 ⇒ 折回裸面板口径需 **除**。
        // 野怪自身攻击面板由 Rust Core 持有（壳子 K 模型 / 普通 0 星），前端不再除系数。
        const enemyAtkScale = (isMag ? enemyMatkMult : enemyAtkMult) * enemyAtkRoundMult;
        out.push({
          kind: 'wild_skill_damage',
          our_defensive_stat: ourDefStat,
          skill: observedSkillOf(wildSkill, wildTypes, myTypes, chart, args.enemyBuffs.coeffMode, enemyPowerDelta),
          observed_damage: Math.round(round.wildDamage / enemyAtkScale),
        });
        labels.push({ kind: 'wild_damage', round: roundNo });
      }
    }
    // 血量%约束：优先用「打掉百分比」自动反推的剩余%（用户只读得到血条时更可靠），
    // 其次用手填的剩余%。两者都填时不重复产生约束（百分比口径优先）。
    const derivedRemaining =
      round.ourDamagePct > 0 ? Math.max(1, Math.min(99, Math.round(100 - cumulativePct))) : 0;
    const remaining = derivedRemaining > 0 ? derivedRemaining : round.remainingPercent;
    // 回合末推进特性层数（本回合造成克制伤害则 +1，上限 5）
    if (isSeRound) {
      traitStacks = Math.min(traitStacks + 1, 5);
    }
    if (remaining >= 1 && remaining <= 99) {
      out.push({
        kind: 'wild_hp_percent',
        our_damage_cumulative: cumulativeDamage,
        remaining_percent: remaining,
      });
      labels.push({ kind: 'hp_percent', round: roundNo });
    }
  });
  if (firstMover !== 'unknown') {
    // 先手观测按双方速度增益折算（我方×我方速度增益 ÷ 敌方速度增益）
    const ourSpeed = Math.round((stats.speed * ourSpdMult) / enemySpdMult);
    out.push({ kind: 'speed_ordering', our_speed: ourSpeed, ordering: firstMover });
    labels.push({ kind: 'speed', round: null });
  }
  return { observations: out, labels };
}
