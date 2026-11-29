/**
 * 工具 Hub（对齐 Flutter QueryHubPage；2026-11-22 ADR-382 改版）
 *
 * 交互口径（用户 2026-11-22 拍板）：
 * - 搜索 = **显式加条件**：输入词 → 「搜索」（首条）/「添加条件」（之后）→ 输入框清空、
 *   词进入条件行（`搜索：X`）；技能/特性「+ 筛选」进入同一行；每条可单独移除、可清除全部。
 * - 条件语义 = **严格交集**；仅空结果时提供「放宽为任一命中（并集）」，放宽后有横幅可一键恢复。
 * - 只有维度筛选、没有搜索词时也出结果（原实现会退回工具卡片网格）。
 * - 特性结果卡 = 特性图标 + 携带精灵头像（最多 3 + `+N`，对齐特性评级 TraitTile）。
 * - 技能结果卡点击 → 通用技能详情浮窗（`SkillDetailPopup`）→ 浮窗内「查看技能图鉴」再跳详情。
 * - 离开页面（点结果卡）前快照条件与滚动位，返回时一次性还原（内存级，不写 storage）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，搜索在 core/globalSearch 纯函数）、L1-006、L1-007/008（tokens）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  colors,
  colorsStatic,
  spacing,
  typography,
  HarmonyCard,
  getTypeColor,
  getTypeName,
  TypeIcon,
  TraitIcon,
  EmptyState,
  ConditionChipsRow,
  borderRadius,
  useResponsive,
  type ConditionChip,
} from '@loyshowdown/shared-ui';
import { PawPrint, Zap, BarChart3, Timer, ArrowLeftRight, Repeat, BookOpen, TrendingUp, Bot, Star, Package, Trophy, ArrowUpDown, GripVertical } from 'lucide-react';
import {
  loadPetCatalog,
  chainFinalFamilies,
  chainKeyOf,
  filterHighestStageLearners,
  findSkillLearners,
  isLeaderForm,
  petAvatarUrl,
  traitIconUrl,
  type PetFamily,
} from '../data/petCatalog';
import { loadSkillCatalog, skillIconUrl, type SkillEntry } from '../data/skillCatalog';
import { loadTypeSearchAliases, type TypeSearchAliases } from '../data/typeSearchAliases';
import { stripTermMarkup } from '../data/termGlossary';
import { performGlobalSearchByTerms, type GlobalSearchResults } from '../core/globalSearch';
import { normalizeTermList, suggestNames } from '../core/search/searchCore';
import { aliasesForPet, subscribePetAliases } from '../data/petAliasStore';
import { PetAliasCalibration } from '../components/PetAliasCalibration';
import { SkillDetailPopup, skillToDetailData } from '../components/teamEdit/SkillDetailPopup';
import {
  saveToolsSearchReturnSnapshot,
  peekToolsSearchReturnSnapshot,
  clearToolsSearchReturnSnapshot,
} from '../data/toolsSearchReturnState';
import type { ToolsHubEntryId } from '../config/toolsHub.generated';
import { moveToolsHubEntry, resolveToolsHubOrder } from '../core/toolsHubOrder';
import { useToolsHubOrderStore } from '../stores/toolsHubOrderStore';
import { useSortableDrag } from '../hooks/useSortableDrag';

interface ToolsEntry {
  path: string;
  Icon: import('react').ElementType;
  titleKey: string;
  descKey: string;
  /** 是否已实现（false 显示占位 */
  ready: boolean;
}

/** 功能入口（**当前实际实现**：= 参考端「查询」Tab `QueryHubPage` 的入口全集，顺序一致）。
 *
 * 2026-09-10 校正（用户裁决「按参考端移除」）：此前本页额外挂了 3 项——
 * `/teams/scan`（阵容扫描）、`/battles`（对局历史）、`/settings`（设置），
 * 依据注释写「对齐 Flutter tools_hub_page.dart:39-58」。但核查后：
 * - 参考端 `lib/pages/tools_hub_page.dart` 在 `lib/` 内**零引用**（仅被 golden 全页快照测试渲染，
 *   `test/goldens/all_pages_test.dart:100`），属历史遗留页；
 * - 参考端实际只有 4 个 Tab：Showdown / 查询 / 配置 / 我的（`lib/main.dart:549-558`），
 *   **不存在「工具」Tab**；本页承担的是参考端「查询」Tab 的角色；
 * - 这 3 项在 Web 均已有其本该在的入口：阵容扫描 → 队伍页（`TeamListPage.tsx:595`）、
 *   对局历史 → 我的页（`ProfilePage.tsx:502`）、设置 → 我的页「更多设置」（`:545,563`）。
 * 故移除，仅保留参考端「查询」Tab 的 8 项（对齐 `query_hub_page.dart:500-564`）。
 * 被移除项的 i18n 键（`tools_lineup_scan` / `tools_battle_history` / `tools_settings`）按项目
 * 既有「死键可复用」惯例保留在 locale 中，未删除。 */
/** 入口展示元数据（只描述「是什么」；顺序由 ADR-386 决定：自定义 > 服务端热度推荐 > 静态基线） */
const ENTRY_VIEWS: Record<ToolsHubEntryId, ToolsEntry> = {
  pet_dex: { path: '/pets', Icon: PawPrint, titleKey: 'tools_pet_dex', descKey: 'tools_pet_dex_desc', ready: true },
  skill_dex: { path: '/skills', Icon: Zap, titleKey: 'tools_skill_dex', descKey: 'tools_skill_dex_desc', ready: true },
  calculator: { path: '/calculator', Icon: BarChart3, titleKey: 'tools_calculator', descKey: 'tools_calculator_desc', ready: true },
  speed_ranking: { path: '/speed-ranking', Icon: Timer, titleKey: 'tools_speed_ranking', descKey: 'tools_speed_ranking_desc', ready: true },
  type_chart: { path: '/type-chart', Icon: ArrowLeftRight, titleKey: 'tools_type_chart', descKey: 'tools_type_chart_desc', ready: true },
  transmission: { path: '/transmission', Icon: Repeat, titleKey: 'tools_transmission', descKey: 'tools_transmission_desc', ready: true },
  terms: { path: '/terms', Icon: BookOpen, titleKey: 'tools_terms', descKey: 'tools_terms_desc', ready: true },
  data_hub: { path: '/data', Icon: TrendingUp, titleKey: 'tools_data', descKey: 'tools_data_desc', ready: true },
  // 通用 AI 助手（E-13）：BYOK 自带 Key 的数据问答入口；不属参考端「查询」Tab 原有 8 项，为新增能力
  ai_assistant: { path: '/ai-assistant', Icon: Bot, titleKey: 'tools_ai_assistant', descKey: 'tools_ai_assistant_desc', ready: true },
  // 特性评级图鉴（2026-10-14 改版独立板块：速度线式档区表 + 评价解锁制，自 DataHub 子 Tab 迁出）
  trait_rating: { path: '/trait-rating', Icon: Star, titleKey: 'tools_trait_rating', descKey: 'tools_trait_rating_desc', ready: true },
  // ADR-295：精灵盒子（账号级全量收藏；Windows 实时采集 / 云端中转只读）
  pet_box: { path: '/tools/pet-box', Icon: Package, titleKey: 'tools_pet_box', descKey: 'tools_pet_box_desc', ready: true },
  // ADR-384：游戏内「羁绊排行」镜像（全服榜协议采集 → 当期归一 → 综合热度，每周四结算后一期）
  game_rank: { path: '/game-rank', Icon: Trophy, titleKey: 'tools_game_rank', descKey: 'tools_game_rank_desc', ready: true },
};

/** 单个入口卡片（对齐 Flutter _ToolsEntry：纵向 2 列布局） */
function ToolsEntryCard({ entry, editMode = false }: { entry: ToolsEntry; editMode?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  /** 未实现入口置灰；编辑态只拖动、不跳转 */
  const notReady = !entry.ready;
  const interactive = !notReady && !editMode;

  return (
    <div data-testid="entry_card" style={{ width: '100%', height: '100%' }}>
      <HarmonyCard
        variant="standard"
        onClick={interactive ? () => navigate(entry.path) : undefined}
        padding="12px"
        style={{
          width: '100%',
          height: '100%',
          minHeight: 108,
          opacity: notReady ? 0.4 : 1,
          cursor: interactive ? 'pointer' : editMode ? 'grab' : 'default',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: borderRadius.ico,
              background: colors.primarySoft,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <entry.Icon size={22} style={{ color: colors.primary }} />
          </div>
          <div style={{ height: 8 }} />
          <span
            style={{
              ...typography.body,
              fontSize: 16,
              fontWeight: 600,
              letterSpacing: -0.22,
              color: notReady ? colors.textTertiary : colors.text,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxWidth: '100%',
            }}
          >
            {t(entry.titleKey)}
          </span>
          <div style={{ height: 4 }} />
          <span style={{ ...typography.bodySmall, letterSpacing: -0.14, color: colors.textTertiary }}>
            {t(entry.descKey)}
          </span>
        </div>
      </HarmonyCard>
    </div>
  );
}

/**
 * 排序态紧凑行（ADR-386 补充）：拖柄 + 图标 + 名称 + 序号。
 *
 * 普通态仍用卡片；排序态切换为单列 46px 行，12 项在一屏内可见，
 * 避免「卡片过大 + 拖动中不能滚动」导致后排入口拖不到。
 */
function ToolsSortRow({ entry, index }: { entry: ToolsEntry; index: number }) {
  const { t } = useTranslation();
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        minHeight: 46,
        padding: '0 12px 0 8px',
        borderRadius: borderRadius.r10,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
      }}
    >
      <span aria-hidden style={{ display: 'inline-flex', color: colors.textTertiary, flexShrink: 0 }}>
        <GripVertical size={16} />
      </span>
      <span
        aria-hidden
        style={{
          width: 30,
          height: 30,
          borderRadius: borderRadius.md,
          background: colors.primarySoft,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <entry.Icon size={18} style={{ color: colors.primary }} />
      </span>
      <span
        style={{
          ...typography.body,
          fontSize: 15,
          fontWeight: 600,
          color: colors.text,
          flex: 1,
          minWidth: 0,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {t(entry.titleKey)}
      </span>
      <span
        aria-hidden
        style={{
          ...typography.bodySmall,
          color: colors.textTertiary,
          fontVariantNumeric: 'tabular-nums',
          flexShrink: 0,
        }}
      >
        {index + 1}
      </span>
    </div>
  );
}

/** 属性行（TypeIcon 16 + 中文属性名，可带后缀）
 * ui.md §3.3：属性展示禁止纯文字，必须 TypeIcon（图标 + 文字）；图标 16px、行内垂直居中 */
function TypeSubtitle({ type, suffix }: { type: string; suffix?: string }) {
  const { t } = useTranslation();
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <TypeIcon type={type} size={16} />
      <span>
        {getTypeName(t, type)}
        {suffix ? ` · ${suffix}` : ''}
      </span>
    </span>
  );
}

/**
 * 特性结果图标：特性图标 + 携带精灵头像叠放（ADR-382，复用特性评级 TraitTile 口径）。
 * 最多 3 个 + `+N`；无头像的携带者不占位。
 */
function TraitResultIcon({
  traitName,
  iconId,
  owners,
}: {
  traitName: string;
  iconId: string | null | undefined;
  owners: PetFamily[];
}) {
  const shown = owners.slice(0, 3);
  return (
    <div style={{ position: 'relative', width: 56, height: 56, flexShrink: 0 }}>
      <TraitIcon iconUrl={traitIconUrl(iconId ?? null)} name={traitName} size={56} />
      {owners.length > 0 && (
        <span
          style={{
            position: 'absolute',
            right: -1,
            bottom: -3,
            display: 'flex',
            alignItems: 'center',
          }}
        >
          {shown.map((f, i) => {
            const avatar = petAvatarUrl(f.name, f.mainForm);
            if (!avatar) return null;
            return (
              <img
                key={f.id}
                src={avatar}
                alt={f.mainForm.petName}
                title={f.mainForm.petName}
                style={{
                  width: 23,
                  height: 23,
                  borderRadius: '50%',
                  background: colorsStatic.surface,
                  border: `2px solid ${colorsStatic.surface}`,
                  boxShadow: '0 1px 3px rgba(0,0,0,0.2)', // @theme-fixed: 叠头像投影（固定深度）
                  objectFit: 'cover',
                  marginLeft: i === 0 ? 0 : -12,
                }}
              />
            );
          })}
          {owners.length > 3 && (
            <span
              style={{
                marginLeft: -12,
                width: 23,
                height: 23,
                borderRadius: '50%',
                background: colorsStatic.surface,
                border: `2px solid ${colorsStatic.surface}`,
                boxShadow: '0 1px 3px rgba(0,0,0,0.2)', // @theme-fixed: 叠头像投影（固定深度）
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 9,
                fontWeight: 700,
                color: colors.textSecondary,
              }}
            >
              +{owners.length - 3}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

/** 搜索结果卡片（左图右文 + 左上角类型标签，对齐 Flutter SearchResultCard） */
function ResultCard({
  label,
  labelColor,
  iconUrl,
  iconNode,
  fallbackText,
  fallbackBg,
  title,
  subtitle,
  onClick,
  filterAction,
}: {
  label: string;
  labelColor: string;
  iconUrl?: string | null;
  /** 自定义图标节点（特性卡 = 特性图标 + 携带者头像叠放）；优先于 iconUrl */
  iconNode?: ReactNode;
  fallbackText: string;
  fallbackBg: string;
  title: string;
  subtitle: ReactNode;
  onClick: () => void;
  /** 可选「加入筛选条件」动作（与卡片点击跳详情并存，互不干扰） */
  filterAction?: { active: boolean; onToggle: () => void };
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      style={{ position: 'relative', background: colors.surface, borderRadius: borderRadius.r14, border: `1px solid ${colors.border}`, padding: 10, cursor: 'pointer' }}
    >
      {/* 左上角类型标签（对齐 Flutter 分区标记） */}
      <span
        style={{
          position: 'absolute',
          top: 6,
          left: 6,
          zIndex: 1,
          fontSize: 10,
          padding: '1px 6px',
          borderRadius: borderRadius.round,
          background: labelColor,
          color: colorsStatic.surface,
          fontWeight: 600,
        }}
      >
        {label}
      </span>
      {/* 「加入筛选条件」按钮（右上角；stopPropagation 保证不触发卡片跳详情） */}
      {filterAction && (
        <button
          type="button"
          data-testid="tools_filter_toggle"
          onClick={(e) => {
            e.stopPropagation();
            filterAction.onToggle();
          }}
          style={{
            position: 'absolute',
            top: 6,
            right: 6,
            zIndex: 1,
            fontSize: 10,
            padding: '1px 8px',
            borderRadius: borderRadius.round,
            border: `1px solid ${filterAction.active ? colors.primary : colors.border}`,
            background: filterAction.active ? colors.primary : colors.surface,
            color: filterAction.active ? colors.onPrimary : colors.textSecondary,
            cursor: 'pointer',
            fontWeight: 600,
          }}
        >
          {filterAction.active ? '✓ 已选' : '+ 筛选'}
        </button>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, height: 100 }}>
        {/* 图标：特性 = 特性图标 + 携带者；其余 = 头像 / 属性色块首字 */}
        {iconNode ?? (
          <div style={{ width: 56, height: 56, borderRadius: borderRadius.lg, background: fallbackBg, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 }}>
            {iconUrl ? (
              <img src={iconUrl} alt={title} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            ) : (
              <span style={{ fontSize: 20, fontWeight: 700, color: colorsStatic.surface }}>{fallbackText.charAt(0)}</span>
            )}
          </div>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ ...typography.body, fontWeight: 600, color: colors.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {title}
          </div>
          {subtitle && (
            <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: 4, lineHeight: 1.5, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
              {subtitle}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** 分区结果列表 */
function SearchResultsView({
  results,
  filteredFamilies,
  terms,
  catalog,
  suggestions,
  onPickSuggestion,
  onOpenPet,
  onOpenTrait,
  onOpenSkill,
  filterSkills,
  filterTraitName,
  traitOwners,
  onToggleFilterSkill,
  onToggleFilterTrait,
  loose,
  onLoosen,
  onRevertLoose,
  onClearAll,
}: {
  results: GlobalSearchResults;
  /** 有维度筛选时：精灵分区应展示的家族（已与关键词结果求交；null = 无筛选） */
  filteredFamilies: PetFamily[] | null;
  terms: string[];
  catalog: PetFamily[];
  /** 「你是不是要找」候选（精灵分区零命中时由父级计算） */
  suggestions: readonly string[];
  onPickSuggestion: (name: string) => void;
  onOpenPet: (familyId: number, formId?: number) => void;
  onOpenTrait: (familyId: number, formId?: number) => void;
  onOpenSkill: (skill: SkillEntry) => void;
  filterSkills: Map<number, SkillEntry>;
  filterTraitName: string | null;
  /** 特性名 → 携带者家族（非首领形态）；叠头像用 */
  traitOwners: Map<string, PetFamily[]>;
  onToggleFilterSkill: (skill: SkillEntry) => void;
  onToggleFilterTrait: (name: string) => void;
  loose: boolean;
  onLoosen: () => void;
  onRevertLoose: () => void;
  onClearAll: () => void;
}) {
  const { t } = useTranslation();
  const familyOf = (id: number) => catalog.find((c) => c.id === id);

  /** 链键 → 链顶点家族（用户 2026-11-07 收口口径：特性搜索结果取最高阶形态呈现） */
  const chainFinalByKey = useMemo(() => {
    const map = new Map<string, PetFamily>();
    for (const f of chainFinalFamilies(catalog)) map.set(chainKeyOf(f), f);
    return map;
  }, [catalog]);

  const total =
    (filteredFamilies ? filteredFamilies.length : results.pets.length) +
    results.traits.length +
    results.skills.length;

  /**
   * 指认校准卡（ADR-430）：只在**三分区全零命中**时出现。
   * 旧口径「精灵分区零命中」会在技能/特性已命中时仍显示「找不到「毒孢子」？指认它是哪只精灵」，
   * 把「技能命中了但精灵没命中」误报成整次搜索失败。
   */
  const calibration =
    terms.length > 0 &&
    results.pets.length === 0 &&
    results.traits.length === 0 &&
    results.skills.length === 0 &&
    !filteredFamilies ? (
      <PetAliasCalibration
        query={terms.join(' ')}
        suggestions={suggestions}
        families={catalog}
        onPickSuggestion={onPickSuggestion}
      />
    ) : null;

  if (total === 0) {
    return (
      <div data-testid="search_empty" style={{ maxWidth: 680, margin: '0 auto', padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
        <div>{t('tools_hub_search_empty')}</div>
        <div style={{ display: 'flex', gap: spacing.sm, justifyContent: 'center', marginTop: spacing.md, flexWrap: 'wrap' }}>
          {terms.length > 1 && !loose ? (
            <button
              type="button"
              data-testid="search_loosen"
              onClick={onLoosen}
              style={{ border: `1px solid ${colors.primary}`, background: 'transparent', color: colors.primary, padding: '7px 16px', borderRadius: borderRadius.round, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
            >
              {t('tools_search_loosen')}
            </button>
          ) : null}
          <button
            type="button"
            data-testid="search_clear_conditions"
            onClick={onClearAll}
            style={{ border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, padding: '7px 16px', borderRadius: borderRadius.round, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('tools_search_clear_conditions')}
          </button>
        </div>
        {calibration}
      </div>
    );
  }

  const sections: Array<{ title: string; count: number; render: () => ReactNode }> = [
    {
      title: filteredFamilies
        ? t('tools_hub_filter_pets_section', { count: filteredFamilies.length })
        : t('tools_hub_pets_section', { count: results.pets.length }),
      count: filteredFamilies ? filteredFamilies.length : results.pets.length,
      render: () =>
        filteredFamilies
          ? filteredFamilies.map((f) => {
              const form = f.mainForm;
              const tc = getTypeColor(form.primaryType);
              return (
                <ResultCard
                  key={f.id}
                  label={t('tools_pet_dex')}
                  labelColor={colors.primary}
                  iconUrl={petAvatarUrl(f.name, form)}
                  fallbackText={form.petName}
                  fallbackBg={tc.background}
                  title={form.formName ? `${form.petName}（${form.formName}）` : form.petName}
                  subtitle={<TypeSubtitle type={form.primaryType} />}
                  onClick={() => onOpenPet(f.id, form.formId)}
                />
              );
            })
          : results.pets.map((p) => {
              const tc = getTypeColor(p.type);
              const hitForm = familyOf(p.familyId)?.forms[p.matchedFormIndex];
              return (
                <ResultCard
                  key={p.familyId}
                  label={t('tools_pet_dex')}
                  labelColor={colors.primary}
                  iconUrl={p.iconUrl}
                  fallbackText={p.petName}
                  fallbackBg={tc.background}
                  title={p.formName ? `${p.petName}（${p.formName}）` : p.petName}
                  subtitle={<TypeSubtitle type={p.type} />}
                  onClick={() => onOpenPet(p.familyId, hitForm?.formId)}
                />
              );
            }),
    },
    {
      title: t('tools_hub_traits_section', { count: results.traits.length }),
      count: results.traits.length,
      render: () =>
        results.traits.map((trait) => {
          const hitFamily = familyOf(trait.familyId);
          const family = (hitFamily && chainFinalByKey.get(chainKeyOf(hitFamily))) ?? hitFamily;
          const form = family?.mainForm ?? hitFamily?.forms[trait.formIndex];
          const tc = getTypeColor(form?.primaryType ?? 'normal');
          const iconId = hitFamily?.forms[trait.formIndex]?.trait?.iconId ?? form?.trait?.iconId ?? null;
          const owners = traitOwners.get(trait.traitName) ?? [];
          return (
            <ResultCard
              key={trait.traitName}
              label={t('tools_trait_dex')}
              labelColor={colors.traitActive}
              iconNode={<TraitResultIcon traitName={trait.traitName} iconId={iconId} owners={owners} />}
              fallbackText={trait.traitName}
              fallbackBg={tc.background}
              title={trait.traitName}
              subtitle={stripTermMarkup(trait.traitDescription)}
              onClick={() => onOpenTrait(family?.id ?? trait.familyId, form?.formId)}
              filterAction={{
                active: filterTraitName === trait.traitName,
                onToggle: () => onToggleFilterTrait(trait.traitName),
              }}
            />
          );
        }),
    },
    {
      title: t('tools_hub_skills_section', { count: results.skills.length }),
      count: results.skills.length,
      render: () =>
        results.skills.map((s) => {
          const tc = getTypeColor(s.type);
          return (
            <ResultCard
              key={s.id}
              label={t('tools_skill_dex')}
              labelColor={tc.color}
              iconUrl={skillIconUrl(s.name)}
              fallbackText={s.name}
              fallbackBg={tc.color}
              title={s.name}
              subtitle={
                <>
                  <TypeSubtitle type={s.type} suffix={s.power != null ? `${t('tools_hub_power')} ${s.power}` : undefined} />
                  {s.description && <div style={{ marginTop: 2 }}>{stripTermMarkup(s.description)}</div>}
                </>
              }
              onClick={() => onOpenSkill(s)}
              filterAction={{
                active: filterSkills.has(s.id),
                onToggle: () => onToggleFilterSkill(s),
              }}
            />
          );
        }),
    },
  ];

  return (
    <div data-testid="search_results" style={{ maxWidth: 680, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
      {loose ? (
        <div
          data-testid="search_loose_banner"
          style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 12px', borderRadius: borderRadius.r10, background: colors.primarySoft, color: colors.text, fontSize: 12 }}
        >
          <span>{t('tools_search_loose_banner')}</span>
          <button
            type="button"
            onClick={onRevertLoose}
            style={{ border: `1px solid ${colors.primary}`, background: 'transparent', color: colors.primary, padding: '2px 10px', borderRadius: borderRadius.round, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('tools_search_loose_revert')}
          </button>
        </div>
      ) : null}
      {calibration}
      {sections
        .filter((s) => s.count > 0)
        .map((s) => (
          <div key={s.title}>
            <div style={{ ...typography.body, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>{s.title}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: spacing.sm }}>
              {s.render()}
            </div>
          </div>
        ))}
    </div>
  );
}

/** 工具 Hub */
export default function ToolsHubPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isCompact } = useResponsive();
  const [params] = useSearchParams();
  const [catalog, setCatalog] = useState<PetFamily[]>([]);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  /** 属性英文键 → 中文名/「X系」别名（ADR-430；可选数据，加载失败回退空映射） */
  const [typeAliases, setTypeAliases] = useState<TypeSearchAliases>({});
  /** 目录加载失败标记（搜索依赖目录，失败时搜索区转「搜索失败+重试」） */
  const [catalogError, setCatalogError] = useState(false);
  /** 重试计数（重试时重新触发目录加载） */
  const [reloadTick, setReloadTick] = useState(0);

  /** 输入框草稿（未提交） */
  const [input, setInput] = useState('');
  /** 已添加的搜索条件词（顺序 = 添加顺序；严格交集） */
  const [terms, setTerms] = useState<string[]>([]);
  /** 并集放宽（仅空结果时显式开启；增删条件即回到交集） */
  const [loose, setLoose] = useState(false);
  /** 技能/特性维度筛选（与搜索词同一条件行、同一交集语义） */
  const [filterSkills, setFilterSkills] = useState<Map<number, SkillEntry>>(new Map());
  const [filterTraitName, setFilterTraitName] = useState<string | null>(null);
  /** 技能详情浮窗（点技能结果卡先看浮窗，再由浮窗进图鉴） */
  const [skillDetail, setSkillDetail] = useState<SkillEntry | null>(null);

  // ── ADR-386：入口排序（自定义 > 服务端热度推荐 > 静态基线）──
  const customOrder = useToolsHubOrderStore((s) => s.customOrder);
  const remoteOrder = useToolsHubOrderStore((s) => s.remoteOrder);
  const setCustomOrder = useToolsHubOrderStore((s) => s.setCustomOrder);
  const loadRecommendedOrder = useToolsHubOrderStore((s) => s.loadRecommendedOrder);
  const [order, setOrder] = useState<ToolsHubEntryId[]>(() => resolveToolsHubOrder(customOrder, remoteOrder));
  const orderRef = useRef(order);
  orderRef.current = order;
  const [editMode, setEditMode] = useState(false);
  /** 移动端排序态才切紧凑行；桌面/大屏保持卡片网格，直接拖动卡片（用户 2026-11-22 口径） */
  const compactSort = editMode && isCompact;
  const [sortStatus, setSortStatus] = useState('');
  const sortStatusTimer = useRef<number | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);

  /** 一次性拉取服务端推荐顺序（store 内 24h 缓存；失败静默回退基线） */
  useEffect(() => {
    void loadRecommendedOrder();
  }, [loadRecommendedOrder]);

  /** 非编辑态跟随 store（登录后云同步 / 恢复到默认时刷新展示顺序）；编辑态由拖动直接写 order */
  useEffect(() => {
    if (!editMode) setOrder(resolveToolsHubOrder(customOrder, remoteOrder));
  }, [customOrder, remoteOrder, editMode]);

  const showSortStatus = (text: string) => {
    setSortStatus(text);
    if (sortStatusTimer.current != null) window.clearTimeout(sortStatusTimer.current);
    sortStatusTimer.current = window.setTimeout(() => setSortStatus(''), 2000);
  };

  /** 拖动换位（live）：本地顺序 + 本地存储 + 600ms 防抖云推送 */
  const reorderEntries = (from: number, to: number) => {
    const next = moveToolsHubEntry(orderRef.current, from, to);
    orderRef.current = next;
    setOrder(next);
    setCustomOrder(next);
  };

  /** 恢复默认顺序：清自定义，回到服务端推荐序（未取到推荐时回落静态基线） */
  const resetEntriesOrder = () => {
    const next = resolveToolsHubOrder(null, remoteOrder);
    orderRef.current = next;
    setOrder(next);
    setCustomOrder(null);
    showSortStatus(t('tools_hub_sort_reset_done'));
  };

  const { getItemBinding } = useSortableDrag({
    ids: order,
    containerRef: gridRef,
    onReorder: reorderEntries,
    canDrag: () => editMode,
    activationAxis: 'any',
    touchLongPressMs: 0,
    commit: 'live',
    plainArrowKeys: true,
    onDragChange: (dragging) => {
      if (!dragging) showSortStatus(t('tools_hub_sort_saved'));
    },
  });

  // ── ADR-129 扩展批：别名索引变更订阅（本人指认即时生效 / 他人晋升 / 启动拉取）──
  const [aliasRevision, setAliasRevision] = useState(0);
  useEffect(() => subscribePetAliases(() => setAliasRevision((n) => n + 1)), []);

  // 加载数据（图鉴序号 + 技能 + 属性别名）；属性别名是可选数据，失败回退空映射不阻断搜索（ADR-430）
  useEffect(() => {
    let cancelled = false;
    setCatalogError(false);
    Promise.all([loadPetCatalog(), loadSkillCatalog(), loadTypeSearchAliases().catch(() => ({} as TypeSearchAliases))])
      .then(([c, s, aliases]) => {
        if (cancelled) return;
        setCatalog(c);
        setSkills(s);
        setTypeAliases(aliases);
      })
      .catch(() => {
        if (!cancelled) setCatalogError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadTick]);

  // ── 返回还原（ADR-382）：数据就绪后 peek 一次，恢复条件并滚回原位 ──
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current || catalog.length === 0 || skills.length === 0) return;
    restoredRef.current = true;
    const snap = peekToolsSearchReturnSnapshot();
    if (!snap) return;
    clearToolsSearchReturnSnapshot();
    setTerms(snap.terms);
    setLoose(snap.loose);
    setFilterTraitName(snap.traitName);
    const byId = new Map(skills.map((s) => [s.id, s]));
    setFilterSkills(new Map(snap.skillIds.map((id) => byId.get(id)).filter((s): s is SkillEntry => !!s).map((s) => [s.id, s])));
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const main = document.querySelector('main');
        if (main) main.scrollTop = snap.scrollTop;
      });
    });
  }, [catalog, skills]);

  // initialQuery 直达（来自首页全局搜索跳转）：作为第一条条件词
  const initialAppliedRef = useRef(false);
  useEffect(() => {
    const q = params.get('q');
    if (!q || initialAppliedRef.current) return;
    initialAppliedRef.current = true;
    setTerms([q]);
    setInput('');
  }, [params]);

  /** 搜索结果（无任何条件词时不计算） */
  const results = useMemo(
    () =>
      terms.length > 0
        ? performGlobalSearchByTerms(terms, catalog, skills, {
            loose,
            aliasFieldsOf: (f) =>
              aliasesForPet({ pokedexNo: f.mainForm.pokedexNo, petName: f.mainForm.petName, name: f.name }),
            // ADR-430：中文属性名 / 「水系」与英文键同优先级参与匹配（数据源 types.json）
            typeNamesOf: (type) => typeAliases[type] ?? [],
          })
        : null,
    [terms, loose, catalog, skills, typeAliases, aliasRevision],
  );

  /** 「你是不是要找」候选：仅精灵分区零命中时计算（本地近似，离线可用） */
  const aliasSuggestions = useMemo(() => {
    if (!results || results.pets.length > 0 || terms.length === 0) return [] as readonly string[];
    const q = terms.join(' ');
    const candidates = [
      ...catalog.map((f) => f.name),
      ...catalog.flatMap((f) => f.forms.map((x) => x.petName)),
      ...catalog.flatMap((f) => f.forms.map((x) => x.formName)),
    ].filter((n): n is string => Boolean(n));
    return suggestNames(candidates, q);
  }, [results, catalog, terms]);

  /** 维度筛选命中的家族（技能学习者求交 + 特性携带者） */
  const filterFamilies = useMemo(() => {
    if (filterSkills.size === 0 && !filterTraitName) return null;
    let acc: PetFamily[] | null = null;
    for (const skill of filterSkills.values()) {
      const ids = new Set(
        filterHighestStageLearners(findSkillLearners(catalog, skill.id).all).map((l) => l.family.id),
      );
      acc = acc == null ? catalog.filter((f) => ids.has(f.id)) : acc.filter((f) => ids.has(f.id));
    }
    if (filterTraitName) {
      const owners = new Set(
        catalog
          .filter((f) => f.forms.some((form) => !isLeaderForm(form) && form.trait?.name === filterTraitName))
          .map((f) => f.id),
      );
      acc = (acc ?? catalog).filter((f) => owners.has(f.id));
    }
    return acc ?? [];
  }, [filterSkills, filterTraitName, catalog]);

  /** 精灵分区最终数据：有筛选 = 筛选命中（且有搜索词时再与关键词结果求交） */
  const petFamilies = useMemo(() => {
    if (!filterFamilies) return null;
    if (!results || terms.length === 0) return filterFamilies;
    const ids = new Set(results.pets.map((p) => p.familyId));
    return filterFamilies.filter((f) => ids.has(f.id));
  }, [filterFamilies, results, terms.length]);

  /** 特性名 → 携带者家族（非首领形态；叠头像用，一次建表避免逐卡扫目录） */
  const traitOwners = useMemo(() => {
    const map = new Map<string, PetFamily[]>();
    for (const family of catalog) {
      for (const form of family.forms) {
        const name = form.trait?.name;
        if (!name || isLeaderForm(form)) continue;
        const list = map.get(name);
        if (!list) map.set(name, [family]);
        else if (!list.includes(family)) list.push(family);
      }
    }
    return map;
  }, [catalog]);

  const hasFilters = filterSkills.size > 0 || !!filterTraitName;
  const hasConditions = terms.length > 0 || hasFilters;

  /** 离开页面前写快照（返回时还原条件与滚动位） */
  const saveReturn = () => {
    const main = document.querySelector('main');
    saveToolsSearchReturnSnapshot({
      terms,
      skillIds: [...filterSkills.keys()],
      traitName: filterTraitName,
      loose,
      scrollTop: main?.scrollTop ?? 0,
    });
  };
  const go = (path: string) => {
    saveReturn();
    navigate(path);
  };

  const chips: ConditionChip[] = [
    ...terms.map((term, idx) => ({
      id: `search:${idx}`,
      kind: t('tools_search_condition_search'),
      value: term,
      onRemove: () => {
        setLoose(false);
        setTerms((prev) => prev.filter((_, i) => i !== idx));
      },
    })),
    ...[...filterSkills.values()].map((skill) => ({
      id: `skill:${skill.id}`,
      kind: t('tools_search_condition_skill'),
      value: skill.name,
      onRemove: () =>
        setFilterSkills((prev) => {
          const next = new Map(prev);
          next.delete(skill.id);
          return next;
        }),
    })),
    ...(filterTraitName
      ? [
          {
            id: `trait:${filterTraitName}`,
            kind: t('tools_search_condition_trait'),
            value: filterTraitName,
            onRemove: () => setFilterTraitName(null),
          },
        ]
      : []),
  ];

  const clearAll = () => {
    setTerms([]);
    setLoose(false);
    setFilterSkills(new Map());
    setFilterTraitName(null);
    setInput('');
  };

  const addTerm = () => {
    const v = input.trim();
    if (!v) return;
    // 兼容旧习惯：一次输入可含空格/逗号分隔词，按词拆成多条条件（ADR-382）
    const parts = normalizeTermList([v]);
    if (parts.length === 0) return;
    setLoose(false);
    setTerms((prev) => [...prev, ...parts.filter((part) => !prev.includes(part))]);
    setInput('');
  };

  return (
    <div style={{ padding: spacing.xl }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.sm,
          marginBottom: spacing.md,
        }}
      >
        <h1 style={{ ...typography.h2, color: colors.text, margin: 0 }}>{t('tools_title')}</h1>
        {/* ADR-386：只在入口网格视图提供排序（搜索结果视图没有可排序对象） */}
        {!hasConditions ? (
          <button
            type="button"
            data-testid="tools_hub_sort"
            aria-pressed={editMode}
            onClick={() => setEditMode((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 34,
              padding: '0 14px',
              borderRadius: borderRadius.round,
              border: `1px solid ${editMode ? colors.primary : colors.border}`,
              background: editMode ? colors.primarySoft : colors.surface,
              color: editMode ? colors.primary : colors.text,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            <ArrowUpDown size={15} />
            {editMode ? t('tools_hub_sort_done') : t('tools_hub_sort')}
          </button>
        ) : null}
      </div>

      {/* 顶部全局搜索（显式加条件：首条「搜索」、之后「添加条件」）；排序态隐藏以腾出拖动空间 */}
      {!editMode ? (
      <div data-testid="global_search" style={{ maxWidth: 680, margin: '0 auto 24px' }}>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <input
            type="search"
            placeholder={t('tools_hub_search_hint')}
            value={input}
            disabled={editMode}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                addTerm();
              }
            }}
            style={{
              flex: 1,
              padding: '12px 16px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              fontSize: 14,
              color: colors.text,
              outline: 'none',
              opacity: editMode ? 0.5 : 1,
            }}
          />
          <button
            data-testid="search_submit"
            onClick={addTerm}
            disabled={input.trim().length === 0 || editMode}
            style={{
              padding: '0 24px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: colors.onPrimary,
              fontSize: 14,
              fontWeight: 600,
              cursor: input.trim().length === 0 || editMode ? 'not-allowed' : 'pointer',
              opacity: input.trim().length === 0 || editMode ? 0.45 : 1,
            }}
          >
            {terms.length > 0 ? t('tools_search_add_condition') : t('tools_hub_search_button')}
          </button>
        </div>
        {/* 已选条件行（搜索词 + 技能/特性筛选统一回显，逐条可移除） */}
        {hasConditions ? (
          <div style={{ marginTop: spacing.md }}>
            <ConditionChipsRow
              chips={chips}
              onClearAll={clearAll}
              clearLabel={t('tools_search_clear_all')}
              removeLabel={(chip) => t('tools_search_remove_condition', { kind: chip.kind, value: chip.value })}
              ariaLabel={t('tools_search_conditions_aria')}
            />
          </div>
        ) : null}
      </div>
      ) : null}

      {/* 编辑态提示条（ADR-386）：只显示拖动提示 / 瞬时状态 / 恢复默认，不解释排序来源 */}
      {editMode && !hasConditions ? (
        <div
          style={{
            maxWidth: 680,
            margin: '0 auto 12px',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            padding: '8px 12px',
            borderRadius: borderRadius.r10,
            background: colors.primarySoft,
            color: colors.text,
            fontSize: 12,
          }}
        >
          <span>{t('tools_hub_sort_hint')}</span>
          <span aria-live="polite" style={{ color: colors.textTertiary }}>
            {sortStatus}
          </span>
          <button
            type="button"
            onClick={resetEntriesOrder}
            style={{
              marginLeft: 'auto',
              padding: '4px 10px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            {t('tools_hub_sort_reset')}
          </button>
        </div>
      ) : null}

      {hasConditions ? (
        catalogError ? (
          <div data-testid="search_error" style={{ maxWidth: 680, margin: '0 auto' }}>
            <EmptyState
              icon="🔄"
              title={t('tools_hub_search_failed')}
              subtitle={t('tools_hub_search_failed_hint')}
              actionLabel={t('retry')}
              onAction={() => setReloadTick((x) => x + 1)}
            />
          </div>
        ) : (
          <SearchResultsView
            results={results ?? { pets: [], traits: [], skills: [] }}
            filteredFamilies={petFamilies}
            terms={terms}
            catalog={catalog}
            suggestions={aliasSuggestions}
            onPickSuggestion={(name) => {
              setTerms((prev) => (prev.length ? [name, ...prev.slice(0, -1)] : [name]));
              setLoose(false);
            }}
            onOpenPet={(familyId, formId) => go(formId ? `/pets/${familyId}?form=${formId}` : `/pets/${familyId}`)}
            onOpenTrait={(familyId, formId) => go(formId ? `/pets/${familyId}?form=${formId}` : `/pets/${familyId}`)}
            onOpenSkill={(skill) => setSkillDetail(skill)}
            filterSkills={filterSkills}
            filterTraitName={filterTraitName}
            traitOwners={traitOwners}
            onToggleFilterSkill={(skill) =>
              setFilterSkills((prev) => {
                const next = new Map(prev);
                if (next.has(skill.id)) next.delete(skill.id);
                else next.set(skill.id, skill);
                return next;
              })
            }
            onToggleFilterTrait={(name) => setFilterTraitName((prev) => (prev === name ? null : name))}
            loose={loose}
            onLoosen={() => setLoose(true)}
            onRevertLoose={() => setLoose(false)}
            onClearAll={clearAll}
          />
        )
      ) : (
        /* 功能卡片网格：限宽 680 居中；顺序 = 自定义 > 服务端热度推荐 > 静态基线（ADR-386）
           移动端排序态切单列紧凑行（一屏可见 + 边缘自动滚动 + 右侧 40% 空白）；
           桌面/大屏排序态**不切小视图**，保持卡片网格直接拖动（用户 2026-11-22 口径）。
           移动端普通态强制 2 列（grid）：窄屏 flex minWidth 会掉成单列，12 张竖排过长；
           grid 行高由该行最高卡片决定，同行卡片自动等高。 */
        <div
          ref={gridRef}
          data-testid={compactSort ? 'tools_sort_list' : 'tools_entry_grid'}
          style={{
            maxWidth: 680,
            width: compactSort ? '60%' : '100%',
            margin: compactSort ? 0 : '0 auto',
            display: !editMode && isCompact ? 'grid' : 'flex',
            gridTemplateColumns: !editMode && isCompact ? 'repeat(2, minmax(0, 1fr))' : undefined,
            flexDirection: compactSort ? 'column' : 'row',
            flexWrap: compactSort ? 'nowrap' : 'wrap',
            gap: compactSort ? 6 : spacing.sm,
          }}
        >
          {order.map((id, index) => {
            const view = ENTRY_VIEWS[id];
            return (
              <div
                key={id}
                {...getItemBinding(id)}
                role={editMode ? 'button' : undefined}
                tabIndex={editMode ? 0 : undefined}
                aria-label={editMode ? t('tools_hub_drag_aria', { name: t(view.titleKey) }) : undefined}
                style={{
                  position: 'relative',
                  width: compactSort ? '100%' : 180,
                  flexGrow: compactSort ? 0 : 1,
                  minWidth: compactSort ? 0 : 160,
                  borderRadius: compactSort ? borderRadius.r10 : borderRadius.lg,
                  touchAction: editMode ? 'none' : undefined,
                }}
              >
                {compactSort ? (
                  <ToolsSortRow entry={view} index={index} />
                ) : (
                  <ToolsEntryCard entry={view} editMode={editMode} />
                )}
                {editMode && !isCompact ? (
                  <>
                    <span
                      aria-hidden
                      style={{
                        position: 'absolute',
                        top: 6,
                        left: 8,
                        minWidth: 18,
                        height: 18,
                        padding: '0 5px',
                        borderRadius: borderRadius.full,
                        background: colors.primary,
                        color: colors.onPrimary,
                        fontSize: 11,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {index + 1}
                    </span>
                    <span
                      aria-hidden
                      style={{
                        position: 'absolute',
                        top: 4,
                        right: 6,
                        display: 'inline-flex',
                        color: colors.textTertiary,
                      }}
                    >
                      <GripVertical size={16} />
                    </span>
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* 技能详情浮窗（两步交互：先看详情，再由「查看技能图鉴」跳详情页） */}
      {skillDetail ? (
        <SkillDetailPopup
          skill={skillToDetailData(skillDetail)}
          onClose={() => setSkillDetail(null)}
          onOpenDex={() => {
            const id = skillDetail.id;
            setSkillDetail(null);
            go(`/skills/${id}`);
          }}
        />
      ) : null}
    </div>
  );
}
