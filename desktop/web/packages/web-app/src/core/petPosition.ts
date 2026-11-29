/**
 * 精灵定位分析引擎（对齐 Flutter pet_position_analyzer.dart · 网页版移植）
 *
 * 从「当前形态 + 已选技能 + 特性」推导 4 类独立定位标签：
 * - 主定位 top2（起点/终端/拦截/中转/辅助，加权打分，< 0.3 阈值不展示）
 * - 联攻联防（精灵级，需队伍上下文）
 * - 扩展标签（控场/收割/慢强化手/撒钉/赖场/捕获/打断）
 * - 倾泻（独立标签，清印记技能）
 *
 * 纯函数（L2-004 可独立测试），UI 仅渲染。
 *
 * ✅ 符合 L1-001（纯逻辑层）、L2-004（可独立测试）
 */
import type { BaseStats } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import { multiplierAgainst, type TypeChart } from '../data/typeChartCatalog';

// ──────────────────────────────────────────────
// 标签枚举（字符串 union + 中文名）
// ──────────────────────────────────────────────

/** 主定位（5 个） */
export type PetPositionKey = 'starter' | 'carry' | 'interceptor' | 'transit' | 'support';
export const PET_POSITION_LABELS: Record<PetPositionKey, string> = {
  starter: '起点',
  carry: '终端',
  interceptor: '拦截',
  transit: '中转',
  support: '辅助',
};

/** 联攻/联防（精灵级标签） */
export type TeamRoleKey = 'jointOffense' | 'jointDefense';
export const TEAM_ROLE_LABELS: Record<TeamRoleKey, string> = {
  jointOffense: '联攻',
  jointDefense: '联防',
};

/** 扩展标签 */
export type ExtensionTagKey =
  | 'control' | 'sweeper' | 'slowSetup' | 'spiker' | 'staller' | 'trapper' | 'interrupter';
export const EXTENSION_TAG_LABELS: Record<ExtensionTagKey, string> = {
  control: '控场',
  sweeper: '收割',
  slowSetup: '慢强化手',
  spiker: '撒钉',
  staller: '赖场',
  trapper: '捕获',
  interrupter: '打断',
};

/** 攻向 */
export type AttackDirectionKey = 'physical' | 'magical' | 'mixed' | 'none';
export const ATTACK_DIRECTION_LABELS: Record<AttackDirectionKey, string> = {
  physical: '物攻',
  magical: '魔攻',
  mixed: '双修',
  none: '无攻向',
};

/** 技能功能标签（内部中间产物，不直接展示） */
type Tag =
  | 'output' | 'defense' | 'markClear' | 'switchOut' | 'setupSlow' | 'spiker' | 'trap'
  | 'selfDestruct' | 'statClear' | 'buff' | 'buffFromStatus' | 'buffFromDefense' | 'debuff'
  | 'heal' | 'weather' | 'controlStatus' | 'controlSpeed' | 'markApplyPositive'
  | 'markApplyNegative' | 'controlEnergy' | 'lifeSteal' | 'interrupt' | 'counter'
  | 'counterStatus' | 'priority'
  | 'shield' | 'mark' | 'speedControl' | 'damageBoost' | 'damageReduce';

// ──────────────────────────────────────────────
// 关键词规则表（严格移植 Flutter _keywordRules）
// ──────────────────────────────────────────────

interface KeywordRule {
  tag: Tag;
  keywords: string[];
  requireAll?: boolean;
}

const KEYWORD_RULES: KeywordRule[] = [
  { tag: 'markClear', keywords: ['倾泻', '焚烧烙印', '食腐', '翅刃', '焚尽', '焚毁', '特殊清洁'] },
  { tag: 'switchOut', keywords: ['脱离', '迅捷', '泡沫幻影', '遁地', '掩护', '闪击折返', '高温回火', '风隐'] },
  { tag: 'setupSlow', keywords: ['山火', '过曝', '光能聚集', '水波术'] },
  { tag: 'spiker', keywords: ['棘刺印记', '荆棘印记'] },
  { tag: 'trap', keywords: ['石锁', '流沙'] },
  { tag: 'selfDestruct', keywords: ['黑猫彗星', '卡瓦重死切', '自爆'] },
  { tag: 'statClear', keywords: ['晒太阳', '吹散', '飞羽', '消毒法', '吓退', '强消', '强化消除', '驱散'] },
  { tag: 'buff', keywords: ['上增益', '增益传递', '开天气', '加固', '鼓劲'] },
  { tag: 'debuff', keywords: ['弱化', '减速', '减防'] },
  { tag: 'heal', keywords: ['回复', '回血', '充电', '加大功率'] },
  { tag: 'weather', keywords: ['天气'] },
  // 异常状态仅 5 种（中毒/灼烧/寄生/冻结/眩晕），禁止使用不存在的状态词
  { tag: 'controlStatus', keywords: ['中毒', '灼烧', '寄生', '冻结', '眩晕'] },
  // 控场-减速（与 debuff 的"减速"重叠，可同时打标）
  { tag: 'controlSpeed', keywords: ['减速'] },
  // 印记类（AND 组合）
  { tag: 'markApplyPositive', keywords: ['自己', '印记'], requireAll: true },
  { tag: 'markApplyNegative', keywords: ['敌方', '印记'], requireAll: true },
  // 控能
  { tag: 'controlEnergy', keywords: ['偷取'] },
  { tag: 'controlEnergy', keywords: ['失去', '能量'], requireAll: true },
  // 吸血
  { tag: 'lifeSteal', keywords: ['吸血'] },
  // buff 通用属性增益模式（「自己获得」+ 属性+，AND）
  { tag: 'buff', keywords: ['自己获得', '物攻+'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '魔攻+'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '双攻+'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '物防+'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '魔防+'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '双防+'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '速度+'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '速度永久'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '连击数+'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '威力+'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '能耗-'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '物攻和'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '魔攻和'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '双攻和'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '双防和'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '物防和'], requireAll: true },
  { tag: 'buff', keywords: ['自己获得', '魔防和'], requireAll: true },
  // debuff 通用属性减益模式（「敌方获得」+ 属性-，AND）
  { tag: 'debuff', keywords: ['敌方获得', '物攻-'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '魔攻-'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '双攻-'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '物防-'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '魔防-'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '双防-'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '速度-'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '威力-'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '能耗+'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '连击数-'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '物防和'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '魔防和'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '双防和'], requireAll: true },
  { tag: 'debuff', keywords: ['敌方获得', '双攻和'], requireAll: true },
  // 敌方技能能耗+（非"敌方获得"前缀，第三轮校准补充）
  { tag: 'debuff', keywords: ['敌方', '能耗+'], requireAll: true },
];

// ──────────────────────────────────────────────
// 种群基准（p70 百分位）
// ──────────────────────────────────────────────

export interface PopulationStats {
  speedP70: number;
  offenseP70: number;
  bulkP70: number;
  powerP70: number;
}

/**
 * 种群基准（p70 常量）：与 Flutter `kPetPopulationStats`（lib/config/pet_position_config.dart）、
 * Android `PetPopulationStats.FALLBACK` 同源同值。
 *
 * 2026-09-18 用户拍板对齐常量：Web 原按图鉴动态计算 p70，实测非首领 offenseP70 = 107，
 * 使「高攻即起点」的形态达 171/557 ≈ 30.7%；Flutter/Android 常量 140 ⇒ 仅 23/557 ≈ 4%，
 * 两端相差约 7 倍（表现为「有个增益就算起点」的判定过宽），故 Web 改为对齐常量。
 *
 * ⚠️ L1-019 近似债：140 是 Flutter 侧冻结常量（tools/compute_pet_baselines.dart 从未运行），
 * 与当前图鉴真实 p70 存在偏差；收敛路径 = 基准口径下沉 Rust Core 单一导出，三端仅消费。
 */
export const PET_POPULATION_STATS: PopulationStats = {
  speedP70: 140,
  offenseP70: 140,
  bulkP70: 360,
  powerP70: 70,
};

// ──────────────────────────────────────────────
// 归一化分数
// ──────────────────────────────────────────────

function speedScore(pop: PopulationStats, speed: number): number {
  return Math.min(1, Math.max(0, speed / pop.speedP70));
}
function offenseScore(pop: PopulationStats, stats: BaseStats): number {
  return Math.min(1, Math.max(0, Math.max(stats.attack, stats.magicAttack) / pop.offenseP70));
}
function bulkScore(pop: PopulationStats, stats: BaseStats): number {
  return Math.min(1, Math.max(0, (stats.hp + stats.defense + stats.magicDefense) / pop.bulkP70));
}

// ──────────────────────────────────────────────
// 技能 → 功能标签
// ──────────────────────────────────────────────

function isAttackCategory(c: string): boolean {
  return c === 'physical' || c === 'magical';
}

/** 单技能 → 功能标签集合（对齐 Flutter pet_position_analyzer：字段判定 + 关键词匹配） */
export function skillFunctionTags(skill: SkillEntry): Set<Tag> {
  const tags = new Set<Tag>();
  // 1. 基础分类
  if (isAttackCategory(skill.category)) tags.add('output');
  if (skill.category === 'defense') tags.add('defense');
  // 2. 关键词匹配（name + description 子串，大小写不敏感）
  const haystack = `${skill.name}${skill.description ?? ''}`.toLowerCase();
  for (const rule of KEYWORD_RULES) {
    if (rule.requireAll) {
      if (rule.keywords.every((kw) => haystack.includes(kw.toLowerCase()))) tags.add(rule.tag);
    } else {
      if (rule.keywords.some((kw) => haystack.includes(kw.toLowerCase()))) tags.add(rule.tag);
    }
  }
  // 3. 字段直接判定（对齐 Flutter pet_position_analyzer §3：isInterrupt / counterType / priority）
  if (typeof skill.priority === 'number' && skill.priority > 0) tags.add('priority');
  if (skill.isInterrupt) tags.add('interrupt');
  if (skill.counterType && skill.counterType !== 'none') {
    tags.add('counter');
    // 应对状态（CounterType.counterStatus，非应对防御）
    if (skill.counterType === 'counterStatus') tags.add('counterStatus');
  }
  // 4. 增益来源区分（status/defense 类技能附加的 buff）
  if (tags.has('buff')) {
    if (skill.category === 'status') tags.add('buffFromStatus');
    else if (skill.category === 'defense') tags.add('buffFromDefense');
  }
  return tags;
}

/**
 * 稀兽花宝：血脉类型→效果标签映射（对齐 Android XISHOUHUABAO_LABELS）。
 *
 * 2026-09-15：effect_label 已按 Bwiki nrc 原文重建（「电血脉」/「草血脉」…），
 * 旧单字标签（「电」/「草」）不再存在，故此处同步加「血脉」后缀。
 */
const XISHOUHUABAO_LABELS: Record<string, string> = {
  electric: '电血脉', light: '光血脉', ice: '冰血脉', normal: '普通血脉', bug: '虫血脉', flying: '翼血脉',
  ghost: '幽血脉', grass: '草血脉', water: '水血脉', cute: '萌血脉', dragon: '龙血脉', poison: '毒血脉',
  ground: '地血脉', phantom: '幻血脉', dark: '恶血脉', machine: '机械血脉', fire: '火血脉', fighting: '武血脉',
};

/** 「契约的形状」容器特性名（按所携咕噜球选一条效果，对齐 Android BALL_TYPE_TRAIT_NAME）。 */
const BALL_TYPE_TRAIT_NAME = '契约的形状';

/** 咕噜球标签归一：剔除 nrc 原文的「咕噜」（「普通咕噜球」→「普通球」）并去空白。 */
function normalizeBallLabel(label: string): string {
  return label.trim().replace(/咕噜/g, '');
}

/**
 * 按咕噜球显示名在容器特性的效果条目中查找实际生效的条目（对齐 Android findEffectForBall）。
 *
 * 2026-09-15：effect_label 按 Bwiki nrc 原文命名后与 i18n 球名不再完全一致，故匹配前做两级归一：
 * 1. 剔除标签中的「咕噜」（nrc 的「普通咕噜球」→ i18n 的「普通球」）；
 * 2. 组合标签按「/」拆段后逐段精确比较——避免「棱镜球」被「捕光球/织梦棱镜球」
 *    这类包含关系的条目抢先命中（子串匹配会命中错误条目）。
 *
 * ballLabel 由调用方经 i18n 解析后传入（核心层不硬编码球名中文）。
 */
function findEffectForBallLabel(
  effects: import('../data/petCatalog').TraitEffectEntry[],
  ballLabel?: string | null,
): import('../data/petCatalog').TraitEffectEntry | null {
  if (!ballLabel) return null; // 未指定球，无效果
  const target = normalizeBallLabel(ballLabel);
  for (const eff of effects) {
    if (eff.label.split('/').some((seg) => normalizeBallLabel(seg) === target)) return eff;
  }
  return null;
}

/**
 * 从容器特性的效果条目中提取功能标签（对齐 Android containerEffectTags）。
 * 按 effect.types 判定标签类型。
 */
function containerEffectTags(eff: import('../data/petCatalog').TraitEffectEntry): Set<Tag> {
  const tags = new Set<Tag>();
  const text = eff.text.toLowerCase();
  for (const t of eff.types) {
    switch (t) {
      case 'buff': tags.add('buff'); break;
      case 'debuff': tags.add('debuff'); break;
      case 'heal': tags.add('heal'); break;
      case 'shield': tags.add('shield'); break;
      case 'mark': tags.add('mark'); break;
      case 'speed_control': tags.add('speedControl'); break;
      case 'damage_boost': tags.add('damageBoost'); break;
      case 'damage_reduce': tags.add('damageReduce'); break;
    }
  }
  // 兜底：从效果文本提取关键词
  if (text.includes('治疗') || text.includes('恢复')) tags.add('heal');
  if (text.includes('护盾') || text.includes('吸收')) tags.add('shield');
  if (tags.has('buff')) tags.add('buffFromStatus');
  return tags;
}

/**
 * 特性 → 功能标签集合（对齐 Android traitFunctionTags）。
 *
 * 1. 容器特性（isEffectContainer=true）：按实际精灵配置生效的效果算：
 *    - 「契约的形状」：按 ballLabel 选中对应咕噜球效果条目；
 *    - 「稀兽花宝」：按 bloodlineType 选中对应血脉效果条目；
 *    仅用选中条目的 types + text 推导标签（不聚合所有效果）。
 * 2. 普通特性：复用 KEYWORD_RULES 对 traitName + traitDescription 子串匹配。
 */
export function traitFunctionTags(
  traitName: string | null,
  traitDescription: string | null,
  isEffectContainer?: boolean,
  traitEffects?: import('../data/petCatalog').TraitEffectEntry[],
  bloodlineType?: string | null,
  ballLabel?: string | null,
): Set<Tag> {
  if (!traitName) return new Set<Tag>();

  // 容器特性：按实际配置的效果条目推导标签（对齐 Android containerTraitTags）
  if (isEffectContainer && traitEffects && traitEffects.length > 0) {
    // "契约的形状"：按 ballLabel 精确选一条效果（不聚合全部 15 条）
    if (traitName === BALL_TYPE_TRAIT_NAME) {
      const eff = findEffectForBallLabel(traitEffects, ballLabel);
      return eff ? containerEffectTags(eff) : new Set<Tag>(); // 未指定/未匹配，无效果
    }
    // "稀兽花宝"：按 bloodlineType 选择效果
    if (traitName === '稀兽花宝' && bloodlineType) {
      const label = XISHOUHUABAO_LABELS[bloodlineType];
      if (label) {
        const eff = traitEffects.find((e) => e.label === label);
        if (eff) return containerEffectTags(eff);
      }
      return new Set<Tag>();
    }
    // 其他容器特性：聚合所有效果
    const allTags = new Set<Tag>();
    for (const eff of traitEffects) {
      containerEffectTags(eff).forEach((t) => allTags.add(t));
    }
    return allTags;
  }

  // 普通特性：关键词匹配
  const haystack = `${traitName}${traitDescription ?? ''}`.toLowerCase();
  const tags = new Set<Tag>();
  for (const rule of KEYWORD_RULES) {
    if (rule.requireAll) {
      if (rule.keywords.every((kw) => haystack.includes(kw.toLowerCase()))) tags.add(rule.tag);
    } else {
      if (rule.keywords.some((kw) => haystack.includes(kw.toLowerCase()))) tags.add(rule.tag);
    }
  }
  // 特性提供的 buff 按"状态附加"处理
  if (tags.has('buff')) tags.add('buffFromStatus');
  return tags;
}

// ──────────────────────────────────────────────
// 攻向
// ──────────────────────────────────────────────

export function attackDirectionOf(skills: SkillEntry[]): AttackDirectionKey {
  let phys = 0;
  let mag = 0;
  for (const s of skills) {
    if (s.category === 'physical') phys++;
    else if (s.category === 'magical') mag++;
  }
  if (phys > 0 && mag > 0) return 'mixed';
  if (phys > 0) return 'physical';
  if (mag > 0) return 'magical';
  return 'none';
}

// ──────────────────────────────────────────────
// 主定位打分
// ──────────────────────────────────────────────

/** 主定位分数展示阈值（< 此值不进入 top2） */
const POSITION_SCORE_THRESHOLD = 0.3;

/** 终端硬匹配物种名单（对齐 Flutter _kCarrySpeciesNames） */
const CARRY_SPECIES_NAMES = new Set([
  '恶魔狼', '烈火守护', '彩蝶鲨', '月牙雪熊', '花魁蜂后', '海豹船长', '波多西',
  '棋绮后', '仪式巨像', '饮雪狂兽', '厉毒修萝', '寒音蛇', '夜枭',
]);

/** 上 buff 所需特性名（增益技能 + 其中之一，方为起点/辅助的 buff 通道） */
const BUFF_TRAIT_NAMES = new Set(['击鼓传花', '洁癖']);

/** 定位分析输入（当前形态 + 已选技能） */
export interface PositionPetInput {
  /** 物种名（终端名单/春花兔匹配） */
  petName: string;
  /** 当前形态种族值 */
  baseStats: BaseStats;
  /** 当前形态属性 */
  types: string[];
  /** 已选有效技能 */
  skills: SkillEntry[];
  /** 当前形态特性 */
  traitName: string | null;
  traitDescription: string | null;
  /** 特性是否为容器特性（按配置选择生效效果） */
  isEffectContainer?: boolean;
  /** 容器特性的效果条目列表 */
  traitEffects?: import('../data/petCatalog').TraitEffectEntry[];
  /** 血脉类型（稀兽花宝容器特性用，英文枚举如 'fire' / 'water'） */
  bloodlineType?: string | null;
  /**
   * 咕噜球显示名（「契约的形状」容器特性用，如 '普通球'）。
   * 由调用方经 i18n 解析后传入——核心层不硬编码球名中文，且便于与 nrc 原文标签归一匹配。
   */
  ballLabel?: string | null;
}

/** 单只精灵定位结果 */
export interface PetPositionResult {
  topPositions: PetPositionKey[];
  teamRole: TeamRoleKey | null;
  extensions: ExtensionTagKey[];
  hasMarkClear: boolean;
  attackDirection: AttackDirectionKey;
  scoreDetails: Record<PetPositionKey, number>;
}

function hasNamedTrait(input: PositionPetInput, names: Set<string>): boolean {
  return input.traitName != null && names.has(input.traitName);
}

function hasBuffWithTrait(input: PositionPetInput, tags: Set<Tag>): boolean {
  return tags.has('buff') && hasNamedTrait(input, BUFF_TRAIT_NAMES);
}

/** 携带应对状态技能（CounterType.counterStatus，非应对防御）——对齐 Flutter _hasCounterStatus / Android hasCounterStatus */
function hasCounterStatus(input: PositionPetInput): boolean {
  return input.skills.some((s) => s.counterType === 'counterStatus');
}

/**
 * 起点布尔判定（ADR-015）：信号之间为 OR 关系，高攻门槛非硬门槛（用户确认 2026-08-12）。
 * - 高攻种族值（物攻/魔攻较高者 ≥ 种群基准 offenseP70）
 * - 携带应对状态技能
 * - 上印记（正面/负面印记）
 * - 开天气
 * - 上 buff（增益技能 + 击鼓传花/洁癖 特性）
 */
function isStarter(input: PositionPetInput, tags: Set<Tag>, pop: PopulationStats): boolean {
  const highAttack = offenseScore(pop, input.baseStats) >= 1.0;
  const mark = tags.has('markApplyPositive') || tags.has('markApplyNegative');
  return (
    highAttack ||
    hasCounterStatus(input) ||
    mark ||
    tags.has('weather') ||
    hasBuffWithTrait(input, tags)
  );
}

function isCarry(input: PositionPetInput): boolean {
  return CARRY_SPECIES_NAMES.has(input.petName);
}

function isSupport(input: PositionPetInput, tags: Set<Tag>): boolean {
  const hasBuff = tags.has('buff');
  const buffWithDrumSkill = hasBuff && input.skills.some((s) => s.name === '击鼓传花');
  const buffWithCleanTrait = hasBuff && input.traitName === '洁癖';
  const hasEnergyRestore = input.skills.some((s) => s.name === '加大功率');
  return buffWithDrumSkill || buffWithCleanTrait || input.petName === '春花兔' || hasEnergyRestore;
}

function scorePositions(
  input: PositionPetInput,
  tags: Set<Tag>,
  pop: PopulationStats,
): Record<PetPositionKey, number> {
  const stats = input.baseStats;
  const scores: Record<PetPositionKey, number> = {
    starter: isStarter(input, tags, pop) ? 1.0 : 0.0,
    carry: isCarry(input) ? 1.0 : 0.0,
    support: isSupport(input, tags) ? 1.0 : 0.0,
    interceptor:
      0.4 * (tags.has('statClear') ? 1.0 : 0.0) +
      0.3 * (tags.has('defense') ? 1.0 : 0.0) +
      0.3 * bulkScore(pop, stats),
    transit:
      0.7 * (tags.has('switchOut') ? 1.0 : 0.0) +
      0.3 * (tags.has('priority') ? 1.0 : 0.0),
  };
  return scores;
}

function topPositions(scores: Record<PetPositionKey, number>): PetPositionKey[] {
  const keys = Object.keys(PET_POSITION_LABELS) as PetPositionKey[];
  keys.sort((a, b) => scores[b] - scores[a]);
  return keys.filter((k) => scores[k] >= POSITION_SCORE_THRESHOLD).slice(0, 2);
}

// ──────────────────────────────────────────────
// 扩展标签
// ──────────────────────────────────────────────

function hasHighPowerPriority(input: PositionPetInput, pop: PopulationStats): boolean {
  for (const skill of input.skills) {
    if (skill.priority <= 0) continue;
    if (!isAttackCategory(skill.category)) continue;
    if (skill.power != null && skill.power >= pop.powerP70) return true;
  }
  return false;
}

function extensionTags(input: PositionPetInput, tags: Set<Tag>, pop: PopulationStats): ExtensionTagKey[] {
  const ext: ExtensionTagKey[] = [];
  const stats = input.baseStats;
  if (
    tags.has('controlStatus') || tags.has('controlSpeed') || tags.has('spiker') ||
    tags.has('trap') || tags.has('markApplyNegative') || tags.has('controlEnergy')
  ) ext.push('control');
  if (speedScore(pop, stats.speed) > 0.8 && hasHighPowerPriority(input, pop)) ext.push('sweeper');
  if (tags.has('setupSlow')) ext.push('slowSetup');
  if (tags.has('spiker')) ext.push('spiker');
  if (tags.has('buff') && bulkScore(pop, stats) > 0.7) ext.push('staller');
  if (tags.has('trap')) ext.push('trapper');
  // 打断：携带 isInterrupt==true 的打断技能（对齐 Flutter pet_position_analyzer）
  if (tags.has('interrupt')) ext.push('interrupter');
  return ext;
}

// ──────────────────────────────────────────────
// 联攻 / 联防（需队伍上下文 + 克制表）
// ──────────────────────────────────────────────

function multiplierOf(chart: TypeChart, atk: string, def: string): number {
  return chart[atk]?.[def] ?? 1;
}

/** 单只精灵能 2x 克制的防守属性集合 */
function petSuperEffectiveTypes(chart: TypeChart, input: PositionPetInput): Set<string> {
  const se = new Set<string>();
  for (const skill of input.skills) {
    if (!isAttackCategory(skill.category)) continue;
    for (const def of ALL_TYPES) {
      if (multiplierOf(chart, skill.type, def) >= 2.0 - 0.001) se.add(def);
    }
  }
  return se;
}

/** 单只精灵抵抗（复合倍率 ≤0.5x）的攻击属性集合。
 *
 * 双属性口径 = 引擎复合公式（[multiplierAgainst]，DBT-ENGINE-011）：一克一抗 = 1.0
 * 自然抵消，**不算抵抗**（旧「任一被抵抗即算」已废弃，与 teamResistanceCounts 同口径）。 */
function petResistedTypes(chart: TypeChart, input: PositionPetInput): Set<string> {
  const resisted = new Set<string>();
  for (const atk of ALL_TYPES) {
    if (multiplierAgainst(chart, atk, input.types) <= 0.5 + 0.001) resisted.add(atk);
  }
  return resisted;
}

function offenseIncrement(chart: TypeChart, input: PositionPetInput, terminal: PositionPetInput | null): number {
  const terminalSe = terminal ? petSuperEffectiveTypes(chart, terminal) : new Set<string>();
  const mine = petSuperEffectiveTypes(chart, input);
  let count = 0;
  mine.forEach((t) => { if (!terminalSe.has(t)) count++; });
  return count;
}

function defenseIncrement(chart: TypeChart, input: PositionPetInput, interceptor: PositionPetInput | null): number {
  const interceptorResist = interceptor ? petResistedTypes(chart, interceptor) : new Set<string>();
  const mine = petResistedTypes(chart, input);
  let count = 0;
  mine.forEach((t) => { if (!interceptorResist.has(t)) count++; });
  return count;
}

/** 单只精灵聚合标签（技能 + 特性并集） */
function aggregateTags(input: PositionPetInput): Set<Tag> {
  const tags = new Set<Tag>();
  for (const s of input.skills) {
    skillFunctionTags(s).forEach((t) => tags.add(t));
  }
  traitFunctionTags(
    input.traitName, input.traitDescription,
    input.isEffectContainer, input.traitEffects, input.bloodlineType, input.ballLabel,
  ).forEach((t) => tags.add(t));
  return tags;
}

function resolveTeamRole(
  chart: TypeChart,
  input: PositionPetInput,
  team: PositionPetInput[],
  top: PetPositionKey[],
  pop: PopulationStats,
): TeamRoleKey | null {
  // 找队伍中的终端与拦截（top1）
  let terminal: PositionPetInput | null = null;
  let interceptor: PositionPetInput | null = null;
  for (const m of team) {
    if (m === input) continue;
    const mTags = aggregateTags(m);
    const mScores = scorePositions(m, mTags, pop);
    const mTop = topPositions(mScores);
    if (mTop.length > 0) {
      if (mTop[0] === 'carry') terminal ??= m;
      if (mTop[0] === 'interceptor') interceptor ??= m;
    }
  }

  const isTerminal = top.length > 0 && top[0] === 'carry';
  const isInterceptor = top.length > 0 && top[0] === 'interceptor';

  // 1. 联攻：非终端 + 克制属性增量 > 0
  if (!isTerminal && offenseIncrement(chart, input, terminal) > 0) return 'jointOffense';
  // 2. 联防：非拦截 + 抵抗属性增量 > 0
  if (!isInterceptor && defenseIncrement(chart, input, interceptor) > 0) return 'jointDefense';

  // 3. 吸血归类（兜底）：攻向精灵吸血 → 联攻；防向 → 联防
  const buildTags = aggregateTags(input);
  if (buildTags.has('lifeSteal')) {
    const direction = attackDirectionOf(input.skills);
    if (direction !== 'none') return 'jointOffense';
    if (buildTags.has('defense') || direction === 'none') return 'jointDefense';
  }

  // 4. 增益来源归类
  if (buildTags.has('buffFromStatus')) return 'jointOffense';
  if (buildTags.has('buffFromDefense')) {
    const direction = attackDirectionOf(input.skills);
    return direction !== 'none' ? 'jointOffense' : 'jointDefense';
  }
  return null;
}

// ──────────────────────────────────────────────
// 公开 API
// ──────────────────────────────────────────────

/** 全属性枚举（引擎 18 系口径，对齐 damage_core ElementType / public/data/types.json——
 *  2026-09-15 修正：原 psychic/rock/steel/fairy 为过时命名，真实数据口径为
 *  light/cute/machine/phantom，与 ADR-040 team-advisor 引擎契约一致） */
export const ALL_TYPES = [
  'normal', 'grass', 'fire', 'water', 'light', 'ground', 'ice', 'dragon',
  'electric', 'poison', 'bug', 'fighting', 'flying', 'cute', 'ghost', 'dark',
  'machine', 'phantom',
];

/** 分析单只精灵定位（team 传入队伍全部成员用于联攻联防判定；pop 缺省用同源常量） */
export function analyzePetPosition(
  input: PositionPetInput,
  chart: TypeChart,
  team: PositionPetInput[] = [],
  pop: PopulationStats = PET_POPULATION_STATS,
): PetPositionResult {
  const tags = aggregateTags(input);
  const scores = scorePositions(input, tags, pop);
  const top = topPositions(scores);
  const extensions = extensionTags(input, tags, pop);
  const hasMarkClear = tags.has('markClear');
  let teamRole: TeamRoleKey | null = null;
  if (team.length > 1) {
    teamRole = resolveTeamRole(chart, input, team, top, pop);
  }
  return {
    topPositions: top,
    teamRole,
    extensions,
    hasMarkClear,
    attackDirection: attackDirectionOf(input.skills),
    scoreDetails: scores,
  };
}

/** 队伍级定位聚合（阵容分析卡片「精灵定位」板块） */
export interface TeamPositionSummary {
  positionCounts: Record<PetPositionKey, number>;
  teamRoleCounts: Record<TeamRoleKey, number>;
  extensionCounts: Record<ExtensionTagKey, number>;
  markClearCount: number;
  attackDirectionCounts: Record<AttackDirectionKey, number>;
}

export function analyzeTeamPositions(
  members: PositionPetInput[],
  chart: TypeChart,
  pop: PopulationStats = PET_POPULATION_STATS,
): TeamPositionSummary {
  const positionCounts: Record<PetPositionKey, number> = { starter: 0, carry: 0, interceptor: 0, transit: 0, support: 0 };
  const teamRoleCounts: Record<TeamRoleKey, number> = { jointOffense: 0, jointDefense: 0 };
  const extensionCounts: Record<ExtensionTagKey, number> = {
    control: 0, sweeper: 0, slowSetup: 0, spiker: 0, staller: 0, trapper: 0, interrupter: 0,
  };
  const attackDirectionCounts: Record<AttackDirectionKey, number> = { physical: 0, magical: 0, mixed: 0, none: 0 };
  let markClearCount = 0;

  for (const member of members) {
    const r = analyzePetPosition(member, chart, members, pop);
    for (const p of r.topPositions) positionCounts[p] += 1;
    if (r.teamRole) teamRoleCounts[r.teamRole] += 1;
    for (const e of r.extensions) extensionCounts[e] += 1;
    if (r.hasMarkClear) markClearCount += 1;
    attackDirectionCounts[r.attackDirection] += 1;
  }
  return { positionCounts, teamRoleCounts, extensionCounts, markClearCount, attackDirectionCounts };
}
