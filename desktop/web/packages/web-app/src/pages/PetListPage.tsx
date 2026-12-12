/**
 * 精灵图鉴列表页（对齐 Flutter PetListPage，2026-08-22 升级）
 * 两种搜索模式：
 * - 普通模式（默认）：搜索框即时过滤 + 属性筛选 + 排序 + 网格
 * - 多条件筛选模式：点击「条件筛选」按钮触发，2+ 关键词（逗号/分号/空格分割）
 *   跨家族名/形态名/属性名/特性/技能名 AND 匹配，按命中关键词数分组呈现
 *   （全命中组优先），顶栏下方固定分组标签行，点击标签滚动到对应分组
 *
 * ✅ 符合 L1-003（UI 仅渲染，过滤/排序/分组在 useMemo 内）
 * ✅ 符合 L1-006（数据驱动网格）、L1-007/008（样式取 shared-ui tokens） */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { BookMarked, LayoutGrid, LayoutList, Table } from 'lucide-react';
import {
  colors,
  spacing,
  typography,
  shadows,
  borderRadius,
  cardGrid,
  listCard,
  toolbar,
  TypeIcon,
  allElementTypes,
  getTypeColor,
  SearchFilterBar,
  ConditionChipsRow,
  type ConditionChip,
  Dropdown,
  Skeleton,
  EmptyState,
  HarmonyCard,
  TraitIcon,
  SkillIcon,
  PetAvatar,
  ViewModeToggle,
  type ViewModeOption,
  useToast,
  useWindowClass,
  useMediaQuery,
  breakpoints,
} from '@loyshowdown/shared-ui';
import { loadPetCatalog, FEATURE_OPTIONS, matchFeature, traitIconUrl, type FeatureKey, type PetFamily } from '../data/petCatalog';
import { loadSkillCatalog, skillIconUrl, categoryLabels, type SkillEntry } from '../data/skillCatalog';
import { performMultiConditionSearch, type MultiConditionGroup } from '../data/multiConditionSearch';
import { filterItemsWithAlias, normalizeTermList, suggestNames } from '../core/search/searchCore';
// ADR-129 别名自优化闭环：本地别名缓存（搜索兜底）+ 指认提交 + 未命中上报 + 变更订阅
import { aliasesForPet, reportSearchMiss, subscribePetAliases } from '../data/petAliasStore';
import { stripTermMarkup } from '../data/termGlossary';
import { loadPetDimensionScores, compositeScoreOf, compositeTierOf, getCompositeWeights, type PetDimensionScores } from '../data/petDimensionScores';
import { fetchTraitRatings, type TraitRateResult, type TraitRatingsList, type TraitTierLabel } from '../api/traitQuiz';
import { useAuthStore } from '../stores/authStore';
import { TraitCardRate } from '../components/trait/TraitCardRate';
import { effectiveStatsProfile, type EffectiveStatsProfileKey } from '../core/teamAnalysis';
import { PetSpriteImage } from '../components/PetSpriteImage';
import { PetAliasCalibration } from '../components/PetAliasCalibration';
import { TempLineupPanel } from '../components/TempLineupPanel';
import { PetTable, PET_TABLE_DEFAULT_HIDDEN } from '../components/petList/PetTable';
import { useTemporaryLineupStore } from '../data/temporaryLineupStore';

/** 排序字段（对齐 Flutter PetSortMode 16 字段 + ADR-111 二批新增评级六维） */
type SortField =
  | 'pokedex'
  | 'name'
  | 'statTotal'
  | 'hp'
  | 'attack'
  | 'magicAttack'
  | 'defense'
  | 'magicDefense'
  | 'speed'
  | 'effectiveBalance'
  | 'effectiveAttack'
  | 'effectiveMagicAttack'
  | 'effectiveDefense'
  | 'effectiveMagicDefense'
  | 'starValue'
  | 'reviewPrice'
  | 'ratingOutput'
  | 'ratingDurability'
  | 'ratingSpeed'
  | 'ratingType'
  | 'ratingSkill'
  | 'ratingTrait'
  | 'ratingComposite';

/**
 * 排序字段定义（labelKey 消费 pet_sort_field_* 键；zh 值与既有下拉文案一致）。
 * 2026-11-05：加 groupKey 分组，与表格列选择器同一套分组口径（基础 / 种族值 / 有效种族值 / 评分 / 其他），
 * 20+ 个排序项平铺的下拉找起来太费劲。
 */
const SORT_FIELD_DEFS: Array<{ value: SortField; labelKey: string; groupKey: string }> = [
  // 基础
  { value: 'pokedex', labelKey: 'pet_sort_field_pokedex', groupKey: 'pet_table_group_basic' },
  { value: 'name', labelKey: 'pet_sort_field_name', groupKey: 'pet_table_group_basic' },
  // 种族值
  { value: 'hp', labelKey: 'pet_sort_field_hp', groupKey: 'pet_table_group_stats' },
  { value: 'speed', labelKey: 'pet_sort_field_speed', groupKey: 'pet_table_group_stats' },
  { value: 'attack', labelKey: 'pet_sort_field_attack', groupKey: 'pet_table_group_stats' },
  { value: 'magicAttack', labelKey: 'pet_sort_field_magic_attack', groupKey: 'pet_table_group_stats' },
  { value: 'defense', labelKey: 'pet_sort_field_defense', groupKey: 'pet_table_group_stats' },
  { value: 'magicDefense', labelKey: 'pet_sort_field_magic_defense', groupKey: 'pet_table_group_stats' },
  { value: 'statTotal', labelKey: 'pet_sort_field_stat_total', groupKey: 'pet_table_group_stats' },
  // 有效种族值
  { value: 'effectiveAttack', labelKey: 'pet_sort_field_effective_attack', groupKey: 'pet_table_group_effective' },
  { value: 'effectiveMagicAttack', labelKey: 'pet_sort_field_effective_magic_attack', groupKey: 'pet_table_group_effective' },
  { value: 'effectiveDefense', labelKey: 'pet_sort_field_effective_defense', groupKey: 'pet_table_group_effective' },
  { value: 'effectiveMagicDefense', labelKey: 'pet_sort_field_effective_magic_defense', groupKey: 'pet_table_group_effective' },
  { value: 'effectiveBalance', labelKey: 'pet_sort_field_effective_balance', groupKey: 'pet_table_group_effective' },
  // 评分六维（ADR-111 二批，用户 2026-10-13 拍板）：公式五维本地产物，
  // 特性维走服务端聚合分（无数据 -1 垫底）；综合总分 = 六维加权（ADR-111 §4.4）
  { value: 'ratingOutput', labelKey: 'pet_sort_field_rating_output', groupKey: 'pet_table_group_rating' },
  { value: 'ratingDurability', labelKey: 'pet_sort_field_rating_durability', groupKey: 'pet_table_group_rating' },
  { value: 'ratingSpeed', labelKey: 'pet_sort_field_rating_speed', groupKey: 'pet_table_group_rating' },
  { value: 'ratingType', labelKey: 'pet_sort_field_rating_type', groupKey: 'pet_table_group_rating' },
  { value: 'ratingSkill', labelKey: 'pet_sort_field_rating_skill', groupKey: 'pet_table_group_rating' },
  { value: 'ratingTrait', labelKey: 'pet_sort_field_rating_trait', groupKey: 'pet_table_group_rating' },
  { value: 'ratingComposite', labelKey: 'pet_sort_field_rating_composite', groupKey: 'pet_table_group_rating' },
  // 其他
  { value: 'starValue', labelKey: 'pet_sort_field_star_value', groupKey: 'pet_table_group_other' },
  { value: 'reviewPrice', labelKey: 'pet_sort_field_review_price', groupKey: 'pet_table_group_other' },
];

/** 有效种族值视角映射（对齐 Flutter EffectiveStatsProfile 5 视角） */
const EFFECTIVE_PROFILE_MAP: Record<SortField, EffectiveStatsProfileKey | null> = {
  pokedex: null,
  name: null,
  statTotal: null,
  hp: null,
  attack: null,
  magicAttack: null,
  defense: null,
  magicDefense: null,
  speed: null,
  effectiveBalance: 'default',
  effectiveAttack: 'physicalAttack',
  effectiveMagicAttack: 'magicAttack',
  effectiveDefense: 'physicalDefense',
  effectiveMagicDefense: 'magicDefense',
  starValue: null,
  reviewPrice: null,
  ratingOutput: null,
  ratingDurability: null,
  ratingSpeed: null,
  ratingType: null,
  ratingSkill: null,
  ratingTrait: null,
  ratingComposite: null,
};

/** 评级排序查找上下文（公式五维 = formUid → 产物行；特性维 = 特性名 → 聚合分+置信度） */
interface RatingSortContext {
  dims: Map<string, PetDimensionScores> | null;
  traits: Map<string, { score: number; confidence: string | null }> | null;
}

/** 评级维取值（主形态代表家族；无数据 -1 → 降序垫底；特性维经社区聚合分） */
function ratingSortValue(f: PetFamily, field: SortField, rating: RatingSortContext | null): number {
  if (field === 'ratingTrait') {
    const name = f.mainForm.trait?.name;
    if (!name) return -1;
    return rating?.traits?.get(name)?.score ?? -1;
  }
  if (field === 'ratingComposite') {
    const row = f.mainForm.formUid ? rating?.dims?.get(f.mainForm.formUid) : undefined;
    if (!row || row.dims.composite < 0) return -1;
    // 六维综合 = 产物权重 × 五维 + 特性社区分（无票/置信度 low → 五维归一，禁止 0 补位）。
    const w = getCompositeWeights();
    const traitName = f.mainForm.trait?.name;
    const t = traitName ? rating?.traits?.get(traitName) : undefined;
    if (w && t && t.confidence !== 'low') {
      return compositeScoreOf(row.dims, t.score, w);
    }
    return row.dims.composite;
  }
  const uid = f.mainForm.formUid;
  const row = uid ? rating?.dims?.get(uid) : undefined;
  if (!row) return -1;
  switch (field) {
    case 'ratingOutput':
      return row.dims.output;
    case 'ratingDurability':
      return row.dims.durability;
    case 'ratingSpeed':
      return row.dims.speed;
    case 'ratingType':
      return row.dims.type;
    case 'ratingSkill':
      return row.dims.skill;
    default:
      return -1;
  }
}

const RATING_SORT_FIELDS: ReadonlySet<SortField> = new Set([
  'ratingOutput', 'ratingDurability', 'ratingSpeed', 'ratingType', 'ratingSkill', 'ratingTrait',
  'ratingComposite',
]);

/** 排序取值（数值字段返回数值；名称返回字符串） */
function sortValueOf(f: PetFamily, field: SortField, rating: RatingSortContext | null = null): number | string {
  if (RATING_SORT_FIELDS.has(field)) return ratingSortValue(f, field, rating);
  const profile = EFFECTIVE_PROFILE_MAP[field];
  if (profile) return effectiveStatsProfile(f.mainForm.baseStats, profile);
  switch (field) {
    case 'pokedex':
      return f.id;
    case 'name':
      return f.name;
    case 'statTotal':
      return f.statTotal;
    case 'hp':
    case 'attack':
    case 'magicAttack':
    case 'defense':
    case 'magicDefense':
    case 'speed':
      return f.mainForm.baseStats[field];
    case 'starValue':
      return f.mainForm.starValue ?? 0;
    case 'reviewPrice':
      return f.mainForm.reviewPrice ?? 0;
    default:
      return f.id; // 不可达（SortField 全枚举已覆盖），TS 收尾兜底
  }
}

/** 排序角标文案（数值排序显示；名称/图鉴号无角标，对齐 Flutter sortValueLabel「标签 数值」格式） */
function sortValueLabel(
  f: PetFamily,
  field: SortField,
  t: TFunction,
  rating: RatingSortContext | null = null,
): string | null {
  if (RATING_SORT_FIELDS.has(field)) {
    const v = ratingSortValue(f, field, rating);
    if (v < 0) return null;
    // 综合分带档位徽章（S/A/B/C/D，锚点对齐社区评级 78/60/40/22）。
    if (field === 'ratingComposite') {
      return t('pet_list_stat_rating_composite', { value: v, tier: compositeTierOf(v) });
    }
    return t('pet_list_stat_rating', { value: v });
  }
  const profile = EFFECTIVE_PROFILE_MAP[field];
  if (profile) {
    const key = {
      default: 'pet_list_stat_effective',
      physicalAttack: 'pet_list_stat_effective_attack',
      magicAttack: 'pet_list_stat_effective_magic',
      physicalDefense: 'pet_list_stat_effective_defense',
      magicDefense: 'pet_list_stat_effective_magic_defense',
    }[profile];
    return t(key, { value: sortValueOf(f, field) });
  }
  switch (field) {
    case 'statTotal':
      return t('pet_list_stat_base', { value: f.statTotal });
    case 'hp':
    case 'attack':
    case 'magicAttack':
    case 'defense':
    case 'magicDefense':
    case 'speed':
      return t(`pet_list_stat_${field === 'magicAttack' ? 'magic_attack' : field === 'magicDefense' ? 'magic_defense' : field}`, { value: sortValueOf(f, field) });
    case 'starValue':
      return t('pet_list_stat_star_value', { value: f.mainForm.starValue ?? '' });
    case 'reviewPrice':
      return t('pet_list_stat_review_price', { value: f.mainForm.reviewPrice ?? '' });
    default:
      return null;
  }
}

/** 排序方向按钮提示（消费 pet_sort_* 方向组合键；asc 键仅图鉴/名称存在，其余回退升降序通用键） */
function sortDirTitleKey(field: SortField, asc: boolean): string {
  if (asc) {
    if (field === 'pokedex') return 'pet_sort_pokedex_asc';
    if (field === 'name') return 'pet_sort_name_asc';
    return 'pet_list_sort_asc';
  }
  const descKeys: Record<SortField, string> = {
    pokedex: 'pet_sort_pokedex_desc',
    name: 'pet_sort_name_desc',
    statTotal: 'pet_sort_total_desc',
    hp: 'pet_sort_hp_desc',
    attack: 'pet_sort_attack_desc',
    magicAttack: 'pet_sort_magic_attack_desc',
    defense: 'pet_sort_defense_desc',
    magicDefense: 'pet_sort_magic_defense_desc',
    speed: 'pet_sort_speed_desc',
    effectiveBalance: 'pet_sort_effective_default_desc',
    effectiveAttack: 'pet_sort_effective_attack_desc',
    effectiveMagicAttack: 'pet_sort_effective_magic_attack_desc',
    effectiveDefense: 'pet_sort_effective_defense_desc',
    effectiveMagicDefense: 'pet_sort_effective_magic_defense_desc',
    starValue: 'pet_sort_star_value_desc',
    reviewPrice: 'pet_sort_review_price_desc',
    ratingOutput: 'pet_sort_rating_output_desc',
    ratingDurability: 'pet_sort_rating_durability_desc',
    ratingSpeed: 'pet_sort_rating_speed_desc',
    ratingType: 'pet_sort_rating_type_desc',
    ratingSkill: 'pet_sort_rating_skill_desc',
    ratingTrait: 'pet_sort_rating_trait_desc',
    ratingComposite: 'pet_sort_rating_composite_desc',
  };
  return descKeys[field];
}

// ── D17：图鉴筛选/排序偏好持久化（localStorage，跨会话恢复）──
// 注：Flutter pet_filter_prefs_provider 仅持久化「特征」筛选（属性/排序明确不持久化）；
// Web 按对齐任务要求将筛选+排序全量记忆，为 Flutter 行为的超集。
const PET_LIST_PREFS_KEY = 'pet_list_prefs_v1';

// ── 临时阵容面板 UI 态的模块级记忆（D3 行为契约）：
// Flutter 列表页为页面栈常驻 State——未固定模式跳详情再返回后面板仍显示；
// SPA 路由返回会卸载页面，故以模块级变量保存 visible/pinned（会话内保留，刷新重置）。
let panelVisibleMemory = false;
let panelPinnedMemory = true;

/** 精灵呈现方式（三档，二维程度递增）
 *  card  立绘卡片网格（视觉优先）
 *  list  紧凑横条（一维：纵向扫名称 + 速度）
 *  table 表格（二维：纵向精灵 × 横向数值，可自选列、点表头排序） */
type PetListViewMode = 'card' | 'list' | 'table';
const PET_LIST_VIEW_MODES: readonly PetListViewMode[] = ['card', 'list', 'table'];

interface PetListPrefs {
  typeFilter: string | null;
  featureFilter: FeatureKey;
  sortMode: SortField;
  sortAsc: boolean;
  /** 呈现方式（2026-11-05 新增：与筛选/排序同为列表页偏好，一并持久化） */
  viewMode: PetListViewMode;
  /** 表格视图隐藏的列（2026-11-05 新增，对齐 Bwiki 的列选择；空数组 = 全显示） */
  hiddenColumns: string[];
  /**
   * 偏好结构版本。2 = 表格默认列从「仅种族值」改回「基础 + 种族值」，
   * 旧版存档里的 hiddenColumns 语义已过时，读到时按新默认重置（其余偏好原样保留）。
   */
  schema?: number;
}

/** 当前偏好结构版本（改 hiddenColumns 默认值时递增） */
const PET_LIST_PREFS_SCHEMA = 2;

/** 读取偏好（损坏/越界值逐字段回退默认；隐私模式等读取失败静默回默认） */
function loadPetListPrefs(): PetListPrefs {
  const fallback: PetListPrefs = {
    typeFilter: null,
    featureFilter: 'any',
    sortMode: 'pokedex',
    sortAsc: false,
    viewMode: 'card',
    hiddenColumns: [...PET_TABLE_DEFAULT_HIDDEN],
  };
  try {
    const raw = window.localStorage.getItem(PET_LIST_PREFS_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw) as Partial<PetListPrefs>;
    return {
      typeFilter: typeof p.typeFilter === 'string' ? p.typeFilter : null,
      featureFilter: FEATURE_OPTIONS.some((o) => o.value === p.featureFilter) ? (p.featureFilter as FeatureKey) : 'any',
      sortMode: SORT_FIELD_DEFS.some((o) => o.value === p.sortMode) ? (p.sortMode as SortField) : 'pokedex',
      sortAsc: typeof p.sortAsc === 'boolean' ? p.sortAsc : fallback.sortAsc,
      viewMode: PET_LIST_VIEW_MODES.includes(p.viewMode as PetListViewMode)
        ? (p.viewMode as PetListViewMode)
        : 'card',
      // 只保留字符串项，防止脏值把列渲染成 undefined；
      // 旧 schema（<2）的列选择按新默认重置——否则用户升级后仍看到旧的隐藏组合
      hiddenColumns:
        (p.schema ?? 1) >= PET_LIST_PREFS_SCHEMA && Array.isArray(p.hiddenColumns)
          ? p.hiddenColumns.filter((k): k is string => typeof k === 'string')
          : [...PET_TABLE_DEFAULT_HIDDEN],
    };
  } catch {
    return fallback;
  }
}

/** 卡片特性行评级入口的父层供给（未登录 / 列表降级态 = undefined → 不渲染入口） */
interface TraitRateSlot {
  myTier: number | null;
  labels: TraitTierLabel[];
  onChanged: (result: TraitRateResult) => void;
}

/** 单个精灵卡片（对齐 Flutter _PetCard：立绘横幅高 90 + #编号 + 名称 + 紧凑属性图标）
 *
 * 立绘右上角**不使用率排名角标**：2026-10-16 用户拍板移除（该信息有专门呈现位置——
 * 「工具-数据」使用率表 / 「对局分析」页），勿按 Flutter 对齐清单 D8 补回。
 * 2026-12-12 增特性行 + 卡片评级入口（用户拍板「精灵特性旁边评价这个特性」）。 */
function PetCard({
  family,
  sortValue,
  traitRate,
  onClick,
}: {
  family: PetFamily;
  /** 排序数值角标（仅数值排序时显示，对齐 Flutter sortValueLabel） */
  sortValue?: string;
  /** 卡片特性行评级入口（登录 + 全量列表就绪才有；未登录/降级 = undefined） */
  traitRate?: TraitRateSlot;
  onClick: () => void;
}) {
  const form = family.mainForm;
  const secondary = form.secondaryType;

  return (
    <div
      data-testid="pet_card"
      onClick={onClick}
      role="button"
      tabIndex={0}
      className="loy-hover-lift"
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      style={
        {
          // HarmonyUtilityCard（v1.4）：16 圆角 + 白色底 + 浅窄阴影
          borderRadius: cardGrid.cardRadius,
          padding: cardGrid.cardPadding,
          cursor: 'pointer',
          position: 'relative',
          width: '100%',
          boxSizing: 'border-box',
          background: colors.surface,
          boxShadow: shadows.card,
          display: 'flex',
          flexDirection: 'column',
          // 建立容器查询上下文：子元素字号用 cqi（随卡宽流式缩放），见 cardGrid.*FontSize
          containerType: 'inline-size',
          // hover 阴影值交给动效层统一消费（曲线/时长取自令牌，见 styles/motion.css）
          '--loy-hover-shadow': shadows.md,
        } as React.CSSProperties
      }
    >
      {/* 立绘横幅（正方形、随列宽自适应缩放，对齐用户"每行 4 只自适应"诉求；
          原本固定 height:120 在窄屏 4 列下会显得过高过窄） */}
      <div
        style={{
          aspectRatio: '1 / 1',
          width: '100%',
          borderRadius: cardGrid.imageRadius,
          background: getTypeColor(form.primaryType).background,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          flexShrink: 0,
        }}
      >
        <PetSpriteImage
          familyName={family.name}
          form={form}
          fallbackBg={getTypeColor(form.primaryType).color}
          preferThumb
        />
      </div>
      {/* 名称（独立整行，占满宽度；编号不再与名称挤行，窄屏下名称不再被压缩截断） */}
      <div
        style={{
          // 字号随卡宽流式缩放（cardGrid.nameFontSize，cqi），窄卡≥9px 不被截断为“…”
          fontSize: cardGrid.nameFontSize,
          fontWeight: 700,
          lineHeight: 1.2,
          color: colors.text,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          width: '100%',
          marginTop: cardGrid.titleMarginTop,
          minWidth: 0,
        }}
      >
        {form.petName}
      </div>
      {/* 紧凑属性图标行（仅图标，对齐 Flutter TypeChip compact，省略文字） */}
      <div style={{ display: 'flex', gap: cardGrid.iconRowGap, marginTop: 2, width: '100%', minWidth: 0 }}>
        <TypeDot type={form.primaryType} />
        {secondary && <TypeDot type={secondary} />}
      </div>
      {/* 特性行 + 卡片评级入口（2026-12-12 用户拍板；仅主形态特性，未登录/降级态无入口） */}
      {form.trait && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2, width: '100%', minWidth: 0 }}>
          <TraitIcon iconUrl={traitIconUrl(form.trait.iconId ?? null)} name={form.trait.name} size={12} />
          <span
            style={{
              fontSize: cardGrid.badgeFontSize,
              color: colors.textSecondary,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
              minWidth: 0,
            }}
          >
            {form.trait.name}
          </span>
          {traitRate && (
            <TraitCardRate traitName={form.trait.name} myTier={traitRate.myTier} labels={traitRate.labels} onChanged={traitRate.onChanged} />
          )}
        </div>
      )}
      {/* 右下角独行：排序数值（数值排序）替换编号（其他排序/默认显示编号）。
          改为普通文档流 + marginTop:auto，不再绝对定位，避免窄屏下与其他元素重叠 */}
      <div
        style={{
          marginTop: 'auto',
          width: '100%',
          minWidth: 0,
          display: 'flex',
          justifyContent: 'flex-end',
          alignItems: 'center',
        }}
      >
        <span
          style={{
            fontSize: cardGrid.badgeFontSize,
            fontWeight: sortValue != null ? 600 : 400,
            color: sortValue != null ? colors.primary : colors.textTertiary,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {sortValue ?? `#${String(family.id).padStart(3, '0')}`}
        </span>
      </div>
    </div>
  );
}

/** 紧凑属性图标（对齐 Flutter TypeChip compact：仅属性图，失败回退色块） */
function TypeDot({ type }: { type: string }) {
  return <TypeIcon type={type} size={cardGrid.typeIconSize} />;
}

/**
 * 紧凑视图的单个精灵卡（横向卡，非列表行）。
 *
 * 形态来源（2026-11-05）：与卡片视图同一套卡片语言，只把「竖向堆叠」改成「横向排布」——
 * 立绘缩成小头像、名称信息挪到头像右侧，于是单屏能放下约 3 倍卡数。
 * 注意它**仍然是卡**（有边框、圆角、属性色、悬浮反馈），不是满宽列表行：
 * 满宽行一屏只能排 8~10 条，且浪费掉桌面端的横向空间。
 *
 * 信息取舍：编号 / 名称 / 形态 / 属性 / 排序值。形态名（formName）必须有——
 * 同一只精灵的不同形态同名不同形（如「棋契陛下 · 白棋骑士分支」），只有名字无法区分。
 */
function PetRow({
  family,
  sortValue,
  traitRate,
  onClick,
}: {
  family: PetFamily;
  sortValue?: string;
  /** 卡片特性行评级入口（登录 + 全量列表就绪才有；未登录/降级 = undefined） */
  traitRate?: TraitRateSlot;
  onClick: () => void;
}) {
  const form = family.mainForm;
  const secondary = form.secondaryType;
  const typeColor = getTypeColor(form.primaryType);
  return (
    <button
      type="button"
      data-testid="pet_row"
      onClick={onClick}
      className="loy-hover-lift pet-compact-card"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.sm,
        width: '100%',
        padding: `${spacing.xs}px ${spacing.sm}px`,
        border: `1px solid ${colors.border}`,
        // 属性色左边条：Bwiki 紧凑卡的类型色边框语义，缩成 3px 竖条以免多卡并排时过花
        borderLeft: `3px solid ${typeColor.color}`,
        borderRadius: borderRadius.lg,
        background: colors.surface,
        cursor: 'pointer',
        textAlign: 'left',
        font: 'inherit',
        boxSizing: 'border-box',
        minWidth: 0,
        '--loy-hover-shadow': shadows.md,
      } as React.CSSProperties}
    >
      {/* 小头像：用 iconUrl（头像图），不是立绘——紧凑档卡内只有 42~52px，
          立绘在这个尺寸下细节全糊，认不出是哪只；头像图是专门为小尺寸裁的头脸特写。 */}
      <div
        className="pet-compact-avatar"
        style={{
          width: 52,
          height: 52,
          flexShrink: 0,
          borderRadius: borderRadius.md,
          background: typeColor.background,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        <PetAvatar
          src={form.iconUrl ?? undefined}
          name={form.petName}
          size={52}
          backgroundColor={typeColor.color}
        />
      </div>
      {/* 右侧信息：编号 → 名称 → 形态 → 属性 */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.xs, minWidth: 0 }}>
          <span style={{ ...typography.tiny, color: colors.textTertiary, flexShrink: 0 }}>
            #{String(family.id).padStart(3, '0')}
          </span>
          {sortValue != null && (
            <span
              style={{
                ...typography.tiny,
                fontWeight: 600,
                color: colors.primary,
                marginLeft: 'auto',
                flexShrink: 0,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {sortValue}
            </span>
          )}
        </div>
        <div
          style={{
            ...typography.body,
            fontWeight: 700,
            color: colors.text,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            lineHeight: 1.25,
          }}
        >
          {form.petName}
        </div>
        {/* 形态名：与名称同名时省略（default 形态 formName 为空串） */}
        {form.formName ? (
          <div
            style={{
              ...typography.tiny,
              color: colors.textSecondary,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              lineHeight: 1.3,
            }}
          >
            {form.formName}
          </div>
        ) : null}
        {/* 特性行 + 卡片评级入口（2026-12-12 用户拍板；仅主形态特性，未登录/降级态无入口） */}
        {form.trait && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 1, minWidth: 0 }}>
            <TraitIcon iconUrl={traitIconUrl(form.trait.iconId ?? null)} name={form.trait.name} size={11} />
            <span
              style={{
                fontSize: 10,
                color: colors.textSecondary,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
                minWidth: 0,
                lineHeight: 1.3,
              }}
            >
              {form.trait.name}
            </span>
            {traitRate && (
              <TraitCardRate traitName={form.trait.name} myTier={traitRate.myTier} labels={traitRate.labels} onChanged={traitRate.onChanged} />
            )}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.chip, marginTop: 1 }}>
          <TypeDot type={form.primaryType} />
          {secondary && <TypeDot type={secondary} />}
        </div>
      </div>
    </button>
  );
}

/** 骨架屏占位卡片 */
function SkeletonCard() {
  return (
    <div
      style={{
        background: colors.surface,
        borderRadius: cardGrid.cardRadius,
        border: `1px solid ${colors.border}`,
        overflow: 'hidden',
        width: '100%',
        boxSizing: 'border-box',
      }}
    >
      <div style={{ aspectRatio: '1' }}>
        <Skeleton width="100%" height="100%" borderRadius={0} />
      </div>
      <div style={{ padding: spacing.sm }}>
        <Skeleton width="60%" height={14} />
      </div>
    </div>
  );
}

/** 匹配度徽标（P1-4 对齐 _MatchCountBadge：全命中 primary 强调、部分命中中性灰） */
function MatchCountBadge({ matched, total }: { matched: number; total: number }) {
  const isFull = matched === total;
  return (
    <span
      style={{
        padding: '1px 6px',
        borderRadius: borderRadius.sm,
        flexShrink: 0,
        background: isFull ? colors.primarySoft : colors.surfaceSecondaryStrong,
        color: isFull ? colors.primary : colors.textSecondary,
        fontSize: 10,
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      {matched}/{total}
    </span>
  );
}

/** 紧凑属性标注（P1-4 对齐 _CompactTypeLabel：属性图标 + 中文标签） */
function CompactTypeLabel({ type }: { type: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
      <TypeIcon type={type} size={12} />
      <span style={{ fontSize: 10, fontWeight: 500, color: colors.textSecondary }}>{getTypeColor(type).label}</span>
    </span>
  );
}

/** 子卡描述两行截断样式（P1-4 对齐参考端 description maxLines:2） */
const SUB_CARD_DESC_STYLE: React.CSSProperties = {
  fontSize: 11,
  color: colors.textTertiary,
  lineHeight: 1.3,
  marginTop: 2,
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
};

/** 多条件分组结果：分组标签栏（sticky）+ 分组区块（锚点滚动） */
function MultiConditionResults({
  groups,
  keywords,
  catalog,
  skills,
  onPetTap,
}: {
  groups: MultiConditionGroup[];
  keywords: string[];
  catalog: PetFamily[];
  skills: SkillEntry[];
  /** 精灵点击统一入口（对齐 Flutter _onPetTap：固定模式加入临时阵容，否则跳详情） */
  onPetTap: (family: PetFamily) => void;
}) {
  const { t } = useTranslation();
  const skillMap = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  // ── D9：滚动自动高亮当前分组（对齐 Flutter 分组标签滚动联动）──
  const [activeCount, setActiveCount] = useState<number | null>(groups[0]?.matchedKeywordCount ?? null);
  useEffect(() => {
    const els = groups
      .map((g) => document.getElementById(`group-${g.matchedKeywordCount}`))
      .filter((el): el is HTMLElement => Boolean(el));
    if (els.length === 0) return;
    // 各分组相对视口顶部的位置（IntersectionObserver 每次回调全量更新，跨事件累积）；
    // 高亮 = 「最近越过阅读线」的分组（top ≤ 阅读线中最大者），无则取第一个
    const tops = new Map<Element, number>();
    const READ_LINE = 140; // sticky 顶栏 + 分组标签行之下
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) tops.set(e.target, e.boundingClientRect.top);
        let current: Element | null = null;
        let currentTop = -Infinity;
        for (const [el, top] of tops) {
          if (top <= READ_LINE && top > currentTop) {
            current = el;
            currentTop = top;
          }
        }
        if (!current) current = els[0];
        setActiveCount(Number(current.id.replace('group-', '')));
      },
      { rootMargin: '-120px 0px -60% 0px' },
    );
    els.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [groups]);

  /** 点击分组标签，滚动到对应分组区块（对齐 Flutter 锚点跳转） */
  const scrollToGroup = (count: number) => {
    document.getElementById(`group-${count}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div>
      {/* 分组标签行（固定于顶栏下方，对齐 Flutter _buildGroupTagBar） */}
      <div
        data-testid="multi_group_bar"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 50,
          background: colors.background,
          display: 'flex',
          gap: 6,
          flexWrap: 'wrap',
          padding: '8px 0',
          marginBottom: spacing.md,
          borderBottom: `1px solid ${colors.border}`,
        }}
      >
        {groups.map((g) => {
          const label =
            g.matchedKeywordCount === keywords.length
              ? t('pet_list_full_match')
              : t('pet_list_partial_match', { matched: g.matchedKeywordCount, total: keywords.length });
          const active = g.matchedKeywordCount === activeCount;
          return (
            <span
              key={g.matchedKeywordCount}
              role="button"
              tabIndex={0}
              onClick={() => scrollToGroup(g.matchedKeywordCount)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  scrollToGroup(g.matchedKeywordCount);
                }
              }}
              style={{
                padding: '4px 12px',
                borderRadius: borderRadius.round,
                fontSize: 12,
                cursor: 'pointer',
                userSelect: 'none',
                border: `1.5px solid ${colors.primary}`,
                background: active ? colors.primary : colors.primarySoft,
                color: active ? '#fff' : colors.primary,
                fontWeight: 600,
                transition: 'background 0.15s ease, color 0.15s ease',
              }}
            >
              {label} {g.families.length}
            </span>
          );
        })}
        {catalog.length === 0 && (
          <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('pet_list_group_no_match')}</span>
        )}
      </div>

      {/* 分组区块 */}
      <div data-testid="multi_group_results" style={{ display: 'flex', flexDirection: 'column', gap: spacing.xl }}>
        {groups.map((g) => (
          <div key={g.matchedKeywordCount} id={`group-${g.matchedKeywordCount}`} style={{ scrollMarginTop: 56 }}>
            <div style={{ ...typography.h3, color: colors.text, marginBottom: spacing.md }}>
              {g.matchedKeywordCount === keywords.length
                ? t('pet_list_full_match_keywords', { count: keywords.length })
                : t('pet_list_partial_match_keywords', { matched: g.matchedKeywordCount, total: keywords.length })}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
              {g.families.map((fm) => {
                const form = fm.family.mainForm;
                return (
                  <div key={fm.family.id} style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
                    {/* 主卡（P1-4 对齐 MultiConditionPetFormMainCard：立绘 + #编号 + 名称 + 匹配度徽标 + 形态名 + 属性标注） */}
                    <HarmonyCard
                      variant="standard"
                      onClick={() => onPetTap(fm.family)}
                      leading={
                        <div style={{ width: listCard.primaryAvatarSize, height: listCard.primaryAvatarSize, borderRadius: listCard.primaryAvatarRadius, overflow: 'hidden', background: getTypeColor(form.primaryType).background }}>
                          <PetSpriteImage
                            familyName={fm.family.name}
                            form={form}
                            fallbackBg={getTypeColor(form.primaryType).color}
                            preferThumb
                          />
                        </div>
                      }
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
                        {/* 顶行：#图鉴号 + 名称 + 匹配度徽标 + 形态数 */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minWidth: 0 }}>
                          <span style={{ ...typography.body, fontWeight: 600, color: colors.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            #{String(fm.family.id).padStart(3, '0')}  {form.petName}
                          </span>
                          <MatchCountBadge matched={fm.matchedCount} total={keywords.length} />
                          {fm.family.formCount > 1 && (
                            <span style={{ fontSize: listCard.formCountFontSize, color: colors.textTertiary }}>{t('pet_list_form_count', { count: fm.family.formCount })}</span>
                          )}
                        </div>
                        {/* 形态名（非默认形态时显示） */}
                        {form.formName && (
                          <span style={{ fontSize: 10, color: colors.textTertiary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {form.formName}
                          </span>
                        )}
                        {/* 属性标注（图标 + 文字） */}
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <CompactTypeLabel type={form.primaryType} />
                          {form.secondaryType && <CompactTypeLabel type={form.secondaryType} />}
                        </div>
                      </div>
                    </HarmonyCard>
                    {/* 特性子卡（特性级命中时；P1-4 补描述两行） */}
                    {fm.traitHitKeywords.length > 0 && form.trait && (
                      <div
                        style={{
                          marginLeft: listCard.subCardIndent,
                          padding: `${listCard.subCardPaddingV}px ${listCard.subCardPaddingH}px`,
                          borderRadius: listCard.subCardRadius,
                          background: colors.surfaceSecondary,
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: spacing.sm,
                        }}
                      >
                        <TraitIcon iconUrl={traitIconUrl(form.trait.iconId ?? null)} name={form.trait.name} size={listCard.traitIconSize} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: listCard.subCardFontSize, color: colors.textSecondary }}>
                            {t('pet_list_filter_trait_label')}<b style={{ color: colors.text }}>{form.trait.name}</b>
                            <span style={{ color: colors.primary, marginLeft: 6 }}>
                              {t('pet_list_hit_prefix')}{fm.traitHitKeywords.join(' / ')}
                            </span>
                          </div>
                          {/* 描述剥离术语标记（搜索命中子卡为纯文本快照，不嵌交互术语） */}
                          <div style={SUB_CARD_DESC_STYLE}>{stripTermMarkup(form.trait.description)}</div>
                        </div>
                      </div>
                    )}
                    {/* 技能子卡（命中技能时展示；P1-4 对齐 SkillIcon + 描述两行） */}
                    {fm.skillHits.map((sh) => {
                      const skill = skillMap.get(sh.skillId);
                      return (
                        <div
                          key={sh.skillId}
                          style={{
                            marginLeft: listCard.subCardIndent,
                            padding: `${listCard.subCardPaddingV}px ${listCard.subCardPaddingH}px`,
                            borderRadius: listCard.subCardRadius,
                            background: colors.surfaceSecondary,
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: spacing.sm,
                          }}
                        >
                          {skill ? (
                            <SkillIcon iconUrl={skillIconUrl(skill.name)} name={skill.name} size={listCard.skillIconSize} showLabel={false} />
                          ) : (
                            <span
                              style={{
                                width: listCard.skillIconSize,
                                height: listCard.skillIconSize,
                                borderRadius: listCard.skillIconRadius,
                                background: getTypeColor(form.primaryType).background,
                                border: `1px solid ${getTypeColor(form.primaryType).color}`,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: listCard.skillIconFontSize,
                                fontWeight: 700,
                                color: getTypeColor(form.primaryType).color,
                                flexShrink: 0,
                              }}
                            >
                              {sh.methods[0]?.charAt(0) ?? t('pet_list_filter_skill_label').charAt(0)}
                            </span>
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: listCard.subCardFontSize, color: colors.textSecondary }}>
                              {t('pet_list_filter_skill_label')}<b style={{ color: colors.text }}>{sh.name}</b>
                              {skill && <span style={{ color: colors.textTertiary, marginLeft: 6 }}>{categoryLabels[skill.category]}</span>}
                              <span style={{ color: colors.textTertiary, marginLeft: 6 }}>{sh.methods.join('/')}</span>
                              <span style={{ color: colors.primary, marginLeft: 6 }}>
                                {t('pet_list_hit_prefix')}{sh.hitKeywords.join(' / ')}
                              </span>
                            </div>
                            {skill?.description && <div style={SUB_CARD_DESC_STYLE}>{stripTermMarkup(skill.description)}</div>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 图鉴搜索未命中态（ADR-129；普通模式 `filtered` 为空时渲染）。
 *
 * 交互面（建议 chips + 指认 CTA + 家族级选择器）已抽为**跨搜索面共享组件**
 * `PetAliasCalibration`（2026-10-17 扩展批：工具页全局搜索 / 队伍搜索 同件复用）；
 * 本组件只负责图鉴的空态外壳（图标 + 文案）。
 * - 未命中上报由父级触发（`reportSearchMiss`，store 会话内去重）。
 */
function PetSearchEmptyState({
  query,
  suggestions,
  families,
  onPickSuggestion,
}: {
  query: string;
  suggestions: string[];
  families: PetFamily[];
  onPickSuggestion: (name: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <div data-testid="empty_state" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <EmptyState icon="🔍" title={t('pet_list_no_match')} subtitle={t('pet_list_adjust_hint_single')} />
      {/* 校准块（建议 chips + 指认 CTA + 选择器）——跨搜索面共享组件（ADR-129 扩展批） */}
      <PetAliasCalibration
        query={query}
        suggestions={suggestions}
        families={families}
        onPickSuggestion={onPickSuggestion}
      />
    </div>
  );
}

/** 精灵图鉴列表页 */
export default function PetListPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  const [skills, setSkills] = useState<SkillEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // D17：筛选/排序初值从 localStorage 恢复（搜索词/多条件模式不记忆，对齐 Flutter 不持久化 searchQuery）
  const initialPrefs = useMemo(loadPetListPrefs, []);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<string | null>(initialPrefs.typeFilter);
  const [featureFilter, setFeatureFilter] = useState<FeatureKey>(initialPrefs.featureFilter);
  const [sortMode, setSortMode] = useState<SortField>(initialPrefs.sortMode);
  /** 排序方向（对齐 Flutter PetSortField.defaultDirection 二态：name 升序，
   * 其余含图鉴号降序（pet_filter.dart:90-92，图鉴降序为用户确认 2026-07-26）；换字段重置为该字段默认方向） */
  const [sortAsc, setSortAsc] = useState(initialPrefs.sortAsc);
  /** 呈现方式：卡片网格 ↔ 紧凑列表 ↔ 表格（跨会话保留，同属列表页偏好） */
  const [viewMode, setViewMode] = useState<PetListViewMode>(initialPrefs.viewMode);
  /** 表格视图的隐藏列（列选择器写入，随偏好落盘） */
  const [hiddenColumns, setHiddenColumns] = useState<string[]>(initialPrefs.hiddenColumns);
  /** 多条件搜索：显式条件词列表（ADR-382；空数组 = 普通模式） */
  const [multiTerms, setMultiTerms] = useState<string[]>([]);
  const multiMode = multiTerms.length > 0;
  // ── 临时阵容覆盖层状态（D3，对齐 pet_list_page.dart:113-119 + 2026-07-26 修订注释）──
  // FAB 打开面板，默认固定（pinned=true）：固定时点击精灵加入临时阵容；
  // 未固定时点击精灵跳转详情（面板仍显示不阻挡）；关闭仅经面板关闭按钮，无遮罩。
  // 可见/固定态经模块级记忆跨导航保留（对齐 Flutter 页面栈返回后面板仍在）。
  const [tempLineupVisible, setTempLineupVisibleState] = useState(panelVisibleMemory);
  const [tempLineupPinned, setTempLineupPinnedState] = useState(panelPinnedMemory);
  const setTempLineupVisible = (v: boolean) => {
    panelVisibleMemory = v;
    setTempLineupVisibleState(v);
  };
  const setTempLineupPinned = (v: boolean) => {
    panelPinnedMemory = v;
    setTempLineupPinnedState(v);
  };
  const tempLineupAdd = useTemporaryLineupStore((s) => s.add);
  const tempLineupIsFull = useTemporaryLineupStore((s) => s.isFull);

  /** 排序下拉选项（labelKey → t；语言切换随 t 引用刷新） */
  const sortOptions = useMemo(
    () => SORT_FIELD_DEFS.map((o) => ({ value: o.value, label: t(o.labelKey), group: t(o.groupKey) })),
    [t],
  );
  /** 属性筛选选项（对齐 Flutter FilterDropdown<ElementType?>：全部 + 18 系属性；属性名标签来自 shared-ui 色表数据）
   *  ui.md §3.3：属性选项必须「TypeIcon + 中文名」，禁止纯文字 ⇒ 每项带 leading 图标（行内 16px）。 */
  const typeOptions = useMemo(
    () => [
      { value: 'all', label: t('pet_list_all') },
      ...allElementTypes.map((tp) => ({ value: tp, label: getTypeColor(tp).label, leading: <TypeIcon type={tp} size={16} /> })),
    ],
    [t],
  );

  /** 呈现方式选项（依赖 t 记忆化，避免每次渲染重建触发子组件重渲染 —— L1-011） */
  const viewModeOptions = useMemo<Array<ViewModeOption<PetListViewMode>>>(
    () => [
      { value: 'card', label: t('pet_view_card'), icon: <LayoutGrid size={16} /> },
      { value: 'list', label: t('pet_view_list'), icon: <LayoutList size={16} /> },
      { value: 'table', label: t('pet_view_table'), icon: <Table size={16} /> },
    ],
    [t],
  );

  /** 表格点表头：同列翻转方向；换列取该列默认方向（name 升序，其余降序——与排序下拉同口径） */
  const handleSortColumn = useCallback(
    (field: string) => {
      const f = field as SortField;
      if (f === sortMode) {
        setSortAsc(!sortAsc);
        return;
      }
      setSortMode(f);
      setSortAsc(f !== 'name');
    },
    [sortMode, sortAsc],
  );

  // D17：偏好变化即写回 localStorage（写入失败如隐私模式静默忽略）
  useEffect(() => {
    try {
      window.localStorage.setItem(
        PET_LIST_PREFS_KEY,
        JSON.stringify({
          schema: PET_LIST_PREFS_SCHEMA,
          typeFilter,
          featureFilter,
          sortMode,
          sortAsc,
          viewMode,
          hiddenColumns,
        } satisfies PetListPrefs),
      );
    } catch {
      /* 忽略写入失败 */
    }
  }, [typeFilter, featureFilter, sortMode, sortAsc, viewMode, hiddenColumns]);

  /** 目录加载（含重试）：先清错并回骨架屏，再拉图鉴 + 技能目录。
   * 对齐 Flutter pet_list_page.dart：失败展示 EmptyState + 「重试」按钮（此前仅红字，无恢复路径）。 */
  const loadAll = useCallback(() => {
    setError(null);
    setCatalog(null);
    setSkills(null);
    Promise.all([loadPetCatalog(), loadSkillCatalog()])
      .then(([c, s]) => {
        setCatalog(c);
        setSkills(s);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // ── 评级排序上下文（ADR-111 二批）：公式五维本地产物（恒加载，本地 JSON 轻量）；
  const [ratingDims, setRatingDims] = useState<Map<string, PetDimensionScores> | null>(null);
  useEffect(() => {
    loadPetDimensionScores()
      .then(setRatingDims)
      .catch(() => setRatingDims(new Map()));
  }, []);
  // 特性维聚合分走服务端全量列表（公开可读，consensus_score 不门控）：
  // 登录后**恒拉一次**（图鉴卡片特性行评级入口需要全量 my_tier，2026-12-12 用户拍板
  // 「精灵特性旁边评价这个特性」）；未登录保留旧懒加载口径（仅特性维/综合分排序时拉）。
  // 失败置空列表哨兵（不无限重试；卡片入口随之隐藏 = 显式降级，L1-019）。
  const loggedIn = useAuthStore((s) => s.account !== null);
  const [traitRatings, setTraitRatings] = useState<TraitRatingsList | null>(null);
  useEffect(() => {
    if (traitRatings !== null) return;
    if (!loggedIn && sortMode !== 'ratingTrait' && sortMode !== 'ratingComposite') return;
    let cancelled = false;
    fetchTraitRatings()
      .then((list) => {
        if (cancelled) return;
        // null（未登录无 token / 网络失败）也落哨兵，防 effect 依赖不变时反复重拉
        setTraitRatings(list ?? { tier_labels: [], ratings: [] });
      })
      .catch(() => {
        if (!cancelled) setTraitRatings({ tier_labels: [], ratings: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [loggedIn, sortMode, traitRatings]);
  const traitScores = useMemo(() => {
    const m = new Map<string, { score: number; confidence: string | null }>();
    for (const row of traitRatings?.ratings ?? []) {
      if (row.consensus_score != null) {
        m.set(row.trait_name, { score: row.consensus_score, confidence: row.confidence ?? null });
      }
    }
    return m;
  }, [traitRatings]);
  /** 特性名 → 我的档位（卡片入口；已评/未评都进 Map，缺特性 = 无键 → 视为未评） */
  const myTierByTrait = useMemo(() => {
    const m = new Map<string, number | null>();
    for (const row of traitRatings?.ratings ?? []) m.set(row.trait_name, row.my_tier);
    return m;
  }, [traitRatings]);
  /** 卡片评价提交回写：只动对应行（my_tier / 票数 / 揭晓面），不重拉全量 */
  const handleTraitRated = useCallback((result: TraitRateResult) => {
    setTraitRatings((prev) =>
      prev
        ? {
            ...prev,
            ratings: prev.ratings.map((row) =>
              row.trait_name === result.trait_name
                ? {
                    ...row,
                    my_tier: result.my_tier,
                    total_votes: result.total_votes,
                    distribution: result.distribution ?? row.distribution,
                    results_hidden: result.results_hidden ?? row.results_hidden,
                  }
                : row,
            ),
          }
        : prev,
    );
  }, []);
  const ratingCtx = useMemo(
    () => ({ dims: ratingDims, traits: traitScores }),
    [ratingDims, traitScores],
  );

  /**
   * 表格数值单元格取值：直接复用排序取值函数，保证「表里看到的数」与「按它排出来的序」同一口径。
   * 有效种族值 / 评分六维等派生字段全在这里出，表格组件不复制统计逻辑。
   */
  const resolveTableCell = useCallback(
    (f: PetFamily, field: string) => sortValueOf(f, field as SortField, ratingCtx),
    [ratingCtx],
  );
  // ── ADR-129：别名索引变更订阅（本人指认即时生效 / 他人晋升经 WS / 启动拉取）──
  // 计数仅用于失效重算（与文件既有 useState + useEffect 风格一致）；解除订阅即退订。
  const [aliasRevision, setAliasRevision] = useState(0);
  useEffect(() => subscribePetAliases(() => setAliasRevision((n) => n + 1)), []);

  /** 普通模式：过滤 + 排序（useMemo 缓存） */
  const filtered = useMemo(() => {
    if (!catalog) return [];
    let list: readonly PetFamily[] = catalog;
    if (typeFilter) {
      list = list.filter(
        (f) => f.mainForm.primaryType === typeFilter || f.mainForm.secondaryType === typeFilter,
      );
    }
    if (featureFilter !== 'any') {
      list = list.filter((f) => matchFeature(f, featureFilter));
    }
    // 统一搜索核心（ADR-121）：归一化（全角/零宽/繁简/空白）+ 拼音全拼/首字母/多音字
    // + 多词口径（先 AND、全空回退 OR）全应用一致；字段集维持家族名 + 主形态名不变
    // （形态名搜索走「条件筛选」多条件模式）
    // ADR-129：主字段零命中时才用社区俗称兜底（filterItemsWithAlias 二轮制 → 现有结果一字不变）
    list = filterItemsWithAlias(
      list,
      query,
      (f) => [f.name, f.mainForm.petName],
      (f) => aliasesForPet({ pokedexNo: f.mainForm.pokedexNo, petName: f.mainForm.petName, name: f.name }),
    );
    const sorted = [...list];
    const dir = sortAsc ? 1 : -1;
    if (sortMode === 'name') {
      sorted.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') * dir);
    } else {
      sorted.sort(
        (a, b) => (Number(sortValueOf(a, sortMode, ratingCtx)) - Number(sortValueOf(b, sortMode, ratingCtx))) * dir,
      );
    }
    return sorted;
    // aliasRevision：别名索引变化（订阅）后重算，其余 deps 语义不变
  }, [catalog, query, typeFilter, featureFilter, sortMode, sortAsc, ratingCtx, aliasRevision]);

  /** 多条件模式：关键词聚合 + 分组结果（支持属性/特征筛选叠加） */
  /** 多条件词直接来自显式添加的条件（不再对 query 做符号分词） */
  const multiKeywords = multiTerms;
  /** 有可回显的条件（决定条件行是否出现；也用于避免与旧「清除筛选」按钮重复） */
  const hasChipConditions = multiTerms.length > 0 || typeFilter != null || featureFilter !== 'any';
  const multiGroups = useMemo(() => {
    if (!catalog || !skills || multiKeywords.length === 0) return [];
    /** 特征筛选叠加（主口径与别名兜底两轮共用，保证归属/过滤口径一致） */
    const applyFeature = (groups: MultiConditionGroup[]) => {
      if (featureFilter === 'any') return groups;
      return groups
        .map((g) => ({ ...g, families: g.families.filter((fm) => matchFeature(fm.family, featureFilter)) }))
        .filter((g) => g.families.length > 0);
    };
    /** ADR-382：显式条件 = 严格交集——只保留「全部关键词都命中」的分组，不再展示部分命中 */
    const strictOnly = (gs: MultiConditionGroup[]) =>
      gs.filter((g) => g.matchedKeywordCount >= multiKeywords.length);
    const groups = strictOnly(applyFeature(performMultiConditionSearch(catalog, skills, multiKeywords, typeFilter)));
    if (groups.length > 0) return groups;
    // ADR-129：主口径零命中 → 带社区俗称重跑一轮（同关键词、同分组/归属/排序逻辑，
    // 仅匹配字段多一路别名；俗称不改变 matchedCount 口径 → 分组结构不变）
    return strictOnly(
      applyFeature(
        performMultiConditionSearch(catalog, skills, multiKeywords, typeFilter, (family) =>
          aliasesForPet({
            pokedexNo: family.mainForm.pokedexNo,
            petName: family.mainForm.petName,
            name: family.name,
          }),
        ),
      ),
    );
  }, [catalog, skills, multiKeywords, typeFilter, featureFilter, aliasRevision]);

  /** 普通模式空态是否正在展示（目录就绪 + 非多条件模式 + 零结果；含别名兜底二轮后仍空） */
  const normalEmptyShown = catalog !== null && skills !== null && !multiMode && filtered.length === 0;

  // ── ADR-129 D5：未命中上报（普通模式空态出现时上报查询词；store 会话内每词一次，fire-and-forget）──
  useEffect(() => {
    if (normalEmptyShown && query.trim().length > 0) reportSearchMiss(query);
  }, [normalEmptyShown, query]);

  // ── ADR-129 D4：本地近似建议（「你是不是要找」；仅空态计算，无建议返回空数组）──
  const suggestions = useMemo(() => {
    if (!catalog || !normalEmptyShown) return [];
    const candidates = [
      ...catalog.map((f) => f.name),
      ...catalog.flatMap((f) => f.forms.map((x) => x.petName)),
      ...catalog.flatMap((f) => f.forms.map((x) => x.formName)),
    ].filter((n) => n);
    return suggestNames(candidates, query);
  }, [catalog, normalEmptyShown, query]);

  /** 点击「条件筛选 / 添加条件」：把当前输入词加入条件（ADR-382 显式加条件，不再符号分词） */
  const addCondition = () => {
    const v = query.trim();
    if (!v) return;
    // 兼容旧习惯：多词按分隔符拆成多条条件（ADR-382）
    const parts = normalizeTermList([v]);
    if (parts.length === 0) return;
    setMultiTerms((prev) => [...prev, ...parts.filter((part) => !prev.includes(part))]);
    setQuery('');
  };

  // P1-3 对齐 Flutter _hasActiveFilter：多条件模式 / 搜索词 / 属性 / 特征 / 非默认排序 任一激活
  // （Flutter sort.isDefault = 图鉴号 + 降序）
  const sortIsDefault = sortMode === 'pokedex' && sortAsc === false;
  const hasActiveFilter =
    multiMode ||
    query.trim().length > 0 ||
    typeFilter != null ||
    featureFilter !== 'any' ||
    !sortIsDefault;

  // ── 临时阵容点击分流（D3，对齐 pet_list_page.dart:983-1013 _onPetTap/_addToTempLineup）──
  // 普通网格与多条件卡片共用同一入口；反馈策略：成功无提示（面板头像行自动刷新即反馈），
  // 重复/已满 toast 提示（对齐 SnackBar 1s 轻提示）。
  const addToTempLineup = (family: PetFamily) => {
    const ok = tempLineupAdd(family, family.mainForm);
    if (!ok) {
      toast(tempLineupIsFull() ? t('pet_list_full') : t('pet_list_already_added'), 'warning');
    }
  };
  /** 精灵点击统一入口：面板可见且固定 → 加入临时阵容（不跳转）；否则跳详情 */
  const onPetTap = (family: PetFamily) => {
    if (tempLineupVisible && tempLineupPinned) {
      addToTempLineup(family);
      return;
    }
    navigate(`/pets/${family.id}`);
  };

  // ── 普通网格：断点分级列数 + 卡片宽度自适应（用户确认方案）──
  // 列数按断点分级（手机 4 / 平板 5 / 桌面 6 / 宽屏 8），卡片宽度随所在档位格子弹性撑满：
  //   手机（容器≈350）→ 4 张窄卡（信息密度合适）；桌面（容器≈1120）→ 6/8 张卡（避免巨大卡片）
  // 各端视觉统一、卡宽适中，宽屏不再出现 4 张巨卡（推翻先前「固定 4 列」方案）。
  // ⚠️ 用 minmax(0, 1fr) 而非 1fr：1fr 是 minmax(auto, 1fr)，列最小宽 = 内容固有宽度，
  //    卡片内图片(固有宽≥512px)会把列撑开，屏窄时无法收缩 → 横向溢出(第4列被裁)。
  //    minmax(0, 1fr) 把列最小宽压到 0，结合各卡片 minWidth:0，图片由 overflow:hidden 收纳。
  const windowClass = useWindowClass();
  const isLarge = useMediaQuery(`(min-width: ${breakpoints.large}px)`);
  const gridColumns = windowClass === 'medium'
    ? cardGrid.columnsMedium
    : windowClass === 'expanded'
      ? (isLarge ? cardGrid.columnsWide : cardGrid.columnsExpanded)
      : cardGrid.columnsCompact;
  const GRID_TEMPLATE = `repeat(${gridColumns}, minmax(0, 1fr))`;

  return (
    <div style={{ padding: spacing.xl }}>
      {/* 标题*/}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.md }}>
        <h1 style={{ ...typography.h1, color: colors.text }}>{t('pet_list_title')}</h1>
        <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>
          {catalog
            ? multiMode
              ? t('pet_list_multi_keywords', { count: multiKeywords.length })
              : t('pet_list_family_count', { filtered: filtered.length, total: catalog.length })
            : t('loading')}
        </span>
      </div>

      {/* 工具行：搜索 + 条件筛选 + 排序（多条件模式隐藏排序，对齐 Flutter） */}
      <div data-testid="toolbar" style={{ display: 'flex', gap: spacing.sm, marginBottom: spacing.md, flexWrap: 'wrap', alignItems: 'center' }}>
        <div data-testid="search_field" style={{ flex: '1 1 220px', minWidth: 0 }}>
          <SearchFilterBar
            value={query}
            placeholder={t('pet_list_search_hint')}
            clearLabel={t('search_clear')}
            onChange={setQuery}
            onSubmit={(v) => {
              if (multiMode) addCondition();
              else setQuery(v);
            }}
          />
        </div>
        <button
          data-testid="search_submit"
          onClick={addCondition}
          disabled={query.trim().length === 0}
          style={{
            padding: `${toolbar.searchBtnPaddingV}px ${toolbar.searchBtnPaddingH}px`,
            borderRadius: toolbar.searchBtnRadius,
            border: `1.5px solid ${colors.primary}`,
            background: colors.primarySoft,
            color: colors.primary,
            fontSize: toolbar.searchBtnFontSize,
            fontWeight: 600,
            cursor: query.trim().length === 0 ? 'not-allowed' : 'pointer',
            opacity: query.trim().length === 0 ? 0.5 : 1,
            flexShrink: 0,
          }}
        >
          {multiTerms.length > 0 ? t('tools_search_add_condition') : t('pet_list_condition_filter')}
        </button>
        {/* 属性筛选（对齐 Flutter FilterDropdown<ElementType?>） */}
        <div data-testid="type_filter" style={{ flexShrink: 0 }}>
          <Dropdown compact value={typeFilter ?? 'all'} options={typeOptions} onChange={(v) => setTypeFilter(v === 'all' ? null : v)} />
        </div>
        {/* 特征筛选（对齐 Flutter SearchFilterBar 特征下拉；两模式均显示） */}
        <div data-testid="feature_filter" style={{ flexShrink: 0 }}>
          <Dropdown compact value={featureFilter} options={FEATURE_OPTIONS} onChange={setFeatureFilter} />
        </div>
        {/* 排序（P1-4 对齐 Flutter：多条件模式保留属性/特征/排序三下拉，不再隐藏） */}
        <div data-testid="sort_dropdown" style={{ display: 'flex', alignItems: 'center', gap: toolbar.controlGap, flexShrink: 0 }}>
          <Dropdown
            compact
            value={sortMode}
            options={sortOptions}
            onChange={(v) => {
              // P1-2 对齐 Flutter toggleTo：换字段重置为该字段默认方向（name 升序，其余降序）
              setSortMode(v);
              setSortAsc(v !== 'name');
            }}
          />
          {/* 升降序二态切换（对齐 Flutter 排序方向切换） */}
          <button
            data-testid="sort_dir"
            onClick={() => setSortAsc(!sortAsc)}
            title={t(sortDirTitleKey(sortMode, sortAsc))}
            aria-label={sortAsc ? t('pet_list_sort_asc') : t('pet_list_sort_desc')}
            style={{
              width: toolbar.sortBtnSize,
              height: toolbar.sortBtnSize,
              borderRadius: toolbar.sortBtnRadius,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.textSecondary,
              fontSize: toolbar.sortBtnFontSize,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            {sortAsc ? '↑' : '↓'}
          </button>
        </div>
        {/* 呈现方式切换（卡片网格 ↔ 紧凑列表）：多条件分组视图下不适用，隐藏以免误导 */}
        {!multiMode && (
          <ViewModeToggle
            value={viewMode}
            options={viewModeOptions}
            onChange={setViewMode}
            ariaLabel={t('pet_view_mode_label')}
            iconOnly
          />
        )}
        {/* 清除筛选（P1-3 对齐 Flutter：两模式通用，hasActiveFilter 时显示；全重置 + 持久化 + 退出多条件） */}
        {hasActiveFilter && !hasChipConditions && (
          <button
            data-testid="clear_filter"
            onClick={() => {
              // 对齐 Flutter _clearAll：清空搜索框 + 重置持久化筛选（属性/特征/排序回默认，
              // 经 D17 useEffect 自动落盘）+ 退出多条件模式，恢复全量列表
              setQuery('');
              setTypeFilter(null);
              setFeatureFilter('any');
              setSortMode('pokedex');
              setSortAsc(false);
              setMultiTerms([]);
            }}
            style={{
              padding: `${toolbar.clearBtnPaddingV}px ${toolbar.clearBtnPaddingH}px`,
              borderRadius: toolbar.clearBtnRadius,
              border: 'none',
              background: colors.surfaceSecondaryStrong,
              color: colors.textSecondary,
              fontSize: toolbar.clearBtnFontSize,
              fontWeight: 600,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            {t('pet_list_clear_filter')}
          </button>
        )}
      </div>

      {/* 已选条件行（ADR-382：搜索词 + 属性 + 特性统一回显，逐条可移除） */}
      {(() => {
        const chips: ConditionChip[] = [
          ...multiTerms.map((term, idx) => ({
            id: `search:${idx}`,
            kind: t('tools_search_condition_search'),
            value: term,
            onRemove: () => setMultiTerms((prev) => prev.filter((_, i) => i !== idx)),
          })),
          ...(typeFilter
            ? [{
                id: `type:${typeFilter}`,
                kind: t('tools_search_condition_type'),
                value: getTypeColor(typeFilter).label,
                onRemove: () => setTypeFilter(null),
              }]
            : []),
          ...(featureFilter !== 'any'
            ? [{
                id: `feature:${featureFilter}`,
                kind: t('tools_search_condition_feature'),
                value: (FEATURE_OPTIONS.find((o) => o.value === featureFilter)?.label ?? featureFilter),
                onRemove: () => setFeatureFilter('any'),
              }]
            : []),
        ];
        if (chips.length === 0) return null;
        return (
          <div style={{ marginBottom: spacing.md }}>
            <ConditionChipsRow
              chips={chips}
              onClearAll={() => {
                setMultiTerms([]);
                setTypeFilter(null);
                setFeatureFilter('any');
                setSortMode('pokedex');
                setSortAsc(false);
              }}
              clearLabel={t('tools_search_clear_all')}
              removeLabel={(chip) => t('tools_search_remove_condition', { kind: chip.kind, value: chip.value })}
              ariaLabel={t('tools_search_conditions_aria')}
            />
          </div>
        );
      })()}

      {/* 内容*/}
      {error ? (
        <div data-testid="load_error">
          <EmptyState
            icon="⚠️"
            title={t('pet_list_load_error')}
            subtitle={t('pet_list_load_failed_detail', { reason: error })}
            actionLabel={t('retry')}
            onAction={loadAll}
          />
        </div>
      ) : !catalog || !skills ? (
        <div data-testid="skeleton" style={{ display: 'grid', gridTemplateColumns: GRID_TEMPLATE, gap: spacing.md }}>
          {Array.from({ length: 12 }, (_, i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
      ) : multiMode ? (
        multiGroups.length === 0 ? (
          <div data-testid="empty_state">
            <EmptyState icon="🔍" title={t('pet_list_no_match')} subtitle={t('pet_list_adjust_hint_multi')} />
          </div>
        ) : (
          <MultiConditionResults groups={multiGroups} keywords={multiKeywords} catalog={catalog} skills={skills} onPetTap={onPetTap} />
        )
      ) : filtered.length === 0 ? (
        <PetSearchEmptyState
          query={query}
          suggestions={suggestions}
          families={catalog}
          onPickSuggestion={setQuery}
        />
      ) : viewMode === 'table' ? (
        /* 表格：二维呈现（纵向精灵 × 横向数值），列可选、表头可排、首列冻结 */
        <div key="table" className="loy-view-enter" data-testid="pet_table_view">
          <PetTable
            families={filtered}
            sortMode={sortMode}
            sortAsc={sortAsc}
            onSortField={handleSortColumn}
            hiddenColumns={hiddenColumns}
            onHiddenColumnsChange={setHiddenColumns}
            onRowClick={onPetTap}
            resolveValue={resolveTableCell}
          />
        </div>
      ) : viewMode === 'list' ? (
        /* 紧凑卡网格：横向卡 + 多列排布。列数由 styles/pet-table.css 控制
           （桌面 auto-fill，移动端强制 2 列——375px 下 auto-fill 只会给 1 列）。 */
        <div
          key="list"
          className="loy-view-enter pet-compact-grid"
          data-testid="pet_list"
          style={{ gap: spacing.sm }}
        >
          {filtered.map((f) => (
            <PetRow
              key={f.id}
              family={f}
              sortValue={sortValueLabel(f, sortMode, t, ratingCtx) ?? undefined}
              traitRate={
                f.mainForm.trait && traitRatings
                  ? {
                      myTier: myTierByTrait.get(f.mainForm.trait.name) ?? null,
                      labels: traitRatings.tier_labels,
                      onChanged: handleTraitRated,
                    }
                  : undefined
              }
              onClick={() => onPetTap(f)}
            />
          ))}
        </div>
      ) : (
        <div
          key="card"
          className="loy-view-enter"
          data-testid="grid"
          style={{ display: 'grid', gridTemplateColumns: GRID_TEMPLATE, gap: spacing.md }}
        >
          {filtered.map((f) => (
            <PetCard
              key={f.id}
              family={f}
              sortValue={sortValueLabel(f, sortMode, t, ratingCtx) ?? undefined}
              traitRate={
                f.mainForm.trait && traitRatings
                  ? {
                      myTier: myTierByTrait.get(f.mainForm.trait.name) ?? null,
                      labels: traitRatings.tier_labels,
                      onChanged: handleTraitRated,
                    }
                  : undefined
              }
              onClick={() => onPetTap(f)}
            />
          ))}
        </div>
      )}

      {/* 临时阵容覆盖层（D3，对齐 pet_list_page.dart:465-481）：
          悬浮屏幕底部、无遮罩，固定模式下用户可继续操作图鉴筛选/点选加宠 */}
      {tempLineupVisible && (
        <div
          style={{
            position: 'fixed',
            left: 16,
            right: 16,
            bottom: 16,
            zIndex: 200,
            display: 'flex',
            justifyContent: 'center',
            pointerEvents: 'none',
          }}
        >
          <div style={{ width: '100%', maxWidth: 560, pointerEvents: 'auto' }}>
            <TempLineupPanel
              pinned={tempLineupPinned}
              onPinToggle={() => setTempLineupPinned(!tempLineupPinned)}
              onClose={() => setTempLineupVisible(false)}
            />
          </div>
        </div>
      )}

      {/* 临时阵容 FAB（面板不可见时显示，点击打开默认固定的面板；对齐 :484-494） */}
      {!tempLineupVisible && (
        <button
          type="button"
          data-testid="temp_lineup_fab"
          // 右下角浮层锚点：供 BackToTopFab 垂直堆叠避让
          data-floating-anchor
          aria-label={t('pet_list_temp_lineup')}
          title={t('pet_list_temp_lineup')}
          onClick={() => {
            setTempLineupVisible(true);
            setTempLineupPinned(true); // 默认固定
          }}
          style={{
            position: 'fixed',
            right: 24,
            // 抬到移动端底部导航（84px）之上：固定定位相对视口，不会随 <main> 被顶起
            bottom: 'calc(24px + var(--loy-bottom-inset, 0px))',
            zIndex: 190,
            width: 56,
            height: 56,
            borderRadius: '50%',
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            boxShadow: shadows.md,
          }}
        >
          <BookMarked size={24} />
        </button>
      )}
    </div>
  );
}
