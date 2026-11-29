/**
 * {t('speed_line_title')}页（忠实复制 Flutter SpeedRankingPage）
 *
 * 结构（对齐 Android 新版样式；2026-09-06 用户裁决保留 Web 样式，不对齐 Flutter 旧版竖向色条）：
 * - 顶部：搜索 + 筛选栏（属性 / 特征 / 查看模式）
 * - 区间列表：每个区间有区头（区间名 + 速度范围 + 数量）与同速分组卡（同速度形态横向瓦片行）
 * - 顶部固定：横向分级色阶条（sticky 5 栏，点击色段滚动到区间；全端宽统一）
 *
 * 数据：speedRanking 数据层（2026-09-03 起排行单位为形态，含首领/变体形态，
 * 对齐 Android/Flutter；特征/属性/搜索逐形态生效，详见 speedRanking.ts）。
 * 头部数量 = 命中形态所属的「家族数」（沿用 speed_line_count_format 文案口径）。
 * - 符合 L1-003（UI 仅渲染，分级在数据层纯函数）
 * - 符合 L1-007/008（样式取自 shared-ui tokens / 区间色阶常量）
 *
 * 速度定位（2026-09-13 用户确认「全量速度线 + 定位标记」口径）：
 * - 搜索**不再过滤列表**：速度线恒为「当前属性 / 特征 / 查看模式」下的全量形态，
 *   被搜命中的形态在列表中高亮；搜索词只用于定位目标与浮窗内容。
 * - 按浮窗当前配置速度（性格档位 + 速度个体）在列表中插入一条定位标记行（虚线行 + 精灵瓦片），
 *   并自动滚动到该标记；浮窗改档位 → 标记实时移动（定位落位算法见 speedCompareCore.locateMarkerSlot）。
 *
 * 瓦片点击 → 速度编辑条 → 头像进图鉴（ADR-314，2026-11-08 用户口径）：
 * - 点击瓦片**不再跳图鉴**，而是以该形态打开速度定位浮窗（= 速度编辑条）；档位回默认；
 * - 图鉴入口只有浮窗头部**头像**（带形态上下文 `?form=`），精灵名不做链接；
 * - 瓦片点击开浮窗**不**抢视口（标记就在刚点的精灵附近）；搜索提交开浮窗仍滚动到标记（既有口径）；
 * - 进入图鉴前把页面态写入内存快照（`data/speedLineReturnState`），返回时一次性还原
 *   筛选 / 搜索词 / 查看模式 / 颠倒 / 清印记 / 浮窗档位 / 滚动位——否则返回即「页面刷新了」。
 *   Android 对称实现，但其页面态本就活在 ViewModel + `rememberLazyListState`，无需快照（ADR-314 §五）。
 */
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, tint, typography, Skeleton, TypeIcon, getTypeColor, getTypeName, SearchFilterBar, Dropdown, allElementTypes, useResponsive, Modal, borderRadius } from '@loyshowdown/shared-ui';
import { loadPetCatalog, petAvatarUrl, FEATURE_OPTIONS, type FeatureKey, type PetFamily } from '../data/petCatalog';
import { buildSpeedRanking, invertSpeedTiers, TIER_LEVELS, TIER_COLORS, type SpeedEntry, type SpeedGroup, type SpeedTier } from '../data/speedRanking';
import { findScrollContainer } from '../utils/scrollContainer';
import {
  MARK_CLEAR_BASIS,
  MARK_CLEAR_BASIS_ALL,
  MARK_CLEAR_TYPES,
  MARK_CLEAR_META,
  type MarkClearType,
} from '../data/markClear';
import { SpeedPositionPanel, type SpeedPanelInitialState } from '../components/speedCompare/SpeedPositionPanel';
import { SpeedCompareDialog } from '../components/speedCompare/SpeedCompareDialog';
import {
  clearSpeedLineReturnSnapshot,
  peekSpeedLineReturnSnapshot,
  resolveSpeedLineTargets,
  saveSpeedLineReturnSnapshot,
  type SpeedLineReturnSnapshot,
} from '../data/speedLineReturnState';
import { useWasmReady } from '../hooks/useWasmReady';
import {
  buildSpeedReference,
  collectFormMatches,
  locateMarkerSlot,
  type PetFormMatch,
  type SpeedPositionInfo,
  type SpeedSideInput,
} from '../core/speedCompareCore';

/** 精灵瓦片 56×56：头像 + 精灵名 + 形态名（小字，有则显）+ 可选特性加成标签/基础速度，
 * 点击以该形态打开速度定位浮窗（ADR-314 D1：不再直跳图鉴；图鉴入口改为浮窗头部头像）。
 * 精灵名与头像同轴居中（2026-09-03：形名用更小字号置于精灵名下方，便于区分同精灵不同形态）。
 * deep-link（2026-09-13 修复）：跳转变携带 `?form={formId}` 定位到本瓦片所示形态。
 * 此前固定跳 `/pets/{id}` 丢形态上下文，PetDetailPage 回落 formIndex=0（首个形态），
 * 导致「速度线看到的是雪山形态、点进去却是另一个形态的技能学习面」的错认（卡瓦重雪山/拟寄生案）。
 * 清印记标记：命中「清/偷取印记」方向的精灵在立绘上叠加可视化符号（见 MarkClearOverlay），
 * 符号显示受 [markClearFilter] 多选控制（对齐 Android MarkClearOverlay）。
 * 搜索高亮：[highlighted] 为真（该形态被当前搜索命中）时立绘描主色环 + 精灵名转主色，便于在全量线中一眼找到。
 * memo 化（2026-09-08 T4）：条目引用稳定时跳过重渲染（弹窗开合等无关状态变化不再重建数百瓦片）。 */
const PetTile = memo(function PetTile({
  entry,
  markClearFilter,
  highlighted,
  onSelect,
}: {
  entry: SpeedEntry;
  markClearFilter: Set<MarkClearType>;
  highlighted: boolean;
  /** 点击瓦片（页面统一处理：以该形态打开速度编辑条；引用须稳定，见各调用点的 useCallback） */
  onSelect: (entry: SpeedEntry) => void;
}) {
  const { t } = useTranslation();
  const { family, form, bonus, baseSpeed, markClearTypes } = entry;
  const [failed, setFailed] = useState(false);
  // 响应式瓦片尺寸（compact<600 移动端收紧 → 信息密度提升：头像 56→44、瓦片宽 76→60、字号降一档）
  const { isCompact } = useResponsive();
  const tileWidth = isCompact ? 60 : 76;
  const imgSize = isCompact ? 44 : 56;
  const nameFontSize = isCompact ? 11 : 12;
  const formFontSize = isCompact ? 9 : 10;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect(entry)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(entry);
        }
      }}
      style={{ width: tileWidth, cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center' }}
    >
      {/* 立绘容器：相对定位，清印记标记叠加层绝对定位覆盖（对齐 Android Box + MarkClearOverlay）；
          搜索命中时描主色环（boxShadow 不占布局，不破坏同行瓦片对齐） */}
      <div
        style={{
          position: 'relative',
          width: imgSize,
          height: imgSize,
          borderRadius: borderRadius.lg,
          boxShadow: highlighted ? `0 0 0 2px ${colors.primary}` : undefined,
        }}
      >
        {(petAvatarUrl(family.name, form)) && !failed ? (
          <img
            src={petAvatarUrl(family.name, form) ?? undefined}
            alt={form.petName}
            loading="lazy"
            decoding="async"
            width={imgSize}
            height={imgSize}
            onError={() => setFailed(true)}
            style={{ width: imgSize, height: imgSize, borderRadius: borderRadius.lg, objectFit: 'cover' }}
          />
        ) : (
          <div
            style={{
              width: imgSize,
              height: imgSize,
              borderRadius: borderRadius.lg,
              background: getTypeColor(form.primaryType).background,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 20,
              fontWeight: 700,
              color: getTypeColor(form.primaryType).color,
            }}
          >
            {form.petName.charAt(0)}
          </div>
        )}
        <MarkClearOverlay types={markClearTypes} filter={markClearFilter} size={imgSize} />
      </div>
      {/* 精灵名（保持原样；与头像同轴居中，超出省略；搜索命中转主色加粗） */}
      <div
        style={{
          marginTop: isCompact ? 2 : 4,
          width: '100%',
          fontSize: nameFontSize,
          fontWeight: highlighted ? 700 : 400,
          color: highlighted ? colors.primary : colors.text,
          textAlign: 'center',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
        title={form.petName}
      >
        {form.petName}
      </div>
      {/* 形态名（同一精灵不同形态靠它区分，如板板壳「蜕皮时的样子」；无形态名的形态不显示） */}
      {form.formName ? (
        <div
          style={{
            marginTop: 1,
            width: '100%',
            fontSize: formFontSize,
            color: colors.textSecondary,
            textAlign: 'center',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
          title={form.formName}
        >
          {form.formName}
        </div>
      ) : null}
      {/* 特性加成标签（仅含特性加成模式且有加成时显示，对齐 Android entry.traitBonusDescription） */}
      {bonus && (
        <div
          style={{
            marginTop: 2,
            fontSize: 10,
            fontWeight: 600,
            textAlign: 'center',
            // 消费 tokens.json v1.6 traitActive/traitActiveBg（shared-ui colors，值逐字对齐
            // Flutter AppColors.traitActive/traitActiveBg，app_colors.dart:765-766）。
            // dark 缺口记录（保留）：暗色下 #E0F2F1 底为亮斑，暗档值待主控裁决（暂随浅色）。
            color: colors.traitActive,
            background: colors.traitActiveBg,
            borderRadius: borderRadius.round,
            padding: '1px 6px',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
          title={bonus.description}
        >
          {bonus.description}
        </div>
      )}
      {/* 特性加成模式下显示基础速度（对齐 Android baseSpeed 展示） */}
      {bonus && baseSpeed != null && (
        <div style={{ marginTop: 1, fontSize: 10, color: colors.textTertiary, textAlign: 'center' }}>
          {t('speed_line_base')} {baseSpeed}
        </div>
      )}
    </div>
  );
});

/** 清印记标记颜色（tokens.json v1.6 markClear 语义色，参考图红，现与 error 同值独立登记便于语义分化；与 Android Tokens.Colors.MarkClear 同源，无暗档随浅色）。 */
const MarkClearColor = colors.markClear;

/**
 * 清印记标记叠加层：在精灵立绘上绘制命中的方向符号（SVG，对齐 Android MarkClearOverlay Canvas）。
 *
 * 仅绘制「形态命中方向 ∩ 当前显示过滤」的标记（[types] 为全量命中，[filter] 为当前多选）。
 * 若过滤后为空则不渲染。viewBox 0 0 100 100 实现符号随瓦片尺寸等比缩放：
 * - SELF（驱散我方）→ 左下到右上斜杠 `/`
 * - ENEMY（驱散/偷取敌方）→ 左上到右下斜杠 `\`
 * - BOTH（驱散双方）→ 圆圈 `○`
 * 笔画宽 ≈ 尺寸的 9%（100 × 0.09 = 9）；圆圈半径 ≈ 尺寸的 40%（100 × 0.4 = 40），对齐 Android 缩放系数。
 */
function MarkClearOverlay({
  types,
  filter,
  size,
}: {
  types: Set<MarkClearType>;
  filter: Set<MarkClearType>;
  size: number;
}) {
  const visible = MARK_CLEAR_TYPES.filter((t) => types.has(t) && filter.has(t));
  if (visible.length === 0) return null;
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
      aria-hidden="true"
    >
      {visible.includes('SELF') && (
        <line x1="0" y1="100" x2="100" y2="0" stroke={MarkClearColor} strokeWidth={9} strokeLinecap="round" />
      )}
      {visible.includes('ENEMY') && (
        <line x1="0" y1="0" x2="100" y2="100" stroke={MarkClearColor} strokeWidth={9} strokeLinecap="round" />
      )}
      {visible.includes('BOTH') && (
        <circle cx="50" cy="50" r="40" fill="none" stroke={MarkClearColor} strokeWidth={9} />
      )}
    </svg>
  );
}

/** 清印记标记多选行：「全部」+ 我方/敌方/双方 三个 chip（多选，可叠加，对齐 Android MarkClearFilterRow）。
 * 「全部」由 [onToggleAll] 全选/取消全选；单项 chip 由 [onToggleDirection] 增删该方向。 */
function MarkClearFilterRow({
  filter,
  onToggleAll,
  onToggleDirection,
}: {
  filter: Set<MarkClearType>;
  onToggleAll: () => void;
  onToggleDirection: (type: MarkClearType) => void;
}) {
  const { t } = useTranslation();
  // 选中态依据清单（替换原灰色说明文本，2026-09-13 需求）：
  // 「全部」= 单行全方向并集（MARK_CLEAR_BASIS_ALL，去重）；部分选中 = 逐方向多行（无合并行）；
  // 空选 = 无依据可呈现，回落原提示文案。
  const basisLines =
    filter.size === MARK_CLEAR_TYPES.length
      ? [t('speed_line_mark_basis_all', { names: MARK_CLEAR_BASIS_ALL.join('、') })]
      : MARK_CLEAR_TYPES.filter((type) => filter.has(type)).map((type) =>
          t('speed_line_mark_basis', {
            label: MARK_CLEAR_META[type].label,
            names: MARK_CLEAR_BASIS[type].join('、'),
          }),
        );
  return (
    <div
      data-testid="mark_clear_filter"
      style={{ display: 'flex', flexDirection: 'column', marginBottom: spacing.md }}
    >
      <span style={{ fontSize: 12, fontWeight: 600, color: colors.textSecondary }}>{t('speed_line_mark_clear')}</span>
      {basisLines.length > 0 ? (
        <div data-testid="mark_clear_basis" style={{ display: 'flex', flexDirection: 'column', marginTop: spacing.xs }}>
          {basisLines.map((line) => (
            <span key={line} style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.6 }}>
              {line}
            </span>
          ))}
        </div>
      ) : (
        <span style={{ fontSize: 11, color: colors.textTertiary, marginTop: spacing.xs }}>
          {t('speed_line_mark_clear_hint')}
        </span>
      )}
      <div style={{ display: 'flex', gap: spacing.xs, marginTop: spacing.xs, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={onToggleAll}
          style={{
            border: `1px solid ${filter.size === MARK_CLEAR_TYPES.length ? colors.primary : colors.border}`,
            background: filter.size === MARK_CLEAR_TYPES.length ? colors.primarySoft ?? colors.primary : colors.surface,
            color: filter.size === MARK_CLEAR_TYPES.length ? colors.primary : colors.textSecondary,
            borderRadius: borderRadius.round,
            padding: '4px 12px',
            fontSize: 12,
            cursor: 'pointer',
          }}
        >
          {t('speed_line_mark_all')}
        </button>
        {MARK_CLEAR_TYPES.map((type) => {
          const meta = MARK_CLEAR_META[type];
          const selected = filter.has(type);
          return (
            <button
              key={type}
              type="button"
              onClick={() => onToggleDirection(type)}
              style={{
                border: `1px solid ${selected ? colors.primary : colors.border}`,
                background: selected ? colors.primarySoft ?? colors.primary : colors.surface,
                color: selected ? colors.primary : colors.textSecondary,
                borderRadius: borderRadius.round,
                padding: '4px 12px',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {meta.label} {meta.symbol}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 横向分级色阶条（速度线页统一色条，全端宽生效）：sticky 吸附顶部，5 区间均分一行，点击跳转区间。
 * 信息密度改善：不占用固定侧列，把横向空间全部让给精灵列表（对齐 Android SpeedTierColorBar 新版样式）。
 * 2026-09-06 用户裁决：保留 Web 新版样式，不对齐 Flutter 旧版竖向色条（无常驻滑块/滚动同步）。
 * 2026-11-05：改为**按传入 tiers 顺序**渲染（不再固定 TIER_LEVELS 高→低），
 * 使「颠倒速度」视图下色阶条与列表同为低速→高速（色段与区间一一对应，点击跳转不错位）。 */
function HorizontalTierBar({ tiers }: { tiers: SpeedTier[] }) {
  const scrollToTier = (level: string) => {
    document.getElementById(`tier-${level}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // 空结果时按等级占位（防止色条空白；与列表分支互斥，正常不触发）
  const rows: SpeedTier[] = tiers.length > 0
    ? tiers
    : TIER_LEVELS.map((t) => ({ level: t.level, label: t.label, groups: [], minSpeed: 0, maxSpeed: 0, formCount: 0 }));
  return (
    <div
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 20,
        display: 'flex',
        gap: 4,
        background: colors.background,
        padding: '8px 0',
      }}
    >
      {rows.map((tier) => (
        <div
          key={tier.level}
          role="button"
          tabIndex={0}
          onClick={() => scrollToTier(tier.level)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              scrollToTier(tier.level);
            }
          }}
          style={{
            flex: 1,
            borderRadius: borderRadius.r6,
            background: TIER_COLORS[tier.level],
            color: '#FFFFFF',
            textAlign: 'center',
            cursor: 'pointer',
            padding: '6px 2px',
            fontSize: 11,
            fontWeight: 600,
            userSelect: 'none',
          }}
        >
          {tier.label}
          <div style={{ fontSize: 10, fontWeight: 400, opacity: 0.9, marginTop: 1 }}>
            {tier.formCount > 0 ? `${tier.minSpeed}-${tier.maxSpeed}` : ''}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 同速分组卡（2026-09-08 T4 性能对齐 Flutter _TierListView 懒构建）：
 * - memo 化：条目/筛选引用稳定时跳过重渲染（无关状态变化不再重建全部瓦片元素）；
 * - content-visibility: auto + contain-intrinsic-size：视口外的卡片跳过布局与绘制，
 *   首屏只渲染可视区（对齐 Flutter ListView.builder 仅构建可见条目；首次渲染后浏览器
 *   记住实际高度，滚动条不再跳动；WebView2/Chromium 与 Firefox 125+ 支持，旧内核优雅降级为全量渲染）。 */
const GroupCard = memo(function GroupCard({
  group,
  tierColor,
  isCompact,
  markClearFilter,
  highlightedKeys,
  onSelect,
}: {
  group: SpeedGroup;
  tierColor: string;
  isCompact: boolean;
  markClearFilter: Set<MarkClearType>;
  /** 搜索命中的形态 key 集合（`家族id-形态id`），命中瓦片高亮；引用变化才触发重渲染 */
  highlightedKeys: Set<string>;
  /** 瓦片点击（引用须稳定，否则 memo 失效） */
  onSelect: (entry: SpeedEntry) => void;
}) {
  const { t } = useTranslation();
  const tiles = group.entries.map((e) => (
    <PetTile
      key={`${e.family.id}-${e.form.formId}-${e.bonus ? e.bonus.traitName + e.bonus.description : 'base'}`}
      entry={e}
      markClearFilter={markClearFilter}
      highlighted={highlightedKeys.has(`${e.family.id}-${e.form.formId}`)}
      onSelect={onSelect}
    />
  ));
  const virtualStyle: React.CSSProperties = {
    contentVisibility: 'auto',
    containIntrinsicSize: 'auto 150px',
  };
  if (isCompact) {
    /* 移动端（compact）：速度值独立成行 + 瓦片铺满整卡 —— 速度不再占左侧 56px 列，
     * 瓦片横向利用率最大化，一行可放 4~5 只（信息密度提升的核心）。 */
    return (
      <div
        style={{
          ...virtualStyle,
          background: colors.surface,
          borderRadius: borderRadius.r14,
          border: `1px solid ${colors.border}`,
          padding: '8px 10px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 2 }}>
          <span style={{ fontSize: 18, fontWeight: 700, color: tierColor }}>{group.speed}</span>
          <span style={{ fontSize: 11, color: colors.textTertiary }}>
            {t('speed_line_pet_count', { count: group.entries.length })}
          </span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{tiles}</div>
      </div>
    );
  }
  /* 桌面端：速度值占左侧 56px 列 + 瓦片靠右（保留原布局） */
  return (
    <div
      style={{
        ...virtualStyle,
        background: colors.surface,
        borderRadius: borderRadius.r14,
        border: `1px solid ${colors.border}`,
        padding: '10px 12px',
        display: 'flex',
        alignItems: 'flex-start',
        gap: spacing.md,
      }}
    >
      <span
        style={{
          width: 56,
          flexShrink: 0,
          fontSize: 16,
          fontWeight: 700,
          color: tierColor,
          paddingTop: 8,
        }}
      >
        {group.speed}
        <span style={{ display: 'block', fontSize: 10, fontWeight: 400, color: colors.textTertiary }}>
          {t('speed_line_pet_count', { count: group.entries.length })}
        </span>
      </span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{tiles}</div>
    </div>
  );
});

/** 速度线页 */
export default function SpeedRankingPage() {
  const { t } = useTranslation();
  const { isCompact } = useResponsive();
  const navigate = useNavigate();
  /**
   * 「从图鉴返回」快照（ADR-314 D3）：进图鉴前由本页写入，返回挂载时读出还原。
   * 用 `undefined` 作「尚未读取」哨兵 —— StrictMode 下渲染体会跑两遍，但 `peek` 无副作用，
   * 两遍读到同一对象；真正消费（`clear`）放在挂载 effect 里，保证只还原一次。
   */
  const restoreRef = useRef<SpeedLineReturnSnapshot | null | undefined>(undefined);
  if (restoreRef.current === undefined) restoreRef.current = peekSpeedLineReturnSnapshot();
  const restore = restoreRef.current;
  const [catalog, setCatalog] = useState<PetFamily[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(restore?.query ?? '');
  const [typeFilter, setTypeFilter] = useState<string | null>(restore?.typeFilter ?? null);
  /** 特征筛选（对齐 Flutter PetFeatureFilter；默认最高阶*/
  const [featureFilter, setFeatureFilter] = useState<FeatureKey>(restore?.featureFilter ?? 'highestStage');
  /** 查看模式（基础速度 / 含特性加成，特性加成表见 traitSpeedBonusPreview.ts，对齐 Android/Flutter） */
  const [viewMode, setViewMode] = useState<'base' | 'trait'>(restore?.viewMode ?? 'base');
  /** damage-core WASM 就绪信号：特性加成查询走同步缓存读，未就绪静默返空；
   *  就绪必须作为 useMemo 依赖参与重算，否则首次计算落在加载完成前会永远按无加成展示 */
  const wasmReady = useWasmReady();
  /** 公式说明弹窗（对齐 Flutter AppBar info 图标 → _showFormulaDialog） */
  const [formulaOpen, setFormulaOpen] = useState(false);
  /** 清印记标记多选过滤（默认全选；用户选择显示哪些方向标记，对齐 Android markClearFilter） */
  const [markClearFilter, setMarkClearFilter] = useState<Set<MarkClearType>>(
    () => new Set(restore?.markClearTypes ?? MARK_CLEAR_TYPES),
  );
  /** 速度定位浮窗：搜索回车命中的形态（多个形态可切换；null = 该来源未开浮窗） */
  const [positionMatches, setPositionMatches] = useState<PetFormMatch[] | null>(null);
  /** 速度定位浮窗：点击瓦片直选的目标形态（ADR-314 D1；与搜索命中互斥，点击即顶掉搜索结果） */
  const [panelTarget, setPanelTarget] = useState<PetFormMatch | null>(null);
  /** 浮窗初值（仅「从图鉴返回」还原时非空；新开浮窗一律置空 → 档位回默认） */
  const [panelInit, setPanelInit] = useState<SpeedPanelInitialState | null>(null);
  /** 浮窗当前定位（形态 + 配置速度；由浮窗上报，null = 无定位标记）。
   * 页面据此在全量速度线上插定位标记行（标记行随档位实时移动，必要时滚动过去）。 */
  const [positionInfo, setPositionInfo] = useState<SpeedPositionInfo | null>(null);
  /** 速度两两对比弹窗（从定位浮窗进入） */
  const [compareOpen, setCompareOpen] = useState(false);
  /** 对比弹窗 A 侧初值（由定位浮窗带入其当前配置） */
  const [compareInitialA, setCompareInitialA] = useState<SpeedSideInput | null>(null);
  /** 颠倒速度（2026-11-05 用户需求：下赛季「颠倒速度」机制下的倒序展示）。
   * 纯展示开关：档位与同档分组整体镜像（低速在前），筛选 / 搜索 / 定位 / 对比口径一律不变。
   * 刻意不持久化：这是「对局 / 赛季场景」状态而非 UI 偏好，重进页面默认按常规（快→慢）；
   * 唯一例外是「进图鉴后返回」的同一浏览过程（ADR-314 D3，内存一次性快照，仍不落盘）。 */
  const [inverted, setInverted] = useState(restore?.inverted ?? false);

  /** 浮窗展示目标：瓦片直选优先，其次搜索命中 */
  const panelMatches = useMemo<PetFormMatch[] | null>(
    () => (panelTarget ? [panelTarget] : positionMatches),
    [panelTarget, positionMatches],
  );
  /** 浮窗挂载键：目标首个形态变化即重挂（档位回默认，对齐 2026-09-13 口径） */
  const panelKey = panelMatches && panelMatches.length > 0
    ? `${panelMatches[0].family.id}-${panelMatches[0].form.formId}`
    : null;

  /** 单个方向 chip 增删（对齐 Android toggleMarkClearDirection）。 */
  const toggleMarkClearDirection = (type: MarkClearType) => {
    setMarkClearFilter((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  };

  /** 「全部」chip：当前全选则取消全选，否则全选（对齐 Android toggleMarkClearAll）。 */
  const toggleMarkClearAll = () => {
    setMarkClearFilter((prev) =>
      prev.size === MARK_CLEAR_TYPES.length ? new Set<MarkClearType>() : new Set(MARK_CLEAR_TYPES),
    );
  };

  useEffect(() => {
    loadPetCatalog()
      .then(setCatalog)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  /** 分级结果（数据层纯函数）：排行单位为形态（含首领/变体），属性/特征逐形态生效，特性加成按查看模式叠加。
   * 刻意不含搜索关键字（2026-09-13 用户确认口径）：搜索不再过滤速度线，恒为全量线，
   * 命中形态改为在列表中高亮 + 插定位标记行；搜索词只用于选定位目标与浮窗内容。 */
  const rawTiers = useMemo(
    () =>
      catalog
        ? buildSpeedRanking(catalog, {
            type: typeFilter,
            feature: featureFilter,
            traitBonus: viewMode === 'trait',
          })
        : [],
    [catalog, typeFilter, featureFilter, viewMode, wasmReady],
  );

  /** 页面渲染用的档位序列：颠倒速度时整体镜像（低速在前），否则保持降序原序。
   * 下游（色阶条 / 列表 / 定位标记 / 计数 / 预加载）统一消费 `tiers`，故只有这一处分叉。 */
  const tiers = useMemo(() => (inverted ? invertSpeedTiers(rawTiers) : rawTiers), [rawTiers, inverted]);

  /** 命中形态所属的家族数（头部计数沿用「家族」文案口径；首领形态与主形态同族计 1） */
  const familyCount = useMemo(() => {
    const ids = new Set<number>();
    for (const tier of tiers) {
      for (const g of tier.groups) {
        for (const e of g.entries) ids.add(e.family.id);
      }
    }
    return ids.size;
  }, [tiers]);

  /** 满速参照轴（速度定位用）：当前属性 / 特征 / 查看模式筛选下的全量精灵满速降序列表。
   * 刻意不含搜索关键字（搜索命中的精灵是「被定位的对象」，不是参照范围），详见 speedCompareCore.buildSpeedReference */
  const reference = useMemo(
    () =>
      catalog
        ? buildSpeedReference(catalog, { type: typeFilter, feature: featureFilter, traitBonus: viewMode === 'trait' })
        : [],
    [catalog, typeFilter, featureFilter, viewMode, wasmReady],
  );

  /** 浮窗上报当前定位（形态 + 配置速度）：更新标记行落位与滚动目标。
   * useCallback 稳定引用（浮窗内 useEffect 依赖它，引用不稳会反复上报）。 */
  const handlePositionChange = useCallback((position: SpeedPositionInfo) => {
    setPositionInfo(position);
  }, []);

  /** 定位标记落位：按当前配置速度求「标记行插在哪个区间的哪个分组之前」
   * （纯函数在 core/speedCompareCore.locateMarkerSlot；基于页面实际渲染的分组速度，
   * 故特性加成查看模式下与线上显示速度同源）。颠倒速度视图下比较方向随之镜像。 */
  const markerSlot = useMemo(
    () => (positionInfo ? locateMarkerSlot(tiers, positionInfo.speed, inverted) : null),
    [tiers, positionInfo, inverted],
  );
  /** 落位标识（区间-分组）：仅当标记跨分组移动时滚动，同分组内改档位只移动数值不抖动视口 */
  const markerSlotKey = markerSlot ? `${markerSlot.tierIndex}-${markerSlot.groupIndex}` : null;

  /** 标记行「拒绝自动滚动」闸（ADR-314 D4）：瓦片点击开浮窗（标记就落在刚点的精灵附近，
   * 再滚一次是无意义跳动）与「从图鉴返回」还原（滚动位由快照还原）时置位，由下一次落位变化消费。
   * 若本次开浮窗未改变落位（同区间同分组），闸会留到下一次跨分组移动被吞一次——代价仅是「少滚一次」，
   * 换取实现不依赖时序（不用 setTimeout / 帧对齐）。 */
  const markerScrollSilentRef = useRef<boolean>(restore != null);
  const markerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!markerSlotKey) return;
    if (markerScrollSilentRef.current) {
      markerScrollSilentRef.current = false;
      return;
    }
    markerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [markerSlotKey]);

  /** 浮窗目标形态的 key 集合（`家族id-形态id`）：全量线上高亮这些瓦片（头像描主色环 + 名字转主色）。
   * 搜索命中与瓦片直选**同源**（ADR-314 D5）：被浮窗指向的那只 = 用户正在编辑的那只。 */
  const highlightedKeys = useMemo(() => {
    const keys = new Set<string>();
    if (!panelMatches) return keys;
    for (const m of panelMatches) keys.add(`${m.family.id}-${m.form.formId}`);
    return keys;
  }, [panelMatches]);

  /** 定位标记行的展示条目（复用 PetTile 渲染契约）；标记行只表达「位置」，故不带清印记标记 */
  const markerEntry = useMemo<SpeedEntry | null>(
    () =>
      positionInfo
        ? {
            family: positionInfo.family,
            form: positionInfo.form,
            bonus: null,
            speed: positionInfo.speed,
            baseSpeed: positionInfo.speed,
            markClearTypes: new Set<MarkClearType>(),
          }
        : null,
    [positionInfo],
  );

  /** 页面根节点：仅用于向上找壳层滚动容器（进入图鉴时读 scrollTop、返回时写回） */
  const pageRef = useRef<HTMLDivElement | null>(null);

  /** 关闭浮窗：清快照初值、定位标记与自动滚动闸 */
  const handleClosePanel = useCallback(() => {
    markerScrollSilentRef.current = false;
    setPositionMatches(null);
    setPanelTarget(null);
    setPanelInit(null);
    setPositionInfo(null);
  }, []);

  /** 点击瓦片：以该形态打开速度编辑条（ADR-314 D1——不跳图鉴、不抢视口、档位回默认） */
  const handleTileSelect = useCallback((entry: SpeedEntry) => {
    markerScrollSilentRef.current = true;
    setPositionMatches(null);
    setPanelInit(null);
    setPanelTarget({ family: entry.family, form: entry.form });
  }, []);

  /** 搜索回车提交：刷新列表（沿用原口径）后，把命中形态交给速度定位浮窗（无命中则关闭浮窗）。 */
  const handleSearchSubmit = (value: string) => {
    setQuery(value);
    if (!catalog) return;
    const matches = collectFormMatches(catalog, value, {
      type: typeFilter,
      feature: featureFilter,
      traitBonus: viewMode === 'trait',
    });
    // 搜索开浮窗仍滚动到定位标记（2026-09-13 既有口径）；瓦片点击则相反（D4）
    markerScrollSilentRef.current = false;
    setPanelTarget(null);
    setPanelInit(null);
    setPositionMatches(matches.length > 0 ? matches : null);
    if (matches.length === 0) setPositionInfo(null);
  };

  /** 浮窗头部头像 → 图鉴（ADR-314 D2/D3）：先落页面态快照（含滚动位），再带形态上下文跳转。 */
  const handleOpenDetail = useCallback(
    (side: SpeedSideInput, index: number) => {
      const scroller = findScrollContainer(pageRef.current);
      saveSpeedLineReturnSnapshot({
        query,
        typeFilter,
        featureFilter,
        viewMode,
        inverted,
        markClearTypes: [...markClearFilter],
        panel:
          panelMatches && panelMatches.length > 0
            ? {
                source: panelTarget ? 'tile' : 'search',
                targets: panelMatches.map((m) => ({ familyId: m.family.id, formId: m.form.formId })),
                index,
                natureLevel: side.natureLevel,
                ivUserView: side.ivUserView,
                bonus: side.bonus,
              }
            : null,
        scrollTop: scroller ? scroller.scrollTop : 0,
      });
      navigate(`/pets/${side.family.id}?form=${side.form.formId}`);
    },
    [query, typeFilter, featureFilter, viewMode, inverted, markClearFilter, panelMatches, panelTarget, navigate],
  );

  /** 快照消费（ADR-314 D3）：挂载即清，保证「返回」只还原一次；
   * 之后从工具 Hub / 底栏再次进入速度线仍是默认态（不把场景态沉淀成偏好）。 */
  useEffect(() => {
    clearSpeedLineReturnSnapshot();
  }, []);

  /** 还原浮窗目标：快照只存 id，须等图鉴目录就绪后解析（数据热更后缺失项静默跳过）。 */
  const restoreAppliedRef = useRef(false);
  useEffect(() => {
    if (!restore || restoreAppliedRef.current || !catalog) return;
    restoreAppliedRef.current = true;
    const panel = restore.panel;
    if (!panel) return;
    const matches = resolveSpeedLineTargets(catalog, panel.targets);
    if (matches.length === 0) return;
    setPanelInit({
      index: panel.index,
      natureLevel: panel.natureLevel,
      ivUserView: panel.ivUserView,
      bonus: panel.bonus,
    });
    if (panel.source === 'search') setPositionMatches(matches);
    else setPanelTarget(matches[0]);
  }, [catalog, restore]);

  /** 还原滚动位：等列表内容渲染完再写回（壳层 `<main>` 是滚动容器，页面自身不滚动）。 */
  useEffect(() => {
    if (!restore || !catalog) return;
    const scroller = findScrollContainer(pageRef.current);
    if (!scroller) return;
    const raf = requestAnimationFrame(() => {
      scroller.scrollTop = restore.scrollTop;
    });
    return () => cancelAnimationFrame(raf);
  }, [catalog, restore]);

  /** 立绘预加载（对齐 Flutter _precacheTierSprites：数据就绪后后台填充图片缓存，
   * 滚动时立绘直接命中缓存不再逐张解码卡顿；按形态去重防重复预热） */
  useEffect(() => {
    if (!catalog) return;
    const seen = new Set<string>();
    for (const tier of tiers) {
      for (const g of tier.groups) {
        for (const e of g.entries) {
          const key = `${e.family.id}-${e.form.formId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const url = petAvatarUrl(e.family.name, e.form);
          if (url) {
            const img = new Image();
            img.src = url;
          }
        }
      }
    }
  }, [catalog, tiers]);

  /** 定位标记行（虚线主色框 + 精灵瓦片 + 当前配置速度）：插在 [markerSlot] 指定的分组之前。
   * 视觉刻意区别于普通同速分组卡 —— 它不是「满速线上的名次」，而是「你当前配置的速度落点」。 */
  const markerRow =
    markerEntry && positionInfo ? (
      <div
        ref={markerRef}
        data-testid="speed_position_marker"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.md,
          border: `1px dashed ${colors.primary}`,
          background: tint(colors.primary, 8),
          borderRadius: borderRadius.r14,
          padding: '8px 12px',
          scrollMarginTop: 72,
        }}
      >
        <PetTile entry={markerEntry} markClearFilter={markClearFilter} highlighted onSelect={handleTileSelect} />
        <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: colors.primary }}>
            {t('speed_line_position_marker')}
          </span>
          <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('speed_line_position_marker_hint')}</span>
        </div>
        <span style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 20, fontWeight: 700, color: colors.primary }}>
          {positionInfo.speed}
        </span>
      </div>
    ) : null;

  if (error) {
    return (
      <div style={{ padding: spacing.lg, textAlign: 'center', color: colors.error }}>
        {t('loading')} {error}
      </div>
    );
  }

  return (
    <div ref={pageRef} style={{ padding: '16px 16px 0' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: spacing.md }}>
        <h1 style={{ ...typography.h1, color: colors.text }}>{t('speed_line_title')}</h1>
        <span style={{ ...typography.bodySmall, color: colors.textSecondary }}>
          {catalog ? t('speed_line_count_format', { count: familyCount }) : t('loading')}
        </span>
        {/* 公式说明入口（对齐 Flutter AppBar actions info_outline IconButton，tooltip 公式说明） */}
        <button
          type="button"
          data-testid="speed_formula_info"
          aria-label={t('speed_line_formula_tooltip')}
          title={t('speed_line_formula_tooltip')}
          onClick={() => setFormulaOpen(true)}
          style={{
            marginLeft: 'auto',
            alignSelf: 'center',
            width: 32,
            height: 32,
            flexShrink: 0,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: '50%',
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.textSecondary,
            cursor: 'pointer',
            fontSize: 16,
            fontStyle: 'normal',
            fontWeight: 600,
            fontFamily: 'Georgia, serif',
          }}
        >
          i
        </button>
      </div>

      {/* 顶部筛选栏（搜索 + 属性 + 特征 + 查看模式） */}
      <div data-testid="toolbar" style={{ display: 'flex', gap: spacing.sm, marginBottom: spacing.lg, flexWrap: 'wrap', alignItems: 'center' }}>
        <div data-testid="search_field" style={{ flex: '1 1 200px', minWidth: 0 }}>
          <SearchFilterBar value={query} placeholder={t('speed_search_hint')} clearLabel={t('search_clear')} onChange={setQuery} onSubmit={handleSearchSubmit} />
        </div>
        <div data-testid="type_filter" style={{ flexShrink: 0 }}>
          <Dropdown
            value={typeFilter ?? ''}
            /* ui.md §3.3：属性选项必须「TypeIcon + 中文名」，禁止纯文字 ⇒ 每项带 leading 图标（行内 16px） */
            options={[{ value: '', label: t('speed_line_all_types') }, ...allElementTypes.map((tp) => ({ value: tp, label: getTypeName(t, tp), leading: <TypeIcon type={tp} size={16} /> }))]}
            onChange={(v) => setTypeFilter(v || null)}
          />
        </div>
        {/* 特征筛选（「不限」= 真正不限全部形态参与排名；选「最高阶」时仅最高阶） */}
        <div data-testid="feature_filter" style={{ flexShrink: 0 }}>
          <Dropdown
            value={featureFilter}
            options={FEATURE_OPTIONS}
            onChange={(v) => setFeatureFilter(v as FeatureKey)}
          />
        </div>
        {/* 查看模式（基础速度 / 含特性加成；特性加成表 traitSpeedBonusPreview.ts，对齐 Android/Flutter） */}
        <div data-testid="view_mode" style={{ flexShrink: 0 }}>
          <Dropdown
            value={viewMode}
            options={[
              { value: 'base', label: t('speed_line_base_speed') },
              { value: 'trait', label: t('speed_line_with_trait') },
            ]}
            onChange={(v) => setViewMode(v === 'trait' ? 'trait' : 'base')}
          />
        </div>
        {/* 颠倒速度开关（2026-11-05）：下赛季「颠倒速度」机制下，速度线改为低速在前（慢者先手）。
            纯展示变换，不影响筛选 / 搜索 / 定位 / 对比口径；不持久化（场景状态，重进默认常规序）。 */}
        <button
          type="button"
          data-testid="speed_invert_toggle"
          aria-pressed={inverted}
          title={inverted ? t('speed_line_invert_on_hint') : t('speed_line_invert_hint')}
          onClick={() => setInverted((v) => !v)}
          style={{
            flexShrink: 0,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '6px 12px',
            borderRadius: borderRadius.round,
            border: `1px solid ${inverted ? colors.primary : colors.border}`,
            background: inverted ? tint(colors.primary, 10) : colors.surface,
            color: inverted ? colors.primary : colors.textSecondary,
            cursor: 'pointer',
            fontSize: 13,
            fontWeight: inverted ? 600 : 400,
          }}
        >
          <span aria-hidden="true" style={{ fontSize: 12, lineHeight: 1 }}>⇅</span>
          {t('speed_line_invert')}
        </button>
        {(query || typeFilter || featureFilter !== 'highestStage') && (
          <span
            data-testid="clear_filter"
            role="button"
            tabIndex={0}
            onClick={() => {
              setQuery('');
              setTypeFilter(null);
              setFeatureFilter('highestStage');
              // 搜索词被清空 → 定位目标与定位标记一并清除（浮窗关闭，含瓦片直选来源）
              handleClosePanel();
            }}
            style={{ fontSize: 13, color: colors.primary, cursor: 'pointer', flexShrink: 0 }}
          >
            {t('speed_line_clear_filter')}          </span>
        )}
      </div>

      {/* 清印记标记多选（全部 + 我方/敌方/双方；默认全选显示。UI 仅过滤叠加符号，方向判定在数据层） */}
      <MarkClearFilterRow filter={markClearFilter} onToggleAll={toggleMarkClearAll} onToggleDirection={toggleMarkClearDirection} />

      {!catalog ? (
        /* 骨架屏（对齐 Flutter _buildSkeletonGroups）*/
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} style={{ background: colors.surface, borderRadius: borderRadius.xl, padding: 16 }}>
              <Skeleton width="30%" height={16} />
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                {Array.from({ length: 5 }, (_, j) => (
                  <div key={j} style={{ width: 64 }}>
                    <Skeleton circle width={56} />
                    <div style={{ marginTop: 4 }}>
                      <Skeleton width={48} height={10} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : tiers.every((t) => t.groups.length === 0) ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textTertiary, fontSize: 13 }}>
          {t('speed_line_no_match')}        </div>
      ) : (
        /* 分级色阶条：顶部固定横向 5 栏（全端宽统一新版样式；2026-09-06 用户裁决保留 Web 样式，不对齐 Flutter 竖向色条） */
        <div>
          <div style={{ minWidth: 0 }}>
            <HorizontalTierBar tiers={tiers} />
            {/* 区间列表 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
              {tiers.map((tier, tierIndex) => {
                if (tier.groups.length === 0) return null;
                /* 定位标记行是否落在本区间（落在分组 [groupIndex] 之前；= groups.length 表示追加到区间末尾） */
                const markerInTier = markerSlot && markerSlot.tierIndex === tierIndex ? markerSlot.groupIndex : -1;
                return (
                  <div key={tier.level} id={`tier-${tier.level}`} data-testid="tier_group" style={{ scrollMarginTop: 56 }}>
                    {/* 区间区头（对齐 Flutter _TierHeader） */}
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.md, marginBottom: spacing.sm }}>
                      <span
                        style={{
                          padding: '4px 14px',
                          borderRadius: borderRadius.round,
                          background: TIER_COLORS[tier.level],
                          color: '#FFFFFF',
                          fontSize: 13,
                          fontWeight: 600,
                        }}
                      >
                        {tier.label}
                      </span>
                      <span style={{ fontSize: 13, color: colors.textSecondary }}>
                        {t('speed_line_tier_format', { min: tier.minSpeed, max: tier.maxSpeed, count: tier.formCount })}
                      </span>
                    </div>
                    {/* 同速分组卡（memo + content-visibility 虚拟化，见 GroupCard）；定位标记行插在其落位分组之前 */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
                      {tier.groups.map((g, gi) => (
                        <Fragment key={g.speed}>
                          {markerInTier === gi ? markerRow : null}
                          <GroupCard
                            group={g}
                            tierColor={TIER_COLORS[tier.level]}
                            isCompact={isCompact}
                            markClearFilter={markClearFilter}
                            highlightedKeys={highlightedKeys}
                            onSelect={handleTileSelect}
                          />
                        </Fragment>
                      ))}
                      {markerInTier === tier.groups.length ? markerRow : null}
                    </div>
                </div>
              );
            })}
          </div>
        </div>
        </div>
      )}

      {/* 公式说明弹窗（对齐 Flutter _showFormulaDialog：标题「速度线公式」+ 逐行说明 + 知道了） */}
      <Modal
        open={formulaOpen}
        onClose={() => setFormulaOpen(false)}
        title={t('speed_line_formula_title')}
        maxWidth={520}
        footer={
          <button
            type="button"
            onClick={() => setFormulaOpen(false)}
            style={{
              padding: '8px 20px',
              borderRadius: borderRadius.md,
              border: 'none',
              background: colors.primary,
              color: '#FFF',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            {t('speed_line_formula_ok')}
          </button>
        }
      >
        <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.9 }}>
          <div>{t('speed_line_formula_nature')}</div>
          <div>{t('speed_line_formula_iv')}</div>
          <div>{t('speed_line_formula_other')}</div>
          <div style={{ marginTop: 12, fontWeight: 600 }}>{t('speed_line_formula_heading')}</div>
          <div>{t('speed_line_formula_expr')}</div>
          <div style={{ marginTop: 12 }}>{t('speed_line_formula_ranking')}</div>
          <div>{t('speed_line_formula_form_strategy')}</div>
          <div>{t('speed_line_formula_highest_stage')}</div>
          <div style={{ marginTop: 12 }}>{t('speed_line_formula_binning')}</div>
          <div>{t('speed_line_formula_view_mode')}</div>
        </div>
      </Modal>

      {/* 速度定位浮窗（= 用户所说的「速度编辑的条」，置顶横条，视觉对齐队伍编辑页技能详情浮窗）：
          两个入口——①搜索命中（多形态可切换，开窗即滚动到定位标记）；②点击速度线瓦片（ADR-314，单形态、不抢视口）。
          key 随目标首个形态变化 → 换目标即重置档位；还原时由 initialState 带入档位（从图鉴返回）。
          浮窗经 onPositionChange 上报当前定位（形态 + 配置速度）→ 页面插定位标记行；
          经 onOpenDetail（头部头像）进图鉴，进入前页面落返回快照。 */}
      {panelMatches && panelMatches.length > 0 ? (
        <SpeedPositionPanel
          key={panelKey ?? undefined}
          matches={panelMatches}
          reference={reference}
          initialState={panelInit ?? undefined}
          onCompare={(side) => {
            setCompareInitialA(side);
            setCompareOpen(true);
          }}
          onPositionChange={handlePositionChange}
          onOpenDetail={handleOpenDetail}
          onClose={handleClosePanel}
        />
      ) : null}

      {/* 速度两两对比弹窗（从定位浮窗进入，A 侧预填浮窗当前配置；B 侧搜索选择） */}
      <SpeedCompareDialog
        open={compareOpen}
        onClose={() => setCompareOpen(false)}
        families={catalog ?? []}
        initialA={compareInitialA}
      />
    </div>
  );
}
