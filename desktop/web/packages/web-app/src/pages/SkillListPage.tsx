/**
 * {t('skill_list_title')}列表页（对齐 Flutter SkillListPage）
 *
 * 功能：
 * - 加载 skills.json（经 skillCatalog 数据层，558 条）
 * - 搜索框：回车触发查询（Flutter 2026-07-26 行为），清空立即恢复全量
 * - 属性筛选（全部 + 18 属性）+ 分类筛选（全部/物理/魔法/防御/状态）
 * - 排序（名称 / 图鉴序 / 威力 / 能耗；默认名称升序，对齐 Flutter SkillSortConfig.defaultConfig）
 * - 列表卡片：HarmonyUtilityCard 风格 18px 圆角 + 1px hairline + 0 elevation
 * - 符合 L1-003（UI 仅渲染，过滤/排序在 useMemo 内）
 * - 符合 L1-006（长列表 map 惰性渲染）
 * - 符合 L1-007/008（样式取自 shared-ui tokens）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { LayoutGrid, Rows3 } from 'lucide-react';
import {
  colors,
  spacing,
  typography,
  toolbar,
  borderRadius,
  TypeIcon,
  SkillIcon,
  allElementTypes,
  getTypeColor,
  getTypeName,
  HarmonyCard,
  SearchFilterBar,
  ConditionChipsRow,
  type ConditionChip,
  Dropdown,
  Skeleton,
  EmptyState,
  ViewModeToggle,
  type ViewModeOption,
} from '@loyshowdown/shared-ui';
import {
  loadSkillCatalog,
  categoryLabels,
  skillIconUrl,
  type SkillCategory,
  type SkillEntry,
} from '../data/skillCatalog';
import { filterItemsAll, filterItemsAny, normalizeTermList } from '../core/search/searchCore';
import {
  saveSkillListReturnSnapshot,
  peekSkillListReturnSnapshot,
  clearSkillListReturnSnapshot,
} from '../data/skillListReturnState';
import { SkillMechanicTags } from '../components/skills/SkillMechanicTags';
import { loadSkillScores, type SkillScoreEntry } from '../data/petDimensionScores';
import { stripTermMarkup } from '../data/termGlossary';
import { useViewMode } from '../hooks/useViewMode';

/** 排序模式（AL 对齐 Flutter SkillSortField：名称为默认字段；2026-10-25 增评分/合模比/分支分排序） */
type SortMode =
  | 'name'
  | 'id'
  | 'power'
  | 'cost'
  | 'score'
  | 'templateRatio'
  | 'counterFail'
  | 'counterSuccess'
  | 'light'
  | 'dark';

/** 技能呈现方式（两档，2026-11-05 收敛：纯图标档离开图标无信息、紧凑行与详细行区别过小，均被砍掉）
 *  iconLabel 图标 + 名称 + 属性 + 能耗/威力（卡片网格，扫视）
 *  detail    图标 + 名称 + 分类 + 能耗/威力 + 描述 + 双行评分（列表，判读） */
type SkillViewMode = 'iconLabel' | 'detail';
const SKILL_VIEW_MODES: readonly SkillViewMode[] = ['iconLabel', 'detail'];

/** 排序字段 i18n key（D18：修复下拉空白 label；下拉顺序对齐 Flutter 枚举：名称在前） */
const SORT_FIELD_LABEL_KEYS: Record<SortMode, string> = {
  name: 'skill_list_sort_name',
  id: 'skill_list_sort_id',
  power: 'skill_list_sort_power',
  cost: 'skill_list_sort_cost',
  score: 'skill_list_sort_score',
  templateRatio: 'skill_list_sort_template_ratio',
  counterFail: 'skill_list_sort_counter_fail',
  counterSuccess: 'skill_list_sort_counter_success',
  light: 'skill_list_sort_light',
  dark: 'skill_list_sort_dark',
};

/** 各字段默认升序（对齐 Flutter SkillSortField.defaultDirection：
 * 名称/编号升序便于查找；威力/能耗/评分/合模/分支分降序「高的在前」） */
const SORT_FIELD_DEFAULT_ASC: Record<SortMode, boolean> = {
  name: true,
  id: true,
  power: false,
  cost: false,
  score: false,
  templateRatio: false,
  counterFail: false,
  counterSuccess: false,
  light: false,
  dark: false,
};

const categories: Array<{ value: SkillCategory; label: string }> = [
  { value: 'physical', label: categoryLabels.physical },
  { value: 'magical', label: categoryLabels.magical },
  { value: 'defense', label: categoryLabels.defense },
  { value: 'status', label: categoryLabels.status },
];

/** 技能列表项（详细档）
 *
 * 布局（2026-11-05 按用户反馈重排）：左右分栏——左列讲「这是什么技能」，右列讲「它有多强」。
 * 右列再分两层：上层是全局评价（评分 / 合模比），下层是分支评价（明暗形态、应对成败）。
 * 这样语义有层次：先看整体强度，需要时再看分支差异。
 *
 * 图标 52px（原 40px）：详细档是判读形态，图标要能看清属性色与图形。
 */
function SkillListItem({
  skill,
  scoreEntry,
  onClick,
}: {
  skill: SkillEntry;
  scoreEntry: SkillScoreEntry | null;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const v = scoreEntry?.variants;
  // 第一层：全局评价（评分 + 合模比，所有技能恒显示）
  const mainChips = [
    scoreEntry ? t('pet_detail_skill_score', { score: scoreEntry.score }) : null,
    scoreEntry?.templateRatio != null
      ? t('skill_score_template_ratio', { ratio: scoreEntry.templateRatio.toFixed(2) })
      : null,
  ].filter((x): x is string => x != null);
  // 第二层：分支评价（明/暗、应对失败/成功，有则追加）
  const variantChips = [
    v?.counterFail ? `${t('skill_score_counter_fail')} ${v.counterFail.score}` : null,
    v?.counterSuccess ? `${t('skill_score_counter_success')} ${v.counterSuccess.score}` : null,
    v?.light ? `${t('skill_score_light')} ${v.light.score}` : null,
    v?.dark ? `${t('skill_score_dark')} ${v.dark.score}` : null,
  ].filter((x): x is string => x != null);

  return (
    <HarmonyCard
      variant="standard"
      borderRadius={18}
      padding="0"
      onClick={onClick}
      leading={
        <SkillIcon iconUrl={skillIconUrl(skill.name)} name={skill.name} size={52} showLabel={false} />
      }
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.sm, padding: '6px 0', minWidth: 0 }}>
        {/* 左列：识别 + 数值 + 描述 */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span style={{ ...typography.body, fontWeight: 700, color: colors.text, whiteSpace: 'nowrap' }}>
              {skill.name}
            </span>
            <TypeDot type={skill.type} />
            <span style={{ fontSize: 11, color: colors.textSecondary, flexShrink: 0 }}>
              {categoryLabels[skill.category]}
            </span>
            <SkillMechanicTags skill={skill} />
          </div>
          {/* 数值行：三项都带标签，无威力用占位符对齐基线（同图标档口径） */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: spacing.sm,
              marginTop: 2,
              fontSize: 11,
              color: colors.textSecondary,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <span>{t('skill_list_energy')}{skill.costBase}</span>
            <span>{t('skill_list_power_short')}{skill.power ?? '—'}</span>
            {skill.priority !== 0 && (
              <span style={{ color: colors.primary }}>
                {t('skill_list_priority')}{skill.priority > 0 ? '+' : ''}
                {skill.priority}
              </span>
            )}
          </div>
          {skill.description && (
            <div
              style={{
                fontSize: 11,
                lineHeight: 1.45,
                color: colors.textSecondary,
                marginTop: 3,
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {stripTermMarkup(skill.description)}
            </div>
          )}
        </div>
        {/* 右列：两层评分（上层常驻，下层仅分支技能有） */}
        {(mainChips.length > 0 || variantChips.length > 0) && (
          <div
            data-testid={`skill_scores_${skill.id}`}
            style={{ flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, maxWidth: 150 }}
          >
            {mainChips.length > 0 && (
              <div style={{ display: 'flex', gap: 3 }}>
                {mainChips.map((label, i) => (
                  <ScoreChip key={label} label={label} strong={i === 0} />
                ))}
              </div>
            )}
            {variantChips.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 3 }}>
                {variantChips.map((label) => (
                  <ScoreChip key={label} label={label} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </HarmonyCard>
  );
}

/** 评分小标签（strong = 主评分，用主色描边与字重拉开层次） */
function ScoreChip({ label, strong = false }: { label: string; strong?: boolean }) {
  return (
    <span
      style={{
        padding: '1px 6px',
        borderRadius: borderRadius.sm,
        fontSize: 10,
        fontWeight: 700,
        color: strong ? colors.primary : colors.textSecondary,
        border: `1px solid ${strong ? colors.primary : colors.border}`,
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </span>
  );
}

/** 紧凑属性图标（对齐 Flutter TypeChip compact：属性图 + 失败回退色块） */
function TypeDot({ type }: { type: string }) {
  return <TypeIcon type={type} size={14} />;
}

/**
 * 图标网格模式的单个技能格（对齐 Bwiki 技能图鉴的图标视图）。
 *
 * 与详细列表的分工：只保留「识别一个技能」所需的最小信息（图标 + 名称 + 属性 + 能耗/威力），
 * 用于快速扫视与定位；需要看描述 / 机制标签 / 评分明细时切回详细视图。
 */
function SkillIconTile({
  skill,
  onClick,
}: {
  skill: SkillEntry;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const typeColor = getTypeColor(skill.type);
  return (
    <button
      type="button"
      data-testid={`skill_tile_${skill.id}`}
      onClick={onClick}
      className="loy-hover-lift"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: spacing.xs,
        // 单元格最小宽（布局参数，非视觉令牌）：窄于此名称会挤成两字一行
        minWidth: 0,
        padding: `${spacing.sm}px ${spacing.xs}px`,
        border: `1px solid ${colors.border}`,
        borderRadius: borderRadius.lg,
        background: colors.surface,
        cursor: 'pointer',
        textAlign: 'center',
        font: 'inherit',
      }}
    >
      {/* 顶条：属性色（同 Bwiki 卡片顶部 type 色条 → 用左侧 2px 竖条，窄卡更省空间） */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative', width: '100%' }}>
        <span
          aria-hidden
          style={{
            position: 'absolute',
            left: '50%',
            top: 0,
            transform: 'translateX(-50%)',
            width: 26,
            height: 2,
            borderRadius: borderRadius.pill,
            background: typeColor.color,
            opacity: 0.75,
          }}
        />
        <SkillIcon iconUrl={skillIconUrl(skill.name)} name={skill.name} size={44} showLabel={false} />
      </div>
      <span
        style={{
          ...typography.caption,
          color: colors.text,
          fontWeight: 600,
          lineHeight: 1.25,
          // 名称最多两行，超出省略（固定不换行高度，避免网格行高参差）
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
          maxWidth: '100%',
          wordBreak: 'break-all',
        }}
      >
        {skill.name}
      </span>
      {/* 数值行：两段都要带标签（此前只有能耗带、威力裸数字，读起来像是「能耗5 140」两个数）；
          无威力技能用占位符而不是省略——省略会让同类信息在网格里时有时无，更难扫。
          格式固定，保证同列卡片文字基线一致。 */}
      <span
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: spacing.xs,
          ...typography.tiny,
          color: colors.textSecondary,
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
        }}
      >
        <span>
          {t('skill_list_energy')}
          {skill.costBase}
        </span>
        <span>
          {t('skill_list_power_short')}
          {skill.power ?? '—'}
        </span>
      </span>
    </button>
  );
}

/** 技能列表页根组件 */
export default function SkillListPage() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inputValue, setInputValue] = useState('');
  /** 已添加的搜索条件词（ADR-382：默认严格交集，空 = 全部） */
  const [terms, setTerms] = useState<string[]>([]);
  /** 并集放宽（仅空结果时显式开启；增删条件即回到交集） */
  const [loose, setLoose] = useState(false);
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<SkillCategory | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>('name');
  /** 排序方向（D18 对齐 Flutter SkillSortConfig：二态切换；初值 = 名称升序，对齐 defaultConfig） */
  const [sortAsc, setSortAsc] = useState(true);
  /** 全技能评分表（含分支双分；2026-10-25 列表展示 + 排序）。 */
  const [skillScores, setSkillScores] = useState<Map<number, SkillScoreEntry> | null>(null);
  /** 错误态重试触发器 */
  const [reloadTick, setReloadTick] = useState(0);
  /** 呈现方式：详细列表（默认，含描述/机制/评分明细）↔ 图标网格（高密度扫视）。跨会话保留。 */
  const { mode: viewMode, setMode: setViewMode } = useViewMode<SkillViewMode>(
    'loy.views.skills',
    'detail',
    SKILL_VIEW_MODES,
  );

  // 返回还原（ADR-382 扩展）：数据就绪后 peek 一次，恢复条件与滚动位
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current || !skills) return;
    restoredRef.current = true;
    const snap = peekSkillListReturnSnapshot();
    if (!snap) return;
    clearSkillListReturnSnapshot();
    setTerms(snap.terms);
    setTypeFilter(snap.typeFilter);
    setCategoryFilter((snap.categoryFilter as SkillCategory | null) ?? null);
    setLoose(snap.loose);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const main = document.querySelector('main');
        if (main) main.scrollTop = snap.scrollTop;
      });
    });
  }, [skills]);

  /** 添加一条搜索条件（多词按分隔符拆分；ADR-382） */
  const addTerm = () => {
    const parts = normalizeTermList([inputValue]);
    if (parts.length === 0) return;
    setTerms((prev) => [...prev, ...parts.filter((part) => !prev.includes(part))]);
    setLoose(false);
    setInputValue('');
  };

  /** 跳技能详情前落返回快照（返回时还原条件与滚动位） */
  const goSkill = (id: number) => {
    const main = document.querySelector('main');
    saveSkillListReturnSnapshot({
      terms,
      typeFilter,
      categoryFilter,
      loose,
      scrollTop: main?.scrollTop ?? 0,
    });
    navigate(`/skills/${id}`);
  };

  /** 清除全部条件（含属性/分类/并集放宽；排序不动） */
  const clearConditions = () => {
    setTerms([]);
    setLoose(false);
    setTypeFilter(null);
    setCategoryFilter(null);
    setInputValue('');
  };

  const conditionChips: ConditionChip[] = [
    ...terms.map((term, idx) => ({
      id: `search:${idx}`,
      kind: t('tools_search_condition_search'),
      value: term,
      onRemove: () => setTerms((prev) => prev.filter((_, i) => i !== idx)),
    })),
    ...(typeFilter
      ? [{
          id: `type:${typeFilter}`,
          kind: t('tools_search_condition_type'),
          value: getTypeColor(typeFilter).label,
          onRemove: () => setTypeFilter(null),
        }]
      : []),
    ...(categoryFilter
      ? [{
          id: `category:${categoryFilter}`,
          kind: t('tools_search_condition_category'),
          value: categoryLabels[categoryFilter],
          onRemove: () => setCategoryFilter(null),
        }]
      : []),
  ];

  /** 切换排序字段：应用该字段默认方向（对齐 toggleTo「target != 当前字段 → 默认方向」） */
  const changeSortMode = (mode: SortMode) => {
    setSortMode(mode);
    setSortAsc(SORT_FIELD_DEFAULT_ASC[mode]);
  };

  /** 呈现方式选项（依赖 t 记忆化，避免每次渲染重建触发子组件重渲染 —— L1-011） */
  const viewOptions = useMemo<Array<ViewModeOption<SkillViewMode>>>(
    () => [
      { value: 'iconLabel', label: t('skill_view_icon_label'), icon: <LayoutGrid size={16} /> },
      { value: 'detail', label: t('skill_view_detail'), icon: <Rows3 size={16} /> },
    ],
    [t],
  );

  useEffect(() => {
    setSkills(null);
    setError(null);
    loadSkillCatalog()
      .then(setSkills)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    // 评分产物独立加载：失败不影响列表（无评分 → 不展示角标 / 排序垫底）。
    loadSkillScores()
      .then(setSkillScores)
      .catch(() => setSkillScores(new Map()));
  }, [reloadTick]);

  /** 分数取值（评分/合模比/分支分；null = 无数据 → 排序恒垫底）。 */
  const scoreOf = (skillId: number, mode: SortMode): number | null => {
    const entry = skillScores?.get(skillId);
    if (!entry) return null;
    switch (mode) {
      case 'score':
        return entry.score;
      case 'templateRatio':
        return entry.templateRatio;
      case 'counterFail':
        return entry.variants.counterFail?.score ?? null;
      case 'counterSuccess':
        return entry.variants.counterSuccess?.score ?? null;
      case 'light':
        return entry.variants.light?.score ?? null;
      case 'dark':
        return entry.variants.dark?.score ?? null;
      default:
        return null;
    }
  };

  /** 过滤 + 排序（纯函数，useMemo 缓存）。ADR-382：显式条件默认严格交集（每个条件词都命中），
   *  空结果时可由用户显式放宽为并集；旧「AND 全空回退 OR」不再自动发生。 */
  const filtered = useMemo(() => {
    if (!skills) return [];
    let list: readonly SkillEntry[] = skills;
    if (typeFilter) list = list.filter((s) => s.type === typeFilter);
    if (categoryFilter) list = list.filter((s) => s.category === categoryFilter);
    // 显式条件：搜索词之间严格交集（loose 时并集）；字段 = 名称 / 描述
    list = loose
      ? filterItemsAny(list, terms, (s) => [s.name, s.description])
      : filterItemsAll(list, terms, (s) => [s.name, s.description]);
    const sorted = [...list];
    const dir = sortAsc ? 1 : -1;
    switch (sortMode) {
      case 'power':
        sorted.sort((a, b) => ((a.power ?? -1) - (b.power ?? -1)) * dir);
        break;
      case 'cost':
        sorted.sort((a, b) => (a.costBase - b.costBase) * dir);
        break;
      case 'name':
        // 名称排序（AL 对齐 Flutter SkillSortField.name：字符串序，与 compareTo 同为码元序）
        sorted.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) * dir);
        break;
      case 'score':
      case 'templateRatio':
      case 'counterFail':
      case 'counterSuccess':
      case 'light':
      case 'dark': {
        // 分数排序（2026-10-25）：评分/合模比/分支分统一；无数据恒排最后（不随升降序翻转）。
        sorted.sort((a, b) => {
          const va = scoreOf(a.id, sortMode);
          const vb = scoreOf(b.id, sortMode);
          if (va == null && vb == null) return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
          if (va == null) return 1;
          if (vb == null) return -1;
          return (va - vb) * dir;
        });
        break;
      }
      default:
        sorted.sort((a, b) => (a.id - b.id) * dir);
    }
    return sorted;
  }, [skills, terms, loose, typeFilter, categoryFilter, sortMode, sortAsc, skillScores]);

  return (
    <div style={{ padding: spacing.xl }}>
      {/* 标题 */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.md }}>
        <h1 style={{ ...typography.h1, color: colors.text }}>{t('skill_list_title')}</h1>
        <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>
          {skills ? t('skill_list_count_format', { filtered: filtered.length, total: skills.length }) : t('loading')}
        </span>
      </div>

      {/* 工具行：搜索 + 排序 */}
      <div data-testid="toolbar" style={{ display: 'flex', gap: spacing.md, marginBottom: spacing.md, flexWrap: 'wrap' }}>
        <div data-testid="search_field" style={{ flex: '1 1 220px', minWidth: 0 }}>
          <SearchFilterBar
            value={inputValue}
            placeholder={t('skill_search_hint')}
            clearLabel={t('search_clear')}
            onChange={(v) => {
              setInputValue(v);
            }}
            onSubmit={addTerm}
          />
        </div>
        <button
          data-testid="search_submit"
          onClick={addTerm}
          disabled={inputValue.trim().length === 0}
          style={{
            padding: `${toolbar.searchBtnPaddingV}px ${toolbar.searchBtnPaddingH}px`,
            borderRadius: toolbar.searchBtnRadius,
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            fontSize: toolbar.searchBtnFontSize,
            fontWeight: 600,
            cursor: inputValue.trim().length === 0 ? 'not-allowed' : 'pointer',
            opacity: inputValue.trim().length === 0 ? 0.45 : 1,
            flexShrink: 0,
          }}
        >
          {terms.length > 0 ? t('tools_search_add_condition') : t('tools_hub_search_button')}
        </button>
        <div data-testid="sort_dropdown" style={{ display: 'flex', alignItems: 'center', gap: toolbar.controlGap, flexShrink: 0 }}>
          <Dropdown
            value={sortMode}
            options={Object.entries(SORT_FIELD_LABEL_KEYS).map(([value, key]) => ({
              value: value as SortMode,
              label: t(key),
            }))}
            onChange={changeSortMode}
          />
          {/* 升降序二态切换（D18 对齐 Flutter；同 PetListPage sort_dir 模式） */}
          <button
            data-testid="sort_dir"
            onClick={() => setSortAsc(!sortAsc)}
            title={sortAsc ? t('skill_list_sort_asc') : t('skill_list_sort_desc')}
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
        {/* 呈现方式切换（四档，信息量递增）：图标按钮组，文字降为 title / aria-label */}
        <ViewModeToggle
          value={viewMode}
          options={viewOptions}
          onChange={setViewMode}
          ariaLabel={t('skill_view_mode_label')}
          iconOnly
        />
      </div>

      {/* 已选条件行（ADR-382：搜索词 + 属性 + 分类，逐条可移除） */}
      {conditionChips.length > 0 ? (
        <div style={{ marginBottom: spacing.sm }}>
          <ConditionChipsRow
            chips={conditionChips}
            onClearAll={clearConditions}
            clearLabel={t('tools_search_clear_all')}
            removeLabel={(chip) => t('tools_search_remove_condition', { kind: chip.kind, value: chip.value })}
            ariaLabel={t('tools_search_conditions_aria')}
          />
        </div>
      ) : null}

      {/* 属性筛选行 */}
      <div data-testid="type_filter_row" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: spacing.sm }}>
        <span
          role="button"
          tabIndex={0}
          onClick={() => setTypeFilter(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setTypeFilter(null);
            }
          }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '4px 12px',
            borderRadius: borderRadius.r6,
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            userSelect: 'none',
            border: `1.5px solid ${typeFilter === null ? colors.primary : colors.border}`,
            background: typeFilter === null ? colors.primary : colors.surface,
            color: typeFilter === null ? '#FFFFFF' : colors.textSecondary,
          }}
        >
          {t('skill_list_all_types')}        </span>
        {allElementTypes.map((tp) => (
          <div
            key={tp}
            onClick={() => setTypeFilter(typeFilter === tp ? null : tp)}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 8px',
              borderRadius: borderRadius.chip, cursor: 'pointer',
              background: typeFilter === tp ? getTypeColor(tp).background : 'transparent',
              border: `1px solid ${typeFilter === tp ? getTypeColor(tp).color : colors.border}`,
            }}
          >
            <TypeIcon type={tp} size={20} />
            <span style={{ fontSize: 13, color: colors.text }}>{getTypeName(t, tp)}</span>
          </div>
        ))}
      </div>

      {/* 分类筛选行 */}
      <div data-testid="category_filter_row" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: spacing.lg }}>
        <span
          role="button"
          tabIndex={0}
          onClick={() => setCategoryFilter(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setCategoryFilter(null);
            }
          }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '4px 12px',
            borderRadius: borderRadius.r6,
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            userSelect: 'none',
            border: `1.5px solid ${categoryFilter === null ? colors.primary : colors.border}`,
            background: categoryFilter === null ? colors.primary : colors.surface,
            color: categoryFilter === null ? '#FFFFFF' : colors.textSecondary,
          }}
        >
          {t('skill_list_all_categories')}
        </span>
        {categories.map((c) => (
          <span
            key={c.value}
            role="button"
            tabIndex={0}
            onClick={() => setCategoryFilter(categoryFilter === c.value ? null : c.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setCategoryFilter(categoryFilter === c.value ? null : c.value);
              }
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: '4px 12px',
              borderRadius: borderRadius.r6,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              userSelect: 'none',
              border: `1.5px solid ${categoryFilter === c.value ? colors.primary : colors.border}`,
              background: categoryFilter === c.value ? colors.primary : colors.surface,
              color: categoryFilter === c.value ? '#FFFFFF' : colors.textSecondary,
            }}
          >
            {c.label}
          </span>
        ))}
      </div>

      {/* 并集放宽横幅（ADR-382：显式开启后可见、可一键恢复交集） */}
      {loose ? (
        <div
          data-testid="skill_loose_banner"
          style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 12px', borderRadius: borderRadius.r10, background: colors.primarySoft, color: colors.text, fontSize: 12, marginBottom: spacing.sm }}
        >
          <span>{t('tools_search_loose_banner')}</span>
          <button
            type="button"
            onClick={() => setLoose(false)}
            style={{ border: `1px solid ${colors.primary}`, background: 'transparent', color: colors.primary, padding: '2px 10px', borderRadius: borderRadius.round, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('tools_search_loose_revert')}
          </button>
        </div>
      ) : null}

      {/* 内容 */}
      {error ? (
        <div data-testid="skill_list_error" style={{ padding: spacing.xl, textAlign: 'center', color: colors.error, fontSize: 13 }}>
          <div>{t('skill_list_load_error')} {error}</div>
          <button
            type="button"
            data-testid="skill_list_retry"
            onClick={() => setReloadTick((v) => v + 1)}
            style={{
              marginTop: spacing.md,
              padding: '6px 20px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            {t('retry')}
          </button>
        </div>
      ) : !skills ? (
        <div data-testid="skeleton" style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          {Array.from({ length: 10 }, (_, i) => (
            <div
              key={i}
              style={{
                height: 76,
                borderRadius: borderRadius.r18,
                background: colors.surface,
                border: `1px solid ${colors.border}`,
                padding: spacing.md,
                display: 'flex',
                alignItems: 'center',
                gap: spacing.md,
              }}
            >
              <Skeleton circle width={44} />
              <div style={{ flex: 1 }}>
                <Skeleton width="40%" height={14} />
                <div style={{ marginTop: 6 }}>
                  <Skeleton width="70%" height={12} />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div data-testid="empty_state">
          <EmptyState
            icon="🎯"
            title={t('skill_list_empty')}
            subtitle={t('skill_list_empty_hint')}
            actionLabel={
              terms.length > 1 && !loose
                ? t('tools_search_loosen')
                : conditionChips.length > 0
                  ? t('tools_search_clear_conditions')
                  : undefined
            }
            onAction={
              terms.length > 1 && !loose
                ? () => setLoose(true)
                : conditionChips.length > 0
                  ? clearConditions
                  : undefined
            }
          />
        </div>
      ) : viewMode === 'iconLabel' ? (
        /* 图标 + 名称 */
        <div
          key="iconLabel"
          className="loy-view-enter"
          data-testid="skill_list"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))',
            gap: spacing.sm,
          }}
        >
          {filtered.map((s) => (
            <SkillIconTile
              key={s.id}
              skill={s}
              onClick={() => goSkill(s.id)}
            />
          ))}
        </div>
      ) : (
        <div
          key="detail"
          className="loy-view-enter"
          data-testid="skill_list"
          style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}
        >
          {filtered.map((s) => (
            <SkillListItem
              key={s.id}
              skill={s}
              scoreEntry={skillScores?.get(s.id) ?? null}
              onClick={() => goSkill(s.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
