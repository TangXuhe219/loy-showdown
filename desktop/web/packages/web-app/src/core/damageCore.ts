/**
 * damage-core 纯 TS 实现（精确移植 Rust core/damage-core/src/damage_core.rs）
 *
 * 说明：Rust core 尚未编译为 WASM（无 wasm-bindgen 配置），
 * 本模块为确定性的公式移植，作为 Web 端伤害计算核心。
 * 未来 WASM 就绪后，wasm/damageCore.ts 可切换为 WASM 调用，本模块逻辑不变。
 *
 * 公式对齐（2026-10-25 公式 v2，external-source stat-f32 金标准 846/846 验证）：
 * - 实际属性（培养参数化）：HP = (2·base+公式个体)·(L+25)/100 + L + 10
 *                          其他 = (2·base+公式个体)·(L+50)/200 + 10
 *                          → 取整 → ×(1+性格) → 取整 → +星级成长值（HP 20×星/其他 10×星）
 *   60级/5星特化 = 旧公式（1.7/0.85/70 +100、1.1/0.55/10 +50）逐项恒等
 * - 公式个体 = 原始个体(0~10) × (突破星级+1)；突破等级带 0星L1-20 … 5星L60
 * - 取整（normal）= UE4 float32 模型：恰为 N+0.5 → N（游戏真值），其余 half-up
 * - 性格修正：提升 +0.2 / 降低 -0.1 / 其他 0
 * - 克制倍率：克制加法叠加（1+克制次数）+ 抵抗乘法叠加（×0.5 每次）
 * - 最终伤害：攻·显威·等级系数/防·最终乘区，floor
 *   等级系数 = (等级·45/100 + 10)/41（仅 L=60 实证锚定，非 60 形态待下赛季实测）
 *
 * ✅ 符合 L1-001（纯逻辑层，无 UI/平台依赖）、L2-004（核心可独立单测）
 */

/** 六项属性 */
export type StatType = 'hp' | 'attack' | 'magicAttack' | 'defense' | 'magicDefense' | 'speed';

/** 技能分类：物攻 / 魔攻 */
export type SkillCategory = 'physical' | 'magical';

/** 取整模式 */
export type RoundingMode = 'normal' | 'floor' | 'ceil';

/** 克制效果 */
export type TypeEffectiveness = 'normal' | 'weak' | 'resist';

/** 六维数值 */
export interface Stats {
  hp: number;
  attack: number;
  magicAttack: number;
  defense: number;
  magicDefense: number;
  speed: number;
}

/** 性格修正（提升/降低属性） */
export interface NatureModifier {
  increased: StatType | null;
  decreased: StatType | null;
}

/** 技能（伤害计算输入） */
export interface SkillSpec {
  name: string;
  basePower: number;
  category: SkillCategory;
}

/** 伤害计算上下文 */
export interface BattleContext {
  /** 攻击方等级（PVP 通常平衡至 60） */
  attackerLevel: number;
  /** 固定威力增减区 */
  fixedPowerDelta: number;
  /** 技能威力增减百分比 */
  powerPercentDelta: number;
  /** 特性威力百分比修正（独立通道） */
  traitPowerPercentDelta: number;
  /** 本系加成（洛克王国为 1.25） */
  sameTypeModifier: number;
  /** 克制关系倍率 */
  typeModifier: number;
  /** 攻防等级系数 */
  attackDefenseRankModifier: number;
  /** 最终乘区 */
  finalModifier: number;
  roundingMode: RoundingMode;
}

/** 公式分步结果 */
export interface DamageBreakdown {
  basePowerZone: number;
  effectivePower: number;
  displayPower: number;
  attackValue: number;
  defenseValue: number;
  levelCoefficient: number;
  rawDamage: number;
}

/** 伤害结果 */
export interface DamageResult {
  damage: number;
  hpPercent: number;
  breakdown: DamageBreakdown;
}

/** 默认战斗上下文（对齐 Rust BattleContext::default，等级 60） */
export function defaultContext(): BattleContext {
  return {
    attackerLevel: 60,
    fixedPowerDelta: 0,
    powerPercentDelta: 0,
    traitPowerPercentDelta: 0,
    sameTypeModifier: 1.0,
    typeModifier: 1.0,
    attackDefenseRankModifier: 1.0,
    finalModifier: 1.0,
    roundingMode: 'normal',
  };
}

/** 中性性格 */
export function neutralNature(): NatureModifier {
  return { increased: null, decreased: null };
}

/** 属性链取整（对齐 Rust round_stat_f32，2026-10-29 公式 v3）。
 *
 * normal = UE4 RoundToInt = `floor(x + 0.5)`：**没有「恰 .5 向下」特判**——
 * 属性链在 f32 下几乎不会正好落在 .5 上，少数精确落点（如 126.5）按 UE4 语义向上。 */
function roundStatF32(value: number, mode: RoundingMode): number {
  switch (mode) {
    case 'floor':
      return Math.floor(value);
    case 'ceil':
      return Math.ceil(value);
    default:
      return Math.floor(value + 0.5);
  }
}

/** 性格属性片段 → StatType（"生命/物攻/魔攻/物防/魔防/速度"） */
const NATURE_STAT_MAP: Record<string, StatType> = {
  生命: 'hp',
  物攻: 'attack',
  魔攻: 'magicAttack',
  物防: 'defense',
  魔防: 'magicDefense',
  速度: 'speed',
};

/**
 * 解析性格名（对齐 Rust parse_nature_modifier）。
 * 格式："胆小 速度+ 物攻-" → 速度 +0.2 / 物攻 -0.1；解析失败 → 中性。
 */
export function parseNatureModifier(name: string | null | undefined): NatureModifier {
  if (!name || name === '无修正') return neutralNature();
  const parts = name.split(' ');
  if (parts.length < 3) return neutralNature();
  const increased = NATURE_STAT_MAP[parts[1]?.replace(/[+-]$/, '')];
  const decreased = NATURE_STAT_MAP[parts[2]?.replace(/[+-]$/, '')];
  if (increased && decreased) return { increased, decreased };
  return neutralNature();
}

/** 性格对某属性的修正系数（提升 +0.2 / 降低 -0.1 / 其他 0） */
export function natureModifierFor(nature: NatureModifier, stat: StatType): number {
  if (nature.increased === stat) return 0.2;
  if (nature.decreased === stat) return -0.1;
  return 0;
}

/** 单属性计算（公式 v3 · 培养参数化，对齐 Rust stat_value）。
 *
 * **属性流水线 float32 且先除后乘**（2026-10-29 实机定案，124/126 点值）：
 * - HP：`(core / 100f) × (level+25) + level + 10`
 * - 非HP：`(core / 200f) × (level+50) + 10`
 * core 先落成 f32 再乘，表示误差被乘法放大，决定数学上的 .5 落到半点哪一侧
 * （f32(210/200)=1.04999995 → 125.49999 → 125；f32(230/200)=1.14999998 → 126.5 → 127）。
 * 乘区次序：RoundToInt → ×性格 → RoundToInt → +成长值。
 *
 * **性格乘区 = 整数路径精确算术**（2026-11-05 觉醒样本定案，ADR-290）：`before × (100+pct)
 * / 100` 后 .5 进——f32 乘算在 .5 边界错落半点（125×0.9 = 112.49999f32 → 112，实机 113，
 * 迪莫觉醒5魔防 163 实证）。1~5 星非边界值与 f32 逐位一致。 */
function statValue(
  base: number,
  formulaIv: number,
  nature: number,
  level: number,
  growthLevel: number,
  isHp: boolean,
  mode: RoundingMode,
): number {
  const core = 2 * base + formulaIv;
  // 先除后乘，逐运算 fround（等价 Rust 的 f32 逐步运算；禁止改成 f64 或调换顺序）
  const raw = isHp
    ? Math.fround(Math.fround(core / 100) * (level + 25) + level + 10)
    : Math.fround(Math.fround(core / 200) * (level + 50) + 10);
  const before = roundStatF32(raw, mode);
  // 性格乘区：整数×整数在 f64 内精确（before × (100+pct) / 100），无 f32 边界损失
  const scaledPct = 100 + nature * 100;
  const after = roundExact(before * scaledPct / 100, mode);
  return after + (isHp ? 2 * growthLevel : growthLevel);
}

/** 精确算术取整（.5 进，f64 无表示误差；对齐 Rust 整数路径）。 */
function roundExact(value: number, mode: RoundingMode): number {
  if (mode === 'normal') return Math.floor(value + 0.5);
  if (mode === 'floor') return Math.floor(value);
  return Math.ceil(value);
}

/**
 * 根据种族值 + 个体值 + 性格计算实际六项属性（对齐 Rust calculate_pet_stats）。
 *
 * 培养口径 = PVP 标准培养（60级/5星/成长50）；ivs 语义 = 公式个体
 * （= 原始个体 × (星级+1)，5星标准下 0~60）。等级/星级可变口径用
 * [calculatePetStatsAt]（原始个体 0~10）。
 */
export function calculatePetStats(
  base: Stats,
  ivs: Stats,
  nature: NatureModifier,
  mode: RoundingMode = 'normal',
): Stats {
  return calculatePetStatsEffectiveAt(
    base, ivs, nature, PVP_LEVEL, PVP_STANDARD_GROWTH_LEVEL, mode,
  );
}

/** 培养参数化（公式个体口径，对齐 Rust calculate_pet_stats_at）。 */
export function calculatePetStatsEffectiveAt(
  base: Stats,
  ivs: Stats,
  nature: NatureModifier,
  level: number,
  growthLevel: number,
  mode: RoundingMode = 'normal',
  // 缺省按「天梯标准 5 星」：默认值绝不能用 MAX_BREAKTHROUGH_STAGE——
  // 那会让性格提升项随星级上限（8→10）漂移，2026-10-29 上调上限时暴露出这个潜伏缺陷。
  natureStage: number = PVP_STANDARD_STAGE,
): Stats {
  // 性格提升项 = min(10% + 2%×星级, 20%)（0星10% → 5星20% 封顶；降低项恒 −10%）。
  // 封顶 = 2026-11-05 五宠实机定案（8/9/10 星速度↑仍 ×1.2，ADR-290）。
  const natureIncrement = (stat: StatType): number => {
    if (nature.increased === stat) return Math.min(10 + 2 * natureStage, 20) / 100;
    if (nature.decreased === stat) return -0.1;
    return 0;
  };
  const m = natureIncrement;
  return {
    hp: statValue(base.hp, ivs.hp, m('hp'), level, growthLevel, true, mode),
    attack: statValue(base.attack, ivs.attack, m('attack'), level, growthLevel, false, mode),
    magicAttack: statValue(base.magicAttack, ivs.magicAttack, m('magicAttack'), level, growthLevel, false, mode),
    defense: statValue(base.defense, ivs.defense, m('defense'), level, growthLevel, false, mode),
    magicDefense: statValue(base.magicDefense, ivs.magicDefense, m('magicDefense'), level, growthLevel, false, mode),
    speed: statValue(base.speed, ivs.speed, m('speed'), level, growthLevel, false, mode),
  };
}

/** 培养参数化（原始个体口径 0~10，对齐 Rust calculate_pet_stats_from_raw；
 * 内部按 ×(min(星级,5)+1) 换算公式个体——觉醒阶段（星级>5）倍率封顶 5 星口径 ×6，
 * 2026-11-05 五宠实机定案（ADR-290），旧同式外推 ×7~×11 被实拍否证）。 */
export function calculatePetStatsAt(
  base: Stats,
  rawIvs: Stats,
  nature: NatureModifier,
  level: number,
  breakthroughStage: number,
  mode: RoundingMode = 'normal',
  growthLevel: number = GROWTH_PER_STAGE * breakthroughStage,
): Stats {
  const k = Math.min(breakthroughStage, PVP_STANDARD_STAGE) + 1;
  return calculatePetStatsEffectiveAt(
    base,
    {
      hp: rawIvs.hp * k,
      attack: rawIvs.attack * k,
      magicAttack: rawIvs.magicAttack * k,
      defense: rawIvs.defense * k,
      magicDefense: rawIvs.magicDefense * k,
      speed: rawIvs.speed * k,
    },
    nature,
    level,
    growthLevel,
    mode,
    breakthroughStage,
  );
}

// ── 培养域常量与 helper（镜像 damage_core::cultivation；真源 = Rust，
// 经 wasm cultivation_rules 导出——此处仅 TS 兜底镜像，双侧 parity 测试钉值）──

/** PVP 平衡等级（现行天梯口径）。 */
export const PVP_LEVEL = 60;
/** 最高突破星级（0~10，与等级完全解耦；2026-10-29 用户口径由 8 上调）。 */
export const MAX_BREAKTHROUGH_STAGE = 10;
/** 每星级对应的成长等级跨度（升 1 星 = 成长等级 +10）。 */
export const GROWTH_PER_STAGE = 10;
/** 站内展示 / 天梯平衡的标准突破星级（历史 5 星口径，不随上限提升而漂移）。 */
export const PVP_STANDARD_STAGE = 5;
/** 成长等级上限（5 星满配 = 50）：成长只跟星级走，觉醒不加成长（ADR-292）。 */
export const MAX_GROWTH_LEVEL = GROWTH_PER_STAGE * PVP_STANDARD_STAGE;
/** 标准口径成长等级（5 星满配 = 50）。 */
export const PVP_STANDARD_GROWTH_LEVEL = GROWTH_PER_STAGE * PVP_STANDARD_STAGE;
/** 原始个体合法域（游戏个体条真源：0 或 7~10）。 */
export const RAW_IV_VALUES = [0, 7, 8, 9, 10] as const;
/** 原始个体上限。 */
export const RAW_IV_MAX = 10;
/** 星级突破所需最低成长等级：(stage, minGrowTimes)。
 *
 * **不含任何等级门槛**——等级与星级完全解耦，1 级也能升到最高星
 * （2026-10-29 用户口径：星级上限 0~10）。唯一约束方向是「成长等级 + 材料 → 星级」。
 * 6~10（觉醒档）不追加成长门槛：觉醒只看材料，需求沿用 5 星满配 50（ADR-292）。 */
export const BREAKTHROUGH_STAGE_REQUIREMENTS: ReadonlyArray<
  readonly [number, number]
> = [
  [0, 0],
  [1, 10],
  [2, 20],
  [3, 30],
  [4, 40],
  [5, 50],
  [6, 50],
  [7, 50],
  [8, 50],
  [9, 50],
  [10, 50],
];

/** 公式个体 = 原始个体 × (突破阶段+1)。 */
export function effectiveIv(rawIv: number, breakthroughStage: number): number {
  return rawIv * (breakthroughStage + 1);
}

/** 伤害等级系数 = (level×45/100 + 10)/41（仅 L=60 实证锚定；见 Rust 同名文档；
 * 运算序与 Rust/既有 calculateDamage 逐字一致，防 ulp 漂移）。 */
export function levelCoefficient(level: number): number {
  return ((level * 45) / 100 + 10) / 41;
}

// ── 培养域规则集（wasm cultivation_rules 的 TS 形状 + 兜底）──

/** 培养域规则常量集（真源 = Rust damage_core::cultivation，经 wasm 导出消费）。 */
export interface CultivationRules {
  pvp_level: number;
  max_breakthrough_stage: number;
  max_growth_level: number;
  growth_level_per_stage: number;
  pvp_standard_stage: number;
  raw_iv_values: number[];
  raw_iv_max: number;
  stage_requirements: Array<{
    stage: number;
    min_grow_times: number;
  }>;
  growth_per_stage: { hp: number; other: number };
  pvp_effective_iv_candidates: number[];
}

/** TS 兜底常量集（wasm 未就绪时；与上方常量同源）。 */
export function cultivationRulesFallback(): CultivationRules {
  return {
    pvp_level: PVP_LEVEL,
    max_breakthrough_stage: MAX_BREAKTHROUGH_STAGE,
    max_growth_level: MAX_GROWTH_LEVEL,
    growth_level_per_stage: GROWTH_PER_STAGE,
    pvp_standard_stage: PVP_STANDARD_STAGE,
    raw_iv_values: [...RAW_IV_VALUES],
    raw_iv_max: RAW_IV_MAX,
    stage_requirements: BREAKTHROUGH_STAGE_REQUIREMENTS.map(([stage, min_grow_times]) => ({
      stage,
      min_grow_times,
    })),
    growth_per_stage: { hp: 20, other: 10 },
    pvp_effective_iv_candidates: [0, 42, 48, 54, 60],
  };
}

// ── PVE 野怪性格推算 IO（与 boundary-common PveInferenceInputDto/OutputDto 同形；
//    属性名为 wasm 侧 snake_case 字符串，UI 层自行映射展示）──

export interface PveObservedSkill {
  name: string;
  power: number;
  category: 'physical' | 'magical';
  same_type: boolean;
  type_modifier: number;
  attack_defense_rank_modifier?: number;
  final_modifier?: number;
  /** 固定威力增减区（骰子巧劲/强力巧劲等；缺省 0）。 */
  fixed_power_delta?: number;
}

export type PveObservation =
  | { kind: 'our_skill_damage'; our_level: number; our_offensive_stat: number; skill: PveObservedSkill; observed_damage: number }
  | { kind: 'wild_skill_damage'; our_defensive_stat: number; skill: PveObservedSkill; observed_damage: number }
  | { kind: 'speed_ordering'; our_speed: number; ordering: 'enemy_first' | 'our_first' }
  | { kind: 'wild_hp_total'; observed_hp: number }
  /** 野怪 HP 百分比观测（整数百分比显示 × 累计伤害；2026-11-05，Rust WildHpPercent 镜像） */
  | { kind: 'wild_hp_percent'; our_damage_cumulative: number; remaining_percent: number };

export interface PveInferenceInput {
  wild_base: Stats;
  wild_level: number;
  /** 野怪最大生命倍率（奇遇精灵 1.5 / 普通 1.0；wasm 侧 serde 缺省 1.0）。 */
  wild_hp_multiplier?: number;
  observations: PveObservation[];
}

export interface PveNatureVerdict {
  /** 性格（snake_case 属性名；null = 中性兜底档，游戏内不存在）。 */
  nature: { increased: string | null; decreased: string | null };
  compatible: boolean;
  /** 排除依据：排除该性格的观测下标（兼容时 null）。 */
  excluded_by: number | null;
  /** 逐维可行原始个体（与 STAT_ORDER 同序：hp/attack/magic_attack/defense/magic_defense/speed）。 */
  per_stat_raw_ivs: number[][];
}

export interface PveInferenceOutput {
  verdicts: PveNatureVerdict[];
  observation_diagnostics: string[];
  unconstrained_stats: string[];
}

// ── 奇遇壳子性格推算 IO（ADR-310/311；与 boundary-common ShellInference*Dto 同形）──
//
// 与普通野怪路径的差异：**没有 per_stat_raw_ivs**（壳子无个体）、
// **不吃 wild_hp_multiplier**（生命由 shell_kind 决定）。
// 🔴 **没有预测伤害字段**——Rust 侧刻意不给，避免用户把预测抄进「实测伤害」。

/** 壳子类型（界面下拉原文；只有「异色」「破盒」改生命公式）。 */
export type ShellKind = '普通' | '常规' | '污染' | '奇异' | '异色' | '破盒';

export interface ShellInferenceInput {
  /** 野怪本体六维（K 公式分母与六维和）。 */
  wild_base: Stats;
  /** 野怪终态六维（K 公式分子；缺省 = 本体）。 */
  final_base?: Stats;
  wild_level: number;
  /** 壳子类型原文（常规/污染/奇异/异色/破盒）。 */
  shell_kind: string;
  observations: PveObservation[];
}

export interface ShellNatureVerdict {
  nature: { increased: string | null; decreased: string | null };
  compatible: boolean;
  excluded_by: number | null;
}

export interface ShellInferenceOutput {
  verdicts: ShellNatureVerdict[];
  observation_diagnostics: string[];
  unconstrained_stats: string[];
  /** 显式不支持项（当前恒含速度维；禁止当作「该维无约束」）。 */
  unsupported: string[];
  /** 输入非法原因（非空时 verdicts 为空，禁止解读为「全部性格被排除」）。 */
  input_error: string | null;
  /** 成功复现观测的条数（只给计数，不给预测值）。 */
  consistent_observation_count: number;
}

// ── PVE 验证规划器 IO（2026-10-26；与 boundary-common NatureVerification*Dto 同形，
//    但 Stats/NatureModifier 走前端 camelCase，wasm 桥接层负责 snake_case 转换）──

/** 单维判定手段（与 Rust VerificationMethod 同名同义）。 */
export type VerificationMethod =
  | 'speed_ordering'
  | 'our_skill_damage'
  | 'wild_skill_damage'
  | 'wild_hp_total';

/** 我方一条已配置候选。 */
export interface VerificationCandidate {
  id: string;
  name: string;
  base: Stats;
  level: number;
  breakthrough_stage: number;
  growth_level: number;
  nature: NatureModifier;
  /** 原始个体（0/7/8/9/10；未加点 = 0）。 */
  raw_ivs: Stats;
  /** 可用攻击技能（本系/克制已折算）。 */
  skills: PveObservedSkill[];
}

export interface NatureVerificationInput {
  wild_base: Stats;
  wild_level: number;
  target_nature: NatureModifier;
  candidates: VerificationCandidate[];
}

export interface StatVerificationPlan {
  /** snake_case 属性名（hp/attack/magic_attack/...）。 */
  stat: string;
  method: VerificationMethod;
  /** 1=目标性格提升项 / 0=中性 / -1=降低项。 */
  direction: number;
  target_values: number[];
  other_values: number[];
  discriminating: boolean;
  margin: number;
  skill_index: number | null;
  /** 建议技能名（展示；与 skill_index 同源）。 */
  skill_name: string | null;
  our_speed_window: [number, number] | null;
}

export interface VerificationRecommendation {
  candidate_id: string;
  candidate_name: string;
  stats: Stats;
  plans: StatVerificationPlan[];
  covers_increased: boolean;
  covers_decreased: boolean;
  score: number;
}

export interface WildStatRange {
  /** snake_case 属性名。 */
  stat: string;
  up: [number, number];
  neutral: [number, number];
  down: [number, number];
}

export interface NatureVerificationOutput {
  wild_ranges: WildStatRange[];
  recommendations: VerificationRecommendation[];
}

/** 平衡后最大个体值（对齐 Rust IndividualValues::balanced_max：全 60） */
export function balancedIvs(): Stats {
  return { hp: 60, attack: 60, magicAttack: 60, defense: 60, magicDefense: 60, speed: 60 };
}

/**
 * 计算克制倍率（对齐 Rust calculate_type_modifier）：
 * 克制加法叠加（1 + 克制次数），抵抗乘法叠加（每次 ×0.5）。
 */
export function calculateTypeModifier(effects: TypeEffectiveness[]): number {
  let weakCount = 0;
  let resistCount = 0;
  for (const e of effects) {
    if (e === 'weak') weakCount++;
    else if (e === 'resist') resistCount++;
  }
  let modifier = 1 + weakCount;
  for (let i = 0; i < resistCount; i++) modifier *= 0.5;
  return modifier;
}

/** 计算攻防等级系数（对齐 Rust calculate_attack_defense_rank_modifier） */
export function calculateAttackDefenseRankModifier(
  attackIncreaseRate: number,
  defenseDecreaseRate: number,
  attackDecreaseRate: number,
  defenseIncreaseRate: number,
): number {
  const numerator = 1 + attackIncreaseRate + defenseDecreaseRate;
  const denominator = 1 + attackDecreaseRate + defenseIncreaseRate;
  if (numerator < 0 || denominator <= 0) return 1; // 异常兜底（Rust assert）
  return numerator / denominator;
}

/** 计算最终乘区（对齐 Rust calculate_final_modifier） */
export function calculateFinalModifier(additivePercent: number, multiplicative: number[]): number {
  let result = 1 + additivePercent;
  for (const m of multiplicative) {
    if (m < 0) continue;
    result *= m;
  }
  return result;
}

/**
 * 计算星陨印记威力（对齐 Rust/Dart calculate_starfall_mark_power）。
 * Power = X² + 24X - 24（X 为层数；0 层返回 0；负数抛错）。
 */
export function calculateStarfallMarkPower(stacks: number): number {
  if (stacks < 0) throw new Error('星陨印记层数不能小于 0');
  if (stacks === 0) return 0;
  return stacks * stacks + 24 * stacks - 24;
}

/** 星陨印记引爆分步结果（对齐 Rust WasmStarfallMarkBreakdown） */
export interface StarfallMarkBreakdown {
  stacks: number;
  power: number;
  attackValue: number;
  defenseValue: number;
  /** 攻击方战斗内等级（CORR-BATTLE-072：引爆吃等级系数） */
  attackerLevel: number;
  /** 等级系数 (0.45L+10)/41（60 级 = 37/41） */
  levelCoefficient: number;
  attackIncreaseRate: number;
  defenseDecreaseRate: number;
  defenseIncreaseRate: number;
  attackDecreaseRate: number;
  attackCorrection: number;
  defenseCorrection: number;
  attackDefenseRankModifier: number;
}

/** 星陨印记引爆结果 */
export interface StarfallMarkResult {
  damage: number;
  hpPercent: number;
  breakdown: StarfallMarkBreakdown;
}

/**
 * 计算星陨印记引爆的幻系伤害（对齐 Rust calculate_starfall_mark_explosion）。
 * rawDamage = power × (攻×攻修正)/(防×防修正) × 等级系数 × 克制 × (1 - 减伤)。
 * 等级系数 = (0.45L+10)/41（60 级 = 37/41 ≈ 0.9024；CORR-BATTLE-072 前写死 0.9）。
 */
export function calculateStarfallMarkExplosion(
  attacker: Stats,
  defender: Stats,
  triggerCategory: 'physical' | 'magical',
  stacks: number,
  attackerLevel: number,
  attackIncreaseRate: number,
  defenseDecreaseRate: number,
  defenseIncreaseRate: number,
  attackDecreaseRate: number,
  typeModifier: number,
  damageReduce: number,
): StarfallMarkResult {
  if (stacks < 0) throw new Error('星陨印记层数不能小于 0');
  if (attackerLevel <= 0) throw new Error('星陨印记攻击方等级必须大于 0');
  if (attackIncreaseRate < 0 || defenseDecreaseRate < 0 || defenseIncreaseRate < 0 || attackDecreaseRate < 0) {
    throw new Error('星陨印记攻防增减比率不能小于 0');
  }
  if (typeModifier < 0) throw new Error('星陨印记克制倍率不能小于 0');
  if (damageReduce < 0 || damageReduce > 1) throw new Error('星陨印记减伤 DmgReduce 必须在 0 到 1 之间');

  const levelCoefficient = ((attackerLevel * 45) / 100 + 10) / 41;
  const power = calculateStarfallMarkPower(stacks);
  const attackValue = triggerCategory === 'physical' ? attacker.attack : attacker.magicAttack;
  const defenseValue = triggerCategory === 'physical' ? defender.defense : defender.magicDefense;

  const attackCorrection = 1 + attackIncreaseRate + defenseDecreaseRate;
  const defenseCorrection = 1 + defenseIncreaseRate + attackDecreaseRate;
  if (defenseCorrection <= 0) throw new Error('星陨印记防御修正分母必须大于 0');

  const attackDefenseRankModifier = attackCorrection / defenseCorrection;
  const rawDamage =
    power *
    ((attackValue * attackCorrection) / (defenseValue * defenseCorrection)) *
    levelCoefficient *
    typeModifier *
    (1 - damageReduce);
  const damage = Math.floor(rawDamage);

  return {
    damage,
    hpPercent: defender.hp === 0 ? 0 : (damage / defender.hp) * 100,
    breakdown: {
      stacks,
      power,
      attackValue,
      defenseValue,
      attackerLevel,
      levelCoefficient,
      attackIncreaseRate,
      defenseDecreaseRate,
      defenseIncreaseRate,
      attackDecreaseRate,
      attackCorrection,
      defenseCorrection,
      attackDefenseRankModifier,
    },
  };
}

/**
 * 计算最终伤害（对齐 Rust calculate_damage 全流程）。
 * 返回伤害 + HP 百分比 + 分步结果。
 */
export function calculateDamage(
  attacker: Stats,
  defender: Stats,
  skill: SkillSpec,
  ctx: BattleContext,
): DamageResult {
  const attackValue = skill.category === 'physical' ? attacker.attack : attacker.magicAttack;
  const defenseValue = skill.category === 'physical' ? defender.defense : defender.magicDefense;
  const levelCoefficient = (ctx.attackerLevel * 45) / 100 + 10;

  const basePowerZone = skill.basePower + ctx.fixedPowerDelta;
  if (basePowerZone <= 0) {
    return { damage: 0, hpPercent: 0, breakdown: { basePowerZone, effectivePower: 0, displayPower: 0, attackValue, defenseValue, levelCoefficient: levelCoefficient / 41, rawDamage: 0 } };
  }

  // 2026-10-29：中间量一律不取整（对齐 Rust calculate_damage）。
  // 吹火 50×1.25=62.5 保留 → 91；取整成 63 会给 92。天洪 187.5 保留 → 233；成 188 会给 234。
  const effectivePowerExact =
    basePowerZone * (1 + ctx.powerPercentDelta) * (1 + ctx.traitPowerPercentDelta);
  const effectivePower = roundStatF32(effectivePowerExact, ctx.roundingMode); // 仅展示
  if (effectivePower <= 0) {
    return { damage: 0, hpPercent: 0, breakdown: { basePowerZone, effectivePower, displayPower: 0, attackValue, defenseValue, levelCoefficient: levelCoefficient / 41, rawDamage: 0 } };
  }

  const displayPower =
    effectivePowerExact * ctx.sameTypeModifier * ctx.typeModifier * ctx.attackDefenseRankModifier;

  const lc = levelCoefficient / 41;
  const rawDamage = (attackValue * displayPower * lc) / defenseValue * ctx.finalModifier;
  const damage = Math.floor(rawDamage);
  const hpPercent = (damage / defender.hp) * 100;

  return {
    damage,
    hpPercent,
    breakdown: { basePowerZone, effectivePower, displayPower, attackValue, defenseValue, levelCoefficient: lc, rawDamage },
  };
}
