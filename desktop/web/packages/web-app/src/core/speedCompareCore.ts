/**
 * 速度对比内核（速度线定位 + 两两对比）纯函数
 *
 * 需求（2026-09-13 用户确认口径）：
 * - 搜索某精灵后，在「满速速度线」上呈现其位置（视觉呈现 + 名次 + 超速/被超速数量）。
 * - 定位浮窗内可调：性格三档（加速 / 中性 / 减速，默认加速）+ 速度个体（用户视角 0/7/8/9/10，默认 10，
 *   0 = 未加个体）+ 速度加成（固定值与百分比**各自独立可填、同时生效**，步进 10，允许负值，
 *   范围 -999~999，默认 0），改动实时反映到速度线上的实际位置，并自动滚动定位到该速度段。
 * - 两两对比：两只精灵各自配置性格 + 个体 + 加成，判定谁更快、差多少。
 *
 * 口径（对齐既有实现，禁止另起炉灶）：
 * - 公式复用 damageCore.calculatePetStats（与阵容编辑 / 伤害计算器 / 速度线排行同源）。
 * - 「满速」参照口径 = 性格加速（速度 +20%）+ 速度个体 60（用户视角 10），与 speedRanking 一致。
 * - 个体「用户视角 ×6」= 内部值（0→0 / 7→42 / 8→48 / 9→54 / 10→60），对齐 IvEditor OPTIONS。
 * - 性格档位三档与 speedLineCore.ALL_NATURES 语义一致（+20% / 0 / -10%）。
 * - 速度加成是**用户自填的推演参数**（推演增 / 减益后的速度线位置），**不是游戏规则值** ——
 *   故以数据层纯函数实现、**不经 Rust Core 引擎**，属 L1-018 的有意例外（2026-09-13 用户确认）。
 * - 叠加顺序：**先算配置速度（性格 + 个体），再叠加加成**；满速参照轴恒不含加成（保持对比基准稳定）。
 * - 加成合成 = **先固定值、再百分比**：`(配置速度 + 固定值) × (1 + 百分比 / 100)`；
 *   百分比基准 = 「加完固定值之后的速度」（对齐既有特性 multiplier 口径，见 traitSpeedBonusPreview）。
 *
 * ✅ 符合 L1-001（纯逻辑层，无 UI/平台依赖）、L1-003（计算下沉数据层）、L2-004（可独立单测）
 */
import type { FeatureKey, PetFamily, PetFormEntry } from '../data/petCatalog';
import { buildSpeedRanking, type SpeedTier } from '../data/speedRanking';
import { calculatePetStats, neutralNature, type NatureModifier, type Stats } from '../wasm/damageCore';
import { aliasesForPet } from '../data/petAliasStore';
import { filterItemsWithAlias, parseKeywords } from './search/searchCore';

// ── 档位常量 ──

/** 性格档位（三档：加速 / 中性 / 减速） */
export type SpeedNatureLevel = 'up' | 'neutral' | 'down';

/** 性格档位选项（labelKey 复用 speed_line_nature_up/neutral/down，与速度线语境一致） */
export const SPEED_NATURE_LEVELS: Array<{ level: SpeedNatureLevel; labelKey: string }> = [
  { level: 'up', labelKey: 'speed_line_nature_up' },
  { level: 'neutral', labelKey: 'speed_line_nature_neutral' },
  { level: 'down', labelKey: 'speed_line_nature_down' },
];

/**
 * 速度线专用个体档位（用户视角；内部存储 ×6）。
 * 含 `0`（未加个体，内部值 0）—— 速度线语境下「不加个体」是常见推演场景（2026-09-13 用户需求）。
 * ⚠️ 与 GameConstants.IV_USER_OPTIONS / IvEditor OPTIONS（阵容编辑用，7/8/9/10）**不同**，勿混用。
 */
export const SPEED_IV_OPTIONS = [0, 7, 8, 9, 10] as const;

/** 默认性格档位：加速（用户确认） */
export const DEFAULT_SPEED_NATURE: SpeedNatureLevel = 'up';
/** 默认速度个体：10（满，用户确认） */
export const DEFAULT_SPEED_IV = 10;

/** 相邻名单展示上限（速度最接近的更快 / 更慢形态各取前 N 条） */
const NEIGHBOR_LIMIT = 6;

// ── 配置速度计算 ──

/** 性格档位 → 仅速度项的性格修正（up = 速度 +20%；down = 速度 -10%；neutral = 无修正） */
function natureModifierOf(level: SpeedNatureLevel): NatureModifier {
  if (level === 'up') return { increased: 'speed', decreased: null };
  if (level === 'down') return { increased: null, decreased: 'speed' };
  return neutralNature();
}

/** 仅速度项设个体、其余为 0（速度线口径：非速度项不加点；速度不影响其他项） */
function speedOnlyIvs(ivUserView: number): Stats {
  return { hp: 0, attack: 0, magicAttack: 0, defense: 0, magicDefense: 0, speed: ivUserView * 6 };
}

/**
 * 按「性格档位 + 速度个体」计算形态实际速度值（**不含**速度加成）。
 * [ivUserView] 为用户视角个体（0/7/8/9/10，0 = 未加个体），内部乘 6 后交给同一公式。
 */
export function computeConfiguredSpeed(
  baseStats: Stats,
  natureLevel: SpeedNatureLevel,
  ivUserView: number,
): number {
  return calculatePetStats(baseStats, speedOnlyIvs(ivUserView), natureModifierOf(natureLevel)).speed;
}

// ── 速度加成（用户推演参数，非游戏规则值） ──

/**
 * 速度加成输入（**固定值与百分比相互独立、可同时生效**；允许负值，用于推演减益场景）。
 *
 * - `flat`：固定值加成（直接加到配置速度上）
 * - `percent`：百分比加成（以「先加固定值后的速度」为基准，`10` 表示 +10%）
 */
export interface SpeedBonus {
  /** 固定值加成（直接加值） */
  flat: number;
  /** 百分比数值（如 10 表示 +10%） */
  percent: number;
}

/** 速度加成字段键（固定值 / 百分比，供 UI 两个独立输入框复用同一套解析 / 步进逻辑） */
export type SpeedBonusField = 'flat' | 'percent';

/** 速度加成步进（用户确认：10 为一个单位，+/- 按钮每次进退 10） */
export const SPEED_BONUS_STEP = 10;
/** 速度加成合法下界（允许负值） */
export const SPEED_BONUS_MIN = -999;
/** 速度加成合法上界 */
export const SPEED_BONUS_MAX = 999;

/** 默认速度加成：固定值 0 且百分比 0（无加成） */
export const DEFAULT_SPEED_BONUS: SpeedBonus = { flat: 0, percent: 0 };

/** 输入合法性正则：可选正负号 + 纯整数 + 可选 `%` 后缀（扁平化后判断范围） */
const SPEED_BONUS_INPUT_PATTERN = /^[+-]?\d+%?$/;

/** 数值是否落在合法范围（`[-999, 999]` 且为有限整数） */
export function isValidSpeedBonusValue(value: number): boolean {
  return Number.isInteger(value) && value >= SPEED_BONUS_MIN && value <= SPEED_BONUS_MAX;
}

/**
 * 解析速度加成输入文本。
 * 返回数值 = 合法（允许 `+/-` 前缀与 `%` 后缀）；返回 `null` = 不合法（空串 / 非数字 / 超范围）。
 * UI 据此给「轻提示」并**沿用上一次合法值**（不把非法值接入速度计算）。
 */
export function parseSpeedBonusValue(raw: string): number | null {
  const text = raw.trim();
  if (!SPEED_BONUS_INPUT_PATTERN.test(text)) return null;
  const numeric = Number(text.endsWith('%') ? text.slice(0, -1) : text);
  return isValidSpeedBonusValue(numeric) ? numeric : null;
}

/** 步进速度加成值（+/- 按钮用），结果夹取到合法范围内 */
export function stepSpeedBonus(value: number, delta: number): number {
  return Math.min(SPEED_BONUS_MAX, Math.max(SPEED_BONUS_MIN, value + delta));
}

/**
 * 在「当前配置速度」之上叠加用户输入的速度加成，得到推演最终速度。
 *
 * 口径（2026-09-13 用户确认）：
 * - 叠加顺序：**先算配置速度（性格 + 个体），再叠加加成**；满速参照轴 / 对比基准不变。
 * - 固定值与百分比**同时生效**（非二选一）：`round((base + flat) × (1 + percent / 100))`
 *   —— 先加固定值，再按百分比放大。示例：配置 200 + 固定 20 + 百分比 10% → 242。
 *
 * ⚠️ 本函数实现的是**用户推演参数**的合成，**非游戏规则值**，故不经 Rust Core / UniFFI / WASM
 * 契约（L1-018 的有意例外，见文件头注释）。
 */
export function applySpeedBonus(configuredSpeed: number, bonus: SpeedBonus): number {
  return Math.round((configuredSpeed + bonus.flat) * (1 + bonus.percent / 100));
}

// ── 满速参照轴与定位 ──

/** 满速参照轴上的单个形态点位（速度降序排列） */
export interface SpeedReferencePoint {
  family: PetFamily;
  form: PetFormEntry;
  /** 满速基准值（性格加速 + 速度个体 60），与速度线排行口径一致 */
  fullSpeed: number;
}

/** 速度线定位结果（被定位精灵相对满速参照轴的位置） */
export interface SpeedLocation {
  /** 被定位精灵的配置速度 */
  speed: number;
  /** 参照轴形态总数 */
  total: number;
  /** 被我方超速（速度严格低于我方）的形态数 */
  outspeedCount: number;
  /** 超速我方（速度严格高于我方）的形态数 */
  outspeededByCount: number;
  /** 与我方同速的形态数 */
  sameSpeedCount: number;
  /** 速度降序名次（并列同速取并列首名 = outspeededByCount + 1） */
  rank: number;
  /** 超越百分比（0-100，越高越快） */
  percentile: number;
  /** 速度轴标尺下界（含两端留白） */
  scaleMin: number;
  /** 速度轴标尺上界（含两端留白） */
  scaleMax: number;
  /** 最接近且快于我方的形态（被其超速；从近到远，最多 6 条） */
  justFaster: SpeedReferencePoint[];
  /** 最接近且慢于我方的形态（被我方超速；从近到远，最多 6 条） */
  justSlower: SpeedReferencePoint[];
}

/**
 * 计算「配置速度」在满速参照轴上的位置。
 * [reference] 必须为满速降序参照轴（由页面按当前筛选条件构建，buildSpeedRanking 已保证降序）。
 *
 * 实现要点：参照轴降序，故「更快」段在「同速」段之前、「更慢」段在其后 ——
 * 只需一次线性扫描定位分界点，再按邻接切片取「最接近」的相邻形态
 * （早前版本用前向累积会把最快的形态当成最接近的更快的形态，方向错误）。
 */
export function locateOnSpeedLine(reference: SpeedReferencePoint[], speed: number): SpeedLocation {
  const total = reference.length;
  // 标尺极值：含被定位速度本身（我方可能快于/慢于全部参照形态）
  let lo = speed;
  let hi = speed;

  // ① 跳过「严格更快」段（降序：这一段位于数组头部，首个更快形态即全局最快）
  let i = 0;
  while (i < total && reference[i].fullSpeed > speed) i++;
  const outspeededByCount = i;
  if (i > 0) hi = reference[0].fullSpeed;

  // ② 跳过「同速」段
  let j = i;
  while (j < total && reference[j].fullSpeed === speed) j++;
  const sameSpeedCount = j - i;

  // ③ 剩余即「严格更慢」段（降序尾部最小，直接取下界）
  const outspeedCount = total - j;
  if (outspeedCount > 0) lo = reference[total - 1].fullSpeed;

  const rank = outspeededByCount + 1;
  const percentile = total > 0 ? Math.round((outspeedCount / total) * 100) : 0;
  // 两端各留 5% 余量（最小 1，防止极端同速参照轴塌缩为零宽轴）
  const pad = Math.max(1, Math.round((hi - lo) * 0.05));

  return {
    speed,
    total,
    outspeedCount,
    outspeededByCount,
    sameSpeedCount,
    rank,
    percentile,
    scaleMin: lo - pad,
    scaleMax: hi + pad,
    // 邻接切片：更快段取紧邻我方的一段并反转（近 → 远），更慢段取紧随其后的一段（本身即近 → 远）
    justFaster: reference.slice(Math.max(0, i - NEIGHBOR_LIMIT), i).reverse(),
    justSlower: reference.slice(j, j + NEIGHBOR_LIMIT),
  };
}

// ── 参照轴与命中形态的构建（复用速度线数据层口径） ──

/** 定位 / 检索所用的筛选口径（与速度线页筛选一致；**不含搜索关键字**） */
export interface SpeedScopeOptions {
  /** 属性筛选（形态级：主/副属性任一命中） */
  type?: string | null;
  /** 特征筛选键（与速度线页同一 FeatureKey） */
  feature?: FeatureKey;
  /** 查看模式：是否叠加特性速度加成（仅决定命中形态集合的展开，满速基准恒为「加速 + 速度个体 10」） */
  traitBonus?: boolean;
}

/** 浮窗形态瓦片行容量上限（防宽泛搜索词命中海量形态时浮窗 DOM 抖动） */
const MATCH_LIMIT = 24;

/**
 * 构建「满速参照轴」：当前属性 / 特征 / 查看模式筛选下的全部形态，各取满速值（性格加速 + 速度个体 10），
 * 速度降序排列（与速度线排行严格同序 —— locateOnSpeedLine 依赖降序前提）。
 *
 * 刻意**不受搜索关键字约束**：被搜索的精灵是「被定位的对象」而非参照范围的一部分；
 * 若把搜索词也算进参照，则搜索任何精灵都只会得到「第 1 名 / 共 1 只」，定位失去意义（2026-09-13 需求）。
 */
export function buildSpeedReference(families: PetFamily[], options: SpeedScopeOptions = {}): SpeedReferencePoint[] {
  const tiers = buildSpeedRanking(families, {
    type: options.type ?? null,
    feature: options.feature,
    traitBonus: options.traitBonus === true,
  });
  const seen = new Set<number>();
  const out: SpeedReferencePoint[] = [];
  // 区间由高到低、组内速度降序 → 顺序展平即得降序参照轴
  for (const tier of tiers) {
    for (const group of tier.groups) {
      for (const entry of group.entries) {
        // 特性加成模式下同一形态会展开多条，按形态去重（照轴只关心形态本身）
        if (seen.has(entry.form.formId)) continue;
        seen.add(entry.form.formId);
        // baseSpeed = 性格加速 + 速度个体 60 的满速值（与 speedRanking 排行口径同源）
        out.push({ family: entry.family, form: entry.form, fullSpeed: entry.baseSpeed });
      }
    }
  }
  return out;
}

/**
 * 收集某次搜索命中的形态（族 × 形态，去重，保持速度降序），供定位浮窗的形态瓦片行使用。
 * 口径 = 「页面上这次搜索展示了哪些形态」（同受属性 / 特征 / 查看模式约束）。
 */
export function collectFormMatches(
  families: PetFamily[],
  search: string,
  options: SpeedScopeOptions = {},
): PetFormMatch[] {
  const q = search.trim();
  if (!q) return [];
  const tiers = buildSpeedRanking(families, {
    search: q,
    type: options.type ?? null,
    feature: options.feature,
    traitBonus: options.traitBonus === true,
  });
  const seen = new Set<number>();
  const out: PetFormMatch[] = [];
  for (const tier of tiers) {
    for (const group of tier.groups) {
      for (const entry of group.entries) {
        if (seen.has(entry.form.formId)) continue;
        seen.add(entry.form.formId);
        out.push({ family: entry.family, form: entry.form });
        if (out.length >= MATCH_LIMIT) return out;
      }
    }
  }
  return out;
}

// ── 定位标记在速度线列表中的落位 ──

/** 页面定位标记所需的定位信息（浮窗上报：当前定位形态 + 其配置速度） */
export interface SpeedPositionInfo {
  family: PetFamily;
  form: PetFormEntry;
  /** 当前配置速度（性格档位 + 速度个体算得，非满速） */
  speed: number;
}

/** 定位标记在分级列表中的落位（页面「全量速度线 + 定位标记」用） */
export interface SpeedMarkerSlot {
  /** 目标区间下标（`tiers` 数组下标，顺序 = TIER_LEVELS 由高到低） */
  tierIndex: number;
  /** 该区间 `groups` 数组中的插入下标（= 区间分组数表示追加到区间末尾） */
  groupIndex: number;
}

/**
 * 求「配置速度」在分级列表中的插入落位：标记插在首个「分组速度 ≤ 配置速度」的分组之前
 * （同速时位于该速段首位）；若所有分组都快于配置速度（我方最慢），落在最后一个非空区间末尾。
 *
 * 与 `locateOnSpeedLine` 的分工：后者给名次 / 百分位（基于满速参照轴），本函数只给**列表插入点**
 * （基于页面实际渲染的分组速度，特性加成模式下即含加成的展示速度），供页面直插标记行。
 * 返回 null = 列表无任何分组（空结果），此时页面不渲染标记。
 *
 * @param inverted 颠倒速度视图（传 `invertSpeedTiers` 产出的升序 `tiers`）：比较方向随之镜像，
 *   插在首个「分组速度 ≥ 配置速度」的分组之前；比全部都慢 → 落在首个非空区间首位，
 *   比全部都快 → 落在最后一个非空区间末尾（两端兜底与原降序视图对称）。
 */
export function locateMarkerSlot(
  tiers: SpeedTier[],
  speed: number,
  inverted = false,
): SpeedMarkerSlot | null {
  let lastContentTier = -1;
  for (let ti = 0; ti < tiers.length; ti++) {
    const groups = tiers[ti].groups;
    if (groups.length === 0) continue;
    lastContentTier = ti;
    for (let gi = 0; gi < groups.length; gi++) {
      const hit = inverted ? groups[gi].speed >= speed : groups[gi].speed <= speed;
      if (hit) return { tierIndex: ti, groupIndex: gi };
    }
  }
  if (lastContentTier < 0) return null;
  return { tierIndex: lastContentTier, groupIndex: tiers[lastContentTier].groups.length };
}

// ── 两两对比 ──

/** 对比任意一侧的输入（形态 + 性格档位 + 速度个体 + 速度加成） */
export interface SpeedSideInput {
  family: PetFamily;
  form: PetFormEntry;
  natureLevel: SpeedNatureLevel;
  ivUserView: number;
  /** 速度加成（用户推演参数，默认 [DEFAULT_SPEED_BONUS]） */
  bonus: SpeedBonus;
}

/** 对比任意一侧的解析结果（含算得的速度值） */
export interface SpeedSideResult extends SpeedSideInput {
  /** 配置速度（性格 + 个体）叠加加成后的推演最终速度 */
  speed: number;
}

/** 两两对比结果 */
export interface SpeedCompareResult {
  a: SpeedSideResult;
  b: SpeedSideResult;
  /** 双方速度差的绝对值 */
  diff: number;
  /** 更快的一方（'a' / 'b'；同速为 'tie'） */
  faster: 'a' | 'b' | 'tie';
}

/** 解析单侧速度值（配置速度 = 性格 + 个体；最终速度 = 配置速度叠加加成） */
export function resolveSpeedSide(input: SpeedSideInput): SpeedSideResult {
  const configured = computeConfiguredSpeed(input.form.baseStats, input.natureLevel, input.ivUserView);
  return { ...input, speed: applySpeedBonus(configured, input.bonus) };
}

/** 两两对比：计算双方速度并判定谁更快（同速返回 tie） */
export function compareSpeedSides(a: SpeedSideInput, b: SpeedSideInput): SpeedCompareResult {
  const sideA = resolveSpeedSide(a);
  const sideB = resolveSpeedSide(b);
  const diff = Math.abs(sideA.speed - sideB.speed);
  const faster: SpeedCompareResult['faster'] =
    sideA.speed === sideB.speed ? 'tie' : sideA.speed > sideB.speed ? 'a' : 'b';
  return { a: sideA, b: sideB, diff, faster };
}

// ── 精灵搜索（对比弹窗选精灵用） ──

/** 搜索命中的形态（家族 + 形态），供 UI 选择 */
export interface PetFormMatch {
  family: PetFamily;
  form: PetFormEntry;
}

/**
 * 按关键字搜索形态（家族名 / 精灵名 / 形态名；口径 = 统一搜索核心 ADR-121：
 * 归一化 + 拼音 + 多词 AND→OR，命中保家族/形态原序）。
 * ADR-129：主字段零命中时用社区俗称兜底（`filterItemsWithAlias` 二轮制，俗称按形态查）。
 * 仅做防御性过滤（种族值 > 0），不受页面筛选条件约束（对比弹窗独立检索）。
 * 注：空查询返回**空结果**（对比弹窗语义：未输入不列候选），故显式提前返回。
 */
export function searchPetForms(families: PetFamily[], query: string, limit = 12): PetFormMatch[] {
  if (parseKeywords(query).length === 0) return [];
  const candidates: PetFormMatch[] = [];
  for (const family of families) {
    for (const form of family.forms) {
      const s = form.baseStats;
      if (s.hp <= 0 || s.attack <= 0 || s.magicAttack <= 0 || s.defense <= 0 || s.magicDefense <= 0 || s.speed <= 0) {
        continue;
      }
      candidates.push({ family, form });
    }
  }
  // 统一搜索核心（ADR-121）：字段=家族名/精灵名/形态名，口径与全应用一致；
  // ADR-129：别名只在主字段零命中时参与（命中结果仍按家族/形态原序，limit 截断口径不变）
  return filterItemsWithAlias(
    candidates,
    query,
    (m) => [m.family.name, m.form.petName, m.form.formName],
    (m) => aliasesForPet({ pokedexNo: m.form.pokedexNo, petName: m.form.petName, name: m.family.name }),
  ).slice(0, limit);
}
