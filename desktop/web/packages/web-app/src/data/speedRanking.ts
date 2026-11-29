/**
 * 速度线数据层（分级算法对齐 Flutter speed_tier_classifier / Android SpeedRankingViewModel）
 *
 * 排行单位 = 形态（PetForm，含首领形态 / 变体）：
 * - 根因修复（2026-09-03）：此前只按 family.mainForm 参与排行，属性筛选只看主形态，
 *   首领/变体形态的独立属性（如圣水迪莫=水系）筛选不到、可上榜形态缺失。现遍历家族
 *   全部形态，特征/属性/搜索逐形态判定。
 *
 * 特征语义（用户确认 2026-09-03 三轮细化）：
 * - 首领形态 = 对战内临时进化的形态，**不算常驻最高阶**：
 *   ①不计入「多形态」普通形态计数；②「最高阶」/「不可进化」排除首领；
 *   ③首领形态只经「首领化」筛选项上榜（仅展示首领形态本身）。
 * - 「最高阶」= 同 family_id 普通进化链的常驻顶点（小草虫→草衣虫→花衣蝶链只留花衣蝶）。
 *
 * 分级算法（用户确认 2026-07-26，与参考端一致）：
 * - 按速度分组（同速度形态一组，降序）
 * - 按形态数等分 5 区间（高速/中高速/中速/中低速/低速）：
 *   目标每区 = 总形态数 / 5（向上取整）；同速度不可拆分；高速起填充
 *
 * ✅ 符合 L1-001（纯数据层，无 UI/平台依赖）、L1-003（计算下沉数据层）
 */
import { colors, speedTier } from '@loyshowdown/shared-ui';
import { calculatePetStats, type Stats } from '../wasm/damageCore';
import { isLeaderForm, type PetFamily, type PetFormEntry, type FeatureKey } from './petCatalog';
import { computeBonusSpeed, getTraitSpeedBonuses, type TraitSpeedBonus } from './traitSpeedBonusPreview';
import { markClearTypesForForm, type MarkClearType } from './markClear';
import { filterItemsWithAlias } from '../core/search/searchCore';
import { aliasesForPet } from './petAliasStore';

/** 速度线计算用的性格修正：增益速度 +20%）— 对齐 Flutter _speedNatureModifier（increasedStat: speed） */
const SPEED_NATURE = { increased: 'speed' as const, decreased: null };
/** 速度线计算用的个体值：速度 60（基础加点 10 满值），其余 0 — 对齐 Flutter _speedIvs */
const SPEED_IVS: Stats = { hp: 0, attack: 0, magicAttack: 0, defense: 0, magicDefense: 0, speed: 60 };

/**
 * 计算形态在「性格增益速度 + 个体速度 60」配置下的速度数值 * 对齐 Flutter _computeSpeedRankingStat（calculatePetStats 公式与伤害计算器同步），
 * 修复此前直接取裸速度种族值的口径错误 */
function computeSpeedRankingStat(baseStats: Stats): number {
  return calculatePetStats(baseStats, SPEED_IVS, SPEED_NATURE).speed;
}

/** 速度区间等级  级，从高到低速*/
export type SpeedTierLevel = 'high' | 'midHigh' | 'mid' | 'midLow' | 'low';

/** 速度线条目（一个家族 × 一个形态 × 一个展示场景；特性加成模式下同一形态可能展开多条） */
export interface SpeedEntry {
  /** 所属家族（瓦片点击跳家族详情；头像按 family.name + form 解析） */
  family: PetFamily;
  /** 具体形态（排行单位，含首领/变体形态） */
  form: PetFormEntry;
  /** 特性速度加成（null = 无加成，仅展示基础速度） */
  bonus: TraitSpeedBonus | null;
  /** 展示速度 = 基础速度 + 特性加成 */
  speed: number;
  /** 基础速度（性格+IV 计算值，不含特性加成） */
  baseSpeed: number;
  /** 清印记标记方向集合（命中「清/偷取印记」技能或特性的精灵，UI 叠加可视化符号；空 = 无标记） */
  markClearTypes: Set<MarkClearType>;
}

/** 同速分组（降序） */
export interface SpeedGroup {
  speed: number;
  entries: SpeedEntry[];
}

/** 速度区间（含若干速度分组展示*/
export interface SpeedTier {
  level: SpeedTierLevel;
  label: string;
  groups: SpeedGroup[];
  minSpeed: number;
  maxSpeed: number;
  formCount: number;
}

/**
 * 颠倒速度视图（2026-11-05 用户需求：下赛季「颠倒速度」机制下的速度线倒序展示）。
 *
 * 纯展示变换，**不改分级**：
 * - 档位顺序整体镜像（低速在前、高速在后）；
 * - 每档内同速分组镜像（速度升序）；
 * - 同速分组内条目顺序不变（同速并列，无先后手语义；保持图鉴号升序）。
 *
 * 因分级归属 / 速度范围 / 色阶全部照旧，档位标题（「高速」「低速」）依旧指向同一批形态，
 * 不影响满速参照轴、两两对比、搜索与定位口径（L1-016：只翻转展示序，收敛变化点在数据层）。
 */
export function invertSpeedTiers(tiers: SpeedTier[]): SpeedTier[] {
  return tiers
    .slice()
    .reverse()
    .map((tier) => ({ ...tier, groups: tier.groups.slice().reverse() }));
}

/** 区间定义（高到低） */
export const TIER_LEVELS: Array<{ level: SpeedTierLevel; label: string }> = [
  { level: 'high', label: '高速' },
  { level: 'midHigh', label: '中高速' },
  { level: 'mid', label: '中速' },
  { level: 'midLow', label: '中低速' },
  { level: 'low', label: '低速' },
];

/** 区间颜色（tokens.json v1.7 speedTier 组：红/橙/黄/绿 + low=主色随主题；
 *  此前为本地复制散落，Android low 档 #0A59F7 与本处主色实现漂移，已收敛） */
export const TIER_COLORS: Record<SpeedTierLevel, string> = {
  high: speedTier.high,
  midHigh: speedTier.midHigh,
  mid: speedTier.mid,
  midLow: speedTier.midLow,
  low: colors.primary,
};

/** 构建速度区间选项 */
export interface BuildSpeedRankingOptions {
  /** 搜索关键字（匹配家族名 / 各形态名；空 = 不过滤） */
  search?: string;
  /** 属性筛选（形态级：primaryType / secondaryType 任一命中） */
  type?: string | null;
  /** 特征筛选键（默认最高阶，对齐 Flutter/Android 默认 highestStage） */
  feature?: FeatureKey;
  /** 是否叠加特性速度加成（true 时按加成场景展开为多条，如预警 1层/2层） */
  traitBonus?: boolean;
}

/** 家族内普通形态（非首领）最大进化阶段（loadPetCatalog 已预计算，此处兜底） */
function familyNormalMaxStage(family: PetFamily): number {
  if (family.normalMaxStage != null) return family.normalMaxStage;
  let max = 1;
  for (const form of family.forms) {
    if (isLeaderForm(form)) continue;
    const stage = form.evolutionStage ?? 1;
    if (stage > max) max = stage;
  }
  return max;
}

/**
 * 形态是否匹配特征（2026-09-03 用户确认语义）：
 * - 首领形态 = 对战内临时进化的最终形态，**不计入常驻最高阶**：
 *   ①「最高阶」/「不可进化」只看普通形态；②选「首领化」时仅展示首领形态本身。
 * - highestStage：仅同 family_id 进化链的常驻顶点（isChainFinal）的普通形态参与。
 * - noEvolution：链常驻顶点 且 无普通进化来源（如迪莫只能战斗内首领化 → 仍不可进化）。
 * - multiForm：家族级（非首领形态 default+variant > 1）；命中后全族形态参与。
 * - leaderForm：形态级（仅首领形态）。
 * - any：全部形态参与。
 */
function formMatchesFeature(family: PetFamily, form: PetFormEntry, feature: FeatureKey): boolean {
  switch (feature) {
    case 'any':
      return true;
    case 'highestStage':
      // 最高阶 = 普通进化链常驻顶点形态（排除首领形态）
      return family.isChainFinal === true && !isLeaderForm(form) && (form.evolutionStage ?? 1) === familyNormalMaxStage(family);
    case 'noEvolution':
      // 不可进化 = 链顶点且无普通进化来源（首领形态天然不参与）
      return (
        family.isChainFinal === true &&
        family.normalHasParent !== true &&
        !isLeaderForm(form) &&
        (form.evolutionStage ?? 1) === familyNormalMaxStage(family)
      );
    case 'multiForm':
      // 家族级：非首领形态（default+variant）> 1；首领形态不算「多形态」。
      // 命中后该族全部形态（含其首领形态）参与排行。
      return family.forms.reduce((n, f) => (isLeaderForm(f) ? n : n + 1), 0) > 1;
    case 'branchEvolution': {
      // 家族级：家族内存在一个父形态拥有多个不同子形态（含首领分支，如迪莫 4 首领）
      const childCounts = new Map<number, number>();
      for (const f of family.forms) {
        if (f.evolvesFromId != null) {
          childCounts.set(f.evolvesFromId, (childCounts.get(f.evolvesFromId) ?? 0) + 1);
        }
      }
      return [...childCounts.values()].some((c) => c > 1);
    }
    case 'leaderForm':
      // 形态级：仅首领形态本身（普通形态不混入「首领化」结果）
      return isLeaderForm(form);
  }
}

/** 生成某形态在指定查看模式下的条目列表（基础模式 1 条；特性加成模式按加成场景展开） */
function buildFormEntries(family: PetFamily, form: PetFormEntry, traitBonus: boolean): SpeedEntry[] {
  const baseSpeed = computeSpeedRankingStat(form.baseStats);
  // 清印记标记：对形态一次性判定（技能反查 + 特性判定），命中集合注入每条目（多个加成场景共享同一方向）
  const markClearTypes = markClearTypesForForm(form);
  if (!traitBonus) {
    return [{ family, form, bonus: null, speed: baseSpeed, baseSpeed, markClearTypes }];
  }
  const traitName = form.trait?.name ?? null;
  const bonuses = getTraitSpeedBonuses(traitName);
  if (bonuses.length === 0) {
    // 无特性加成：仅展示基础速度（对齐 Flutter）
    return [{ family, form, bonus: null, speed: baseSpeed, baseSpeed, markClearTypes }];
  }
  // 有特性加成：每个加成场景生成一个条目
  return bonuses.map((bonus) => ({
    family,
    form,
    bonus,
    speed: baseSpeed + computeBonusSpeed(baseSpeed, bonus),
    baseSpeed,
    markClearTypes,
  }));
}

/**
 * 构建速度区间（输入家族列表，返回固定 5 个区间），算法对齐 SpeedTierClassifier.classify。
 *
 * 排行单位 = 形态。特征判定（2026-09-03 用户确认）：
 * - 首领形态仅经「首领化」筛选项上榜；「最高阶」= 普通进化链常驻顶点（排除首领）。
 * - 其余特征（多形态/分支/不可进化/不限）按 petCatalog 预计算链式字段逐形态判定。
 */
export function buildSpeedRanking(
  families: PetFamily[],
  options: BuildSpeedRankingOptions = {},
): SpeedTier[] {
  const feature: FeatureKey = options.feature ?? 'highestStage';
  const traitBonus = options.traitBonus === true;
  const type = options.type ?? null;

  // 1. 逐家族逐形态过滤（特征 / 属性 / 种族值防御）→ 生成候选（保持家族顺序）
  const candidates: Array<{ family: PetFamily; form: PetFormEntry }> = [];
  for (const family of families) {
    for (const form of family.forms) {
      if (!formMatchesFeature(family, form, feature)) continue;
      if (type && form.primaryType !== type && form.secondaryType !== type) continue;
      // 防御：跳过种族值 <= 0 的形态（对齐 Android 防御兜底，避免异常数据拖垮排行）
      const s = form.baseStats;
      if (s.hp <= 0 || s.attack <= 0 || s.magicAttack <= 0 || s.defense <= 0 || s.magicDefense <= 0 || s.speed <= 0) {
        continue;
      }
      candidates.push({ family, form });
    }
  }
  // 统一搜索核心（ADR-121）：字段=家族名/精灵名/形态名，口径与全应用一致
  // （归一化 + 拼音 + 多词 AND→OR；空查询返回原列表 → 不过滤）
  // ADR-129：主字段零命中时用社区俗称兜底（别名只在第二轮参与，按形态查）
  const matched = filterItemsWithAlias(
    candidates,
    options.search ?? '',
    (c) => [c.family.name, c.form.petName, c.form.formName],
    (c) => aliasesForPet({ pokedexNo: c.form.pokedexNo, petName: c.form.petName, name: c.family.name }),
  );

  // 1b. 生成条目（特性加成模式按加成场景展开为多条）
  const entries: SpeedEntry[] = [];
  for (const { family, form } of matched) {
    entries.push(...buildFormEntries(family, form, traitBonus));
  }

  // 2. 排序：速度降序 → 图鉴号升序 → 形态 id 升序（对齐 Android/Flutter）
  entries.sort((a, b) => {
    if (b.speed !== a.speed) return b.speed - a.speed;
    const pokedexCmp = a.form.pokedexNo - b.form.pokedexNo;
    if (pokedexCmp !== 0) return pokedexCmp;
    return a.form.formId - b.form.formId;
  });

  // 3. 按速度分组（降序）
  const groupMap = new Map<number, SpeedEntry[]>();
  for (const e of entries) {
    const list = groupMap.get(e.speed) ?? [];
    list.push(e);
    groupMap.set(e.speed, list);
  }
  const groups: SpeedGroup[] = [...groupMap.entries()]
    .map(([speed, list]) => ({ speed, entries: list }))
    .sort((a, b) => b.speed - a.speed);

  // 4. 按形态数等分 5 区间（同速度不拆分）
  const totalForms = groups.reduce((s, g) => s + g.entries.length, 0);
  const targetPerTier = Math.ceil(totalForms / TIER_LEVELS.length);
  const tierGroups: SpeedGroup[][] = [[], [], [], [], []];
  let currentTier = 0;
  let currentCount = 0;
  for (const g of groups) {
    if (
      currentCount >= targetPerTier &&
      currentTier < TIER_LEVELS.length - 1 &&
      tierGroups[currentTier].length > 0
    ) {
      currentTier++;
      currentCount = 0;
    }
    tierGroups[currentTier].push(g);
    currentCount += g.entries.length;
  }

  // 5. 构建区间
  return TIER_LEVELS.map((t, i) => {
    const list = tierGroups[i];
    const formCount = list.reduce((s, g) => s + g.entries.length, 0);
    return {
      level: t.level,
      label: t.label,
      groups: list,
      minSpeed: list.length > 0 ? list[list.length - 1].speed : 0,
      maxSpeed: list.length > 0 ? list[0].speed : 0,
      formCount,
    };
  });
}
