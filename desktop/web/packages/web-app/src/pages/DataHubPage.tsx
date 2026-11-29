/**
 * 数据 Hub（工具页「数据」入口）
 *
 * - 2 个主 Tab：精灵 / 阵容（默认精灵）
 * - 精灵 Tab：子 Tab（梯度 / 胜率&使用率 / 综合评价 / 社区评级）+ 时间筛选（赛季/7天/1个月）
 *   - 综合评价排行 Tab 为本地离线评价排行（public/data/evaluation_ranking.json），无时间维度，独立渲染
 *   - 社区评级 Tab（ADR-075）为服务端特性评级分布（五档 + 改票），无时间维度，独立渲染
 * - 阵容 Tab：子 Tab（梯度 / 胜率&使用率）+ 时间筛选
 * - 数据通道（2026-08-22 接入）：对齐 Flutter petUsageProvider / teamCompositionsProvider / seasonsProvider，
 *   调用服务端 GET /analytics/seasons、pets、teams
 * - 梯度：综合评分百分位划分 T0/T1/T2/T3（pet_tier_calculator / team_tier_calculator）
 * - 胜率&使用率：表格（精灵/胜率/使用率，列头可点击排序）
 * - 阵容侧（D6，对齐 Flutter data_hub_page 1230-1318）：梯度分组带百分位说明 + 阵容行
 *   （排名/梯度徽标/样本不足标记/共鸣魔法/使用次数/平滑胜率文案「平滑X% 原Y%」/头像行）；
 *   胜率&使用率为阵容行列表（服务端顺序=使用次数降序，行带徽标或样本不足标记）
 * - 精灵侧（D7）：梯度项头像48+名称、表格行头像36、排名前3加粗着色
 * - 加载失败或空数据：清空态「暂无数据」
 * ✅ 符合 L1-003（UI 仅渲染，数据经 analyticsApi 收口）、L1-007/008（样式取 shared-ui 令牌）
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, typography, HarmonyCard, EmptyState, PetAvatar, borderRadius } from '@loyshowdown/shared-ui';
import { analyticsApi, skillUsageApi, petConfigApi, type PetUsageEntry, type PetUsageMeta, type TeamCompositionEntry, type TeamCompositionMeta, type TeamSkeletonEntry, type SkillUsageResponse, type PetConfigResponse, type TimeRange as ApiTimeRange, type SeasonEntry } from '../api/analytics';
import { calculatePetTiers, calculateTeamTiers, smoothedTeamWinRate, type TierLevel } from '../data/tierCalculator';
import { TEAM_LOW_FREQ_THRESHOLD, teamRankFor } from '../data/teamRanking';
import { TEAM_TIER_MIN_GAMES } from '../data/tierCalculator';
import { loadPetCatalog, petAvatarUrlByDisplayName } from '../data/petCatalog';
import { SourceLineupsModal } from '../components/SourceLineupsModal';
import { DataProvenanceBar } from '../components/DataProvenanceBar';
import { TeamVariantsModal } from '../components/TeamVariantsModal';
import { groupTeamVariants, type TeamVariantGroup } from '../data/teamVariantGrouping';
import EvaluationRankingView from '../components/EvaluationRankingView';
import { Navigate } from 'react-router-dom';
import { MatchupView } from './MatchupView';

type MainTab = 'pets' | 'teams' | 'skills';
type SubTab = 'tier' | 'usage' | 'matchup' | 'evaluation';
/** ADR-305：技能主 Tab 的两个面（使用面 = 用过什么 / 配置面 = 带了什么，禁相加）。 */
type SkillSubTab = 'usage' | 'config';
type TimeRange = 'season' | '7d' | '30d';

const MAIN_TAB_KEYS: MainTab[] = ['pets', 'teams', 'skills'];
/** 精灵 Tab（综合评价为本地离线评价数据，无时间维度；社区评级为 ADR-075 服务端数据，无时间维度）。
 *  培养参考已于 2026-10-14 迁至精灵图鉴详情-配置 Tab（PetTrainingReferenceSection）。 */
const SUB_TAB_KEYS: SubTab[] = ['tier', 'usage', 'matchup', 'evaluation'];
/** 阵容配置 Tab（无综合评价） */
const FORMATION_SUB_TAB_KEYS: SubTab[] = ['tier', 'usage'];
/** ADR-305 技能 Tab 子页（真实对局口径，两个面语义不同不可合并）。 */
const SKILL_SUB_TAB_KEYS: SkillSubTab[] = ['usage', 'config'];
const TIME_RANGE_KEYS: TimeRange[] = ['season', '7d', '30d'];

/** TimeRange waitingAPI time_range 参数 */
function toApiRange(r: TimeRange): ApiTimeRange {
  if (r === '7d') return '7d';
  if (r === '30d') return '30d';
  return 'season';
}

/** 百分比格式化：如 16.5%、452.3% */
function pct(v: number | null | undefined): string {
  if (v == null) return '--';
  return `${(v * 100).toFixed(1)}%`;
}

/** 梯度标签颜色（T0 最新攻略T3 最弱，语义色） */
const TIER_COLORS: Record<TierLevel, string> = {
  T0: '#C2543D',
  T1: '#C17A5E',
  T2: '#7A8B99',
  T3: '#9AA3AB',
};

/** 阵容梯度池硬下限（tierCalculator 已导出，页面侧不再复制常量——ADR-303 D1 顺手收口） */

/**
 * 精灵头像（按展示名解析，ADR-303 D1）：接受「名（形态）」全标签——先形态级头像
 * （petHeadUrlByPetNameForm），无标签/未命中回落物种名整链（default → 形态名索引 → 立绘）。
 *
 * 未解析槽（服务端在 conf 映射未命中时回退**裸数字 conf**，见
 * `conf_form_map::lineup_subject_names`）显式渲染「未识别 + id」：历史实现直接喂 `PetAvatar`，
 * 占位态只取名字首字 ⇒ `3804` / `3811` 都显示成「3」，既看不出这是 id、两只也无法区分
 * （L1-019：缺口必须可见且可审计）。
 */
function PetAvatarByName({ name, size }: { name: string; size: number }) {
  const { t } = useTranslation();
  const rawId = name.trim();
  if (/^\d+$/.test(rawId)) {
    return (
      <span
        data-testid="team_pet_unresolved_slot"
        title={t('data_hub_unresolved_pet_tip', { id: rawId })}
        style={{
          width: size,
          height: size,
          flexShrink: 0,
          display: 'inline-flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 1,
          borderRadius: borderRadius.sm,
          border: `1px dashed ${colors.border}`,
          background: colors.surfaceSecondaryStrong,
          color: colors.textTertiary,
          lineHeight: 1.1,
        }}
      >
        <span style={{ fontSize: 9 }}>{t('data_hub_unresolved_pet_label')}</span>
        <span style={{ fontSize: 11, fontWeight: 700 }}>{rawId}</span>
      </span>
    );
  }
  return <PetAvatar src={petAvatarUrlByDisplayName(name) ?? undefined} name={name} size={size} />;
}

/** 胜率语义色（对齐 Flutter winRateColor：>55% 确认绿 / <45% 警示红 / 其余一级文本） */
function winRateColor(winRatePercent: number): string {
  if (winRatePercent > 55) return colors.success;
  if (winRatePercent < 45) return colors.error;
  return colors.text;
}

/** 梯度行徽标（对齐 _TeamTierBadge 结构：淡底+彩字；色板复用页面 TIER_COLORS） */
function TierBadge({ tier }: { tier: TierLevel }) {
  const color = TIER_COLORS[tier];
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 700,
        color,
        background: tint(color, 15),
        borderRadius: borderRadius.sm,
        padding: '2px 6px',
        flexShrink: 0,
      }}
    >
      {tier}
    </span>
  );
}

/** 时间筛选栏（分段选择 + 赛季选择器） */
function TimeFilterBar({
  range,
  onChangeRange,
  seasons,
  seasonId,
  onChangeSeason,
  seasonLoadFailed = false,
}: {
  range: TimeRange;
  onChangeRange: (r: TimeRange) => void;
  seasons: SeasonEntry[];
  seasonId: number | null;
  onChangeSeason: (id: number | null) => void;
  /** P1-13：赛季列表加载失败提示（对齐 Flutter seasonsAsync error 分支「赛季加载失败」；不阻塞数据区） */
  seasonLoadFailed?: boolean;
}) {
  const { t } = useTranslation();
  const RANGE_LABELS: Record<TimeRange, string> = {
    season: t('data_hub_range_season'),
    '7d': t('data_hub_range_7d'),
    '30d': t('data_hub_range_30d'),
  };
  return (
    <div data-testid="data_time_filter" style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md, flexWrap: 'wrap' }}>
      {/* 时间范围分段选择（赛季/7天/1个月） */}
      <div style={{ display: 'flex', gap: 2, padding: 3, borderRadius: borderRadius.r10, background: colors.surfaceSecondaryStrong }}>
        {TIME_RANGE_KEYS.map((r) => (
          <button
            key={r}
            onClick={() => onChangeRange(r)}
            style={{
              padding: '6px 14px',
              border: 'none',
              borderRadius: borderRadius.md,
              background: range === r ? colors.surface : 'transparent',
              color: range === r ? colors.primary : colors.textSecondary,
              fontSize: 13,
              fontWeight: range === r ? 600 : 400,
              cursor: 'pointer',
            }}
          >
            {RANGE_LABELS[r]}
          </button>
        ))}
      </div>
      {/* 赛季选择器（仅赛季模式显示；加载失败显示错误文案，对齐 Flutter error 分支） */}
      {range === 'season' &&
        (seasonLoadFailed ? (
          <span data-testid="season_load_failed" style={{ fontSize: 12, color: colors.error }}>
            {t('data_hub_season_load_failed')}
          </span>
        ) : (
          <select
            data-testid="season_selector"
            value={seasonId ?? ''}
            onChange={(e) => onChangeSeason(e.target.value ? Number(e.target.value) : null)}
            style={{
              fontSize: 13,
              color: colors.textSecondary,
              padding: '6px 12px',
              borderRadius: borderRadius.md,
              border: `1px solid ${colors.border}`,
              background: colors.surfaceSecondaryStrong,
              cursor: 'pointer',
            }}
          >
            <option value="">{t('data_hub_season_current')}</option>
            {seasons.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.is_active ? t('data_hub_season_active') : ''}
              </option>
            ))}
          </select>
        ))}
    </div>
  );
}

/** 子 Tab 栏（可横向滚动） */
function SubTabBar({ tabs, active, onChange, testId, tabLabels }: { tabs: string[]; active: string; onChange: (t: string) => void; testId: string; tabLabels: Record<string, string> }) {
  return (
    <div data-testid={testId} style={{ display: 'flex', gap: 4, marginBottom: spacing.md, overflowX: 'auto' }}>
      {tabs.map((t) => (
        <button
          key={t}
          onClick={() => onChange(t)}
          style={{
            padding: '8px 16px',
            border: 'none',
            borderBottom: `2px solid ${active === t ? colors.primary : 'transparent'}`,
            background: 'transparent',
            color: active === t ? colors.primary : colors.textSecondary,
            fontWeight: active === t ? 600 : 400,
            fontSize: 14,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          {tabLabels[t] ?? t}
        </button>
      ))}
    </div>
  );
}

/** 数据空态（加载失败或无数据） */
function DataEmpty() {  const { t } = useTranslation();
  return (
    <div data-testid="data_empty" style={{ padding: spacing.xxl, textAlign: 'center', color: colors.textSecondary }}>
      <div style={{ fontSize: 38, marginBottom: spacing.md }}>📊</div>
      <div style={{ ...typography.body, color: colors.textSecondary }}>{t('data_hub_empty')}</div>
      <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>{t('data_hub_empty_hint')}</div>
    </div>
  );
}

/** 梯度分组标题 + 横向滚动精灵列表（项=头像48+名称，对齐 _TierPetItem；onPetClick：点击跳数据详情 D1/D7，阵容侧不传不接） */
function TierSection({ tier, names, onPetClick }: { tier: TierLevel; names: string[]; onPetClick?: (name: string) => void }) {
  const { t } = useTranslation();
  return (
    <div style={{ marginBottom: spacing.md }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, padding: '0 4px' }}>
        <span
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: TIER_COLORS[tier],
            background: tint(TIER_COLORS[tier], 15),
            borderRadius: borderRadius.r6,
            padding: '2px 8px',
          }}
        >
          {tier}
        </span>
        <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('data_hub_tier_count', { count: names.length })}</span>
      </div>
      <div style={{ display: 'flex', gap: spacing.sm, overflowX: 'auto', padding: `${spacing.sm}px 2px` }}>
        {names.map((name, i) => (
          <div
            key={`${name}-${i}`}
            onClick={onPetClick ? () => onPetClick(name) : undefined}
            style={{
              flexShrink: 0,
              width: 60,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: spacing.xs,
              cursor: onPetClick ? 'pointer' : 'default',
            }}
          >
            <PetAvatarByName name={name} size={48} />
            <span
              style={{
                fontSize: 12,
                color: colors.textSecondary,
                maxWidth: '100%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {name}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 梯度视图（精灵/阵容通用） */
function TierListView({ namesByTier, onPetClick }: { namesByTier: Array<{ tier: TierLevel; names: string[] }>; onPetClick?: (name: string) => void }) {
  if (namesByTier.length === 0) return <DataEmpty />;
  return (
    <div>
      {namesByTier.map((g) => (
        <TierSection key={g.tier} tier={g.tier} names={g.names} onPetClick={onPetClick} />
      ))}
    </div>
  );
}

/** 胜率&使用率表格（列头可排序；onRowClick：行点击跳数据详情，D1——仅精灵侧传入） */
type SortKey = 'winRate' | 'usage';
/** 使用率单元格口径：player=玩家口径占比（每账号 1 票）；weighted=legacy 加权；count=曝光次数。 */
type UsageCell =
  | { mode: 'rate'; value: number; caliber: 'player' | 'weighted' }
  | { mode: 'count'; value: number; caliber: 'count' };
function UsageTable({
  rows,
  sortKey,
  sortAsc,
  onSort,
  onRowClick,
  showRank = true,
}: {
  rows: Array<{
    name: string;
    /** ADR-247：形态级展示名（无形态名时 = name）。 */
    displayName: string;
    formUid?: string;
    winRate: number;
    /** 池化胜率（tooltip 对照；展示用 winRate=玩家口径优先）。 */
    winRatePooled: number;
    /** ADR-176 修订：false = 判定局数/账号数不足，显示「—」而非 0%/100%。 */
    winRateSufficient: boolean;
    winRateDecided: number;
    winRateUsers: number;
    usage: UsageCell;
    shareUsageCount: number;
  }>;
  sortKey: SortKey;
  sortAsc: boolean;
  onSort: (k: SortKey) => void;
  onRowClick?: (name: string) => void;
  /** ADR-176：样本不足时不展示名次（不冒充权威排名），仍保留计数供参照。 */
  showRank?: boolean;
}) {
  const { t } = useTranslation();
  const sorted = useMemo(() => {
    const arr = [...rows];
    arr.sort((a, b) => {
      if (sortKey === 'winRate') {
        // ADR-176 修订：不可展示胜率的行始终排在后面（不参与名次竞争）。
        if (a.winRateSufficient !== b.winRateSufficient) return a.winRateSufficient ? -1 : 1;
        return sortAsc ? a.winRate - b.winRate : b.winRate - a.winRate;
      }
      // ADR-246 D6：只有玩家口径参与名次/排序；weighted/count 是不同量纲，
      // 固定排到末尾并标注口径（旧实现把百分比与次数放进同一排序键）。
      const aRankable = a.usage.caliber === 'player';
      const bRankable = b.usage.caliber === 'player';
      if (aRankable !== bRankable) return aRankable ? -1 : 1;
      return sortAsc ? a.usage.value - b.usage.value : b.usage.value - a.usage.value;
    });
    return arr.map((r, i) => ({ ...r, rank: i + 1 }));
  }, [rows, sortKey, sortAsc]);

  const headerCell = (label: string, key: SortKey | null) => (
    <th
      onClick={key ? () => onSort(key) : undefined}
      style={{
        textAlign: 'left',
        fontSize: 12,
        color: colors.textSecondary,
        padding: '8px 10px',
        cursor: key ? 'pointer' : 'default',
        whiteSpace: 'nowrap',
        borderBottom: `1px solid ${colors.border}`,
      }}
    >
      {label}
      {key && <span style={{ color: colors.primary }}> {sortKey === key ? (sortAsc ? '↑' : '↓') : '↕'}</span>}
    </th>
  );

  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            {showRank && headerCell(t('data_hub_header_rank'), null)}
            {headerCell(t('data_hub_header_pet'), null)}
            {headerCell(t('data_hub_header_winrate'), 'winRate')}
            {/* ADR-246 D6：不再用固定星标声明单一加权口径——列内可能按行回退，
                统一由图例说明（见表格下方 legend）。 */}
            {headerCell(t('data_hub_header_usage'), 'usage')}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr
              key={r.formUid ?? r.name}
              onClick={onRowClick ? () => onRowClick(r.name) : undefined}
              style={{ borderBottom: `1px solid ${colors.border}`, cursor: onRowClick ? 'pointer' : 'default' }}
            >
              {showRank && (
                <td style={{ padding: '8px 10px', fontSize: 13, fontWeight: r.rank <= 3 ? 700 : 400, color: r.rank <= 3 ? colors.primary : colors.textTertiary }}>
                  {r.rank}
                </td>
              )}              <td style={{ padding: '8px 10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
                  <PetAvatarByName name={r.name} size={36} />
                  <span style={{ fontSize: 13, color: colors.text, fontWeight: 500 }}>{r.displayName}</span>
                </div>
              </td>
              <td
                title={
                  r.winRateSufficient
                    ? t('data_hub_winrate_player_tooltip', {
                        pooled: pct(r.winRatePooled),
                        decided: r.winRateDecided,
                        users: r.winRateUsers,
                      })
                    : t('data_hub_insufficient_sample_n_games', { n: r.winRateDecided })
                }
                style={{
                  padding: '8px 10px',
                  fontSize: 13,
                  fontWeight: 600,
                  color: r.winRateSufficient ? winRateColor(r.winRate * 100) : colors.textTertiary,
                }}
              >
                {r.winRateSufficient ? pct(r.winRate) : '—'}
              </td>
              <td style={{ padding: '8px 10px' }}>
                <div style={{ fontSize: 13, color: colors.text }}>
                  {r.usage.mode === 'rate' ? pct(r.usage.value) : t('data_hub_usage_count', { count: r.usage.value })}
                </div>
                {/* ADR-246 D6：回退口径必须标注（不与玩家口径混排、不参与名次）。 */}
                {r.usage.caliber === 'weighted' && (
                  <div style={{ fontSize: 10, color: colors.textTertiary }}>{t('data_hub_usage_weighted_note')}</div>
                )}
                {r.usage.caliber === 'count' && (
                  <div style={{ fontSize: 10, color: colors.textTertiary }}>{t('data_hub_usage_count_note')}</div>
                )}
                {/* 分组小字：仅加权口径含分享样本时标注来源（对战 80% / 分享 20%） */}
                {r.usage.caliber === 'weighted' && r.shareUsageCount > 0 && (
                  <div style={{ fontSize: 10, color: colors.textTertiary }}>{t('data_hub_usage_share_note', { num: r.shareUsageCount })}</div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {/* ADR-246 D6：列内口径图例（玩家口径优先；回退口径不参与名次）。 */}
      <div style={{ marginTop: 8, fontSize: 11, color: colors.textTertiary, lineHeight: 1.5 }}>
        {t('data_hub_usage_caliber_legend')}
      </div>
    </div>
  );
}

/** 梯度百分位说明 key（对齐 _TeamTierSection._percentileLabel：前10% / 10%-25% / 25%-50% / 50%-100%） */
const TIER_PERCENTILE_KEYS: Record<TierLevel, string> = {
  T0: 'data_hub_tier_percentile_t0',
  T1: 'data_hub_tier_percentile_t1',
  T2: 'data_hub_tier_percentile_t2',
  T3: 'data_hub_tier_percentile_t3',
};

/** 阵容单行（对齐 _TeamCompositionRow）：排名 + 梯度徽标/样本不足 + 共鸣魔法 + 使用次数 + 胜率（或尾部文案）+ 头像行 */
function TeamCompositionRow({
  rank,
  entry,
  tier,
  trailingText,
  onOpen,
}: {
  /** 名次：null = 不展示（数据集级样本不足 / 低频组，ADR-241 AD-1/AD-2） */
  rank: number | null;
  entry: TeamCompositionEntry;
  /** 梯度等级：非空显示徽标；为 null 且 usage_count 低于硬下限显示「样本不足」标记 */
  tier?: TierLevel | null;
  /** 尾部文字覆盖（梯度视图传「平滑X% 原Y%」；缺省用原始胜率） */
  trailingText?: string;
  /** ADR-251：点击行弹「来源阵容 / 隐私占位」（与广场常见共用弹层）。 */
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  // ADR-176 修订：展示优先玩家口径胜率；池化值仅兼容旧服务端。
  const winRate = entry.win_rate_player ?? entry.win_rate;
  const winPercent = winRate * 100;
  // ADR-176 修订：判定局数不足时显示「—」；旧服务端无字段 ⇒ 保持既有行为。
  const winSufficient = entry.win_rate_sufficient !== false;
  const winDecided = entry.win_rate_decided ?? entry.win_count + entry.loss_count;
  const clickable = Boolean(onOpen);
  return (
    <div
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (!onOpen) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      style={{
        padding: spacing.md,
        borderRadius: borderRadius.lg,
        background: colors.surfaceSecondary,
        border: `1px solid ${colors.border}`,
        marginBottom: spacing.sm,
        cursor: clickable ? 'pointer' : 'default',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        {/* ADR-241 AD-1：样本不足/低频组不排名次（渲染「—」，不冒充权威排名） */}
        <span
          style={{
            width: 28,
            fontSize: 16,
            fontWeight: rank !== null && rank <= 3 ? 700 : 400,
            color: rank !== null && rank <= 3 ? colors.primary : colors.textSecondary,
            flexShrink: 0,
          }}
          title={rank === null ? t('data_hub_team_rank_hidden_tip') : undefined}
        >
          {rank ?? '—'}
        </span>
        {tier ? (
          <TierBadge tier={tier} />
        ) : entry.usage_count < TEAM_TIER_MIN_GAMES || entry.win_rate_sufficient === false ? (
          <span
            style={{
              fontSize: 11,
              color: colors.textTertiary,
              background: colors.surfaceSecondaryStrong,
              borderRadius: borderRadius.sm,
              padding: '2px 6px',
              flexShrink: 0,
            }}
          >
            {t('data_hub_insufficient_sample')}
          </span>
        ) : null}
        {/* ADR-303 D3：公开来源标签——仅在**有**来源时出现（「暂无来源」在全站公开率不足时
            只是噪声，用户 2026-11-09 指出）⇒ 有来源才写「含公开阵容」，无来源不出标签。 */}
        {entry.has_public_source && (
          <span
            data-testid="team_source_badge_public"
            title={t('data_hub_source_badge_public_tip', { count: (entry.source_lineups ?? []).length })}
            style={{
              fontSize: 11,
              color: colors.success,
              background: tint(colors.success, 15),
              borderRadius: borderRadius.sm,
              padding: '2px 6px',
              flexShrink: 0,
            }}
          >
            {t('data_hub_source_badge_public')}
          </span>
        )}
        {entry.resonance_magic_name && (
          <span
            style={{
              fontSize: 11,
              color: colors.primary,
              background: colors.primarySoft,
              borderRadius: borderRadius.sm,
              padding: '2px 6px',
              flexShrink: 0,
            }}
          >
            {entry.resonance_magic_name}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {/* ADR-228：平均对局回合（速攻/慢速直读；null = 无数据不出示，不冒充）。 */}
        {typeof entry.avg_rounds === 'number' && (
          <span
            title={t('data_hub_avg_rounds_tip')}
            style={{
              fontSize: 11,
              color: colors.textSecondary,
              background: colors.surfaceSecondaryStrong,
              borderRadius: borderRadius.sm,
              padding: '2px 6px',
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
          >
            {t('data_hub_avg_rounds', { n: entry.avg_rounds.toFixed(1) })}
          </span>
        )}
        <span style={{ fontSize: 12, color: colors.textTertiary, whiteSpace: 'nowrap' }}>
          {t('data_hub_usage_count', { count: entry.usage_count })}
        </span>
        <span
          title={
            winSufficient
              ? undefined
              : t('data_hub_insufficient_sample_n_games', { n: winDecided })
          }
          style={{
            fontSize: 14,
            fontWeight: 700,
            color: winSufficient ? winRateColor(winPercent) : colors.textTertiary,
          }}
        >
          {winSufficient ? (trailingText ?? pct(winRate)) : '—'}
        </span>
      </div>
      {/* 精灵头像行（对齐 PetAvatarRow：成员槽位 40，间距 4；阵容行不接点击） */}
      <div style={{ display: 'flex', gap: spacing.xs, marginTop: spacing.sm, flexWrap: 'wrap' }}>
        {/* ADR-241：未识别槽统一渲染 `?`，同名槽（多只未识别）会重复 ⇒ key 必须带索引 */}
        {entry.pet_names.map((name, i) => (
          <PetAvatarByName key={`${name}-${i}`} name={name} size={40} />
        ))}
      </div>
      {/* ADR-228 AD-8：分回合段胜率（速攻判据完整形态；decided < 5 的段不出示——小样本不出假精确） */}
      {entry.round_buckets && entry.round_buckets.some((b) => b.decided >= 5) && (
        <div style={{ display: 'flex', gap: spacing.xs, marginTop: spacing.sm, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: colors.textTertiary }} title={t('data_hub_round_buckets_tip')}>
            {t('data_hub_round_buckets_label')}
          </span>
          {entry.round_buckets
            .filter((b) => b.decided >= 5)
            .map((b) => {
              const rate = typeof b.win_rate_player === 'number' ? b.win_rate_player : b.win_rate;
              return (
                <span
                  key={b.bucket}
                  title={t('data_hub_round_buckets_tip')}
                  style={{
                    fontSize: 11,
                    color: winRateColor(rate * 100),
                    background: colors.surfaceSecondaryStrong,
                    borderRadius: borderRadius.sm,
                    padding: '2px 6px',
                  }}
                >
                  {t('data_hub_round_bucket_chip', { bucket: b.bucket, pct: (rate * 100).toFixed(0) })}
                </span>
              );
            })}
        </div>
      )}
    </div>
  );
}

/** 阵容梯度分组（对齐 _TeamTierSection：徽标 + 百分位说明 + 数量 + 阵容行，行尾平滑胜率文案） */
function TeamTierSection({
  tier,
  entries,
  prior,
  onOpen,
}: {
  tier: TierLevel;
  entries: TeamCompositionEntry[];
  prior: number;
  onOpen?: (entry: TeamCompositionEntry) => void;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ marginBottom: spacing.md }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, padding: '0 4px' }}>
        <span
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: TIER_COLORS[tier],
            background: tint(TIER_COLORS[tier], 15),
            borderRadius: borderRadius.r6,
            padding: '2px 8px',
          }}
        >
          {tier}
        </span>
        <span style={{ fontSize: 12, color: colors.textTertiary }}>{t(TIER_PERCENTILE_KEYS[tier])}</span>
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('data_hub_team_tier_count', { count: entries.length })}</span>
      </div>
      {entries.map((entry, i) => (
        <TeamCompositionRow
          key={entry.team_identity}
          rank={i + 1}
          entry={entry}
          tier={tier}
          trailingText={t('data_hub_smoothed_winrate', {
            smoothed: (smoothedTeamWinRate(entry, prior) * 100).toFixed(1),
            raw: ((entry.win_rate_player ?? entry.win_rate) * 100).toFixed(1),
          })}
          onOpen={onOpen ? () => onOpen(entry) : undefined}
        />
      ))}
    </div>
  );
}

/**
 * ADR-303 D4：分组阵容列表——固定部分相同的随机变体合并成一张卡（复用完整阵容卡形态）。
 *
 * 点击语义：卡内有随机变体 ⇒ 打开第二层变体弹层（按随机构成分行）；纯全固定卡 ⇒ 直达来源弹层。
 * 低频折叠沿用 `TEAM_LOW_FREQ_THRESHOLD`（按聚合使用次数）。
 */
function TeamGroupedList({
  groups,
  tierMap,
  sampleSufficient,
  activeUsers,
  minPlayers,
  onOpenGroup,
}: {
  groups: TeamVariantGroup[];
  tierMap: Map<string, TierLevel>;
  sampleSufficient: boolean;
  activeUsers: number;
  minPlayers: number;
  onOpenGroup: (g: TeamVariantGroup) => void;
}) {
  const { t } = useTranslation();
  const { main, lowFreq } = useMemo(() => {
    const m: TeamVariantGroup[] = [];
    const l: TeamVariantGroup[] = [];
    for (const g of groups) (g.usageCount >= TEAM_LOW_FREQ_THRESHOLD ? m : l).push(g);
    return { main: m, lowFreq: l };
  }, [groups]);
  const [lowFreqOpen, setLowFreqOpen] = useState<boolean | null>(null);
  const expanded = lowFreqOpen ?? main.length === 0;
  // 卡面用合成 entry 复用 TeamCompositionRow 视觉（不新造卡片形态，L2-018）。
  const toEntry = (g: TeamVariantGroup): TeamCompositionEntry => ({
    team_identity: g.key,
    pet_names: g.fixedPetNames,
    resonance_magic_name: g.fixed?.resonance_magic_name ?? null,
    usage_count: g.usageCount,
    win_count: g.fixed?.win_count ?? 0,
    loss_count: g.fixed?.loss_count ?? 0,
    win_rate: g.winRate,
    win_rate_decided: 0,
    win_rate_player: g.winRatePlayer,
    win_rate_sufficient: g.winRateSufficient,
    sample_sufficient: sampleSufficient,
    has_public_source: g.hasPublicSource,
    source_lineups: g.fixed?.source_lineups ?? [],
  });
  const renderRow = (g: TeamVariantGroup, rank: number | null) => (
    <div key={g.key}>
      <TeamCompositionRow
        rank={rank}
        entry={toEntry(g)}
        tier={tierMap.get(g.key) ?? null}
        onOpen={() => onOpenGroup(g)}
      />
      {g.randomVariants.length > 0 && (
        <div style={{ marginTop: -spacing.sm + 2, paddingLeft: spacing.md, fontSize: 11, color: colors.textTertiary }} data-testid="team_group_random_badge">
          {t('data_hub_team_group_variants', { n: g.randomVariants.length, random: g.randomSlotCount })}
        </div>
      )}
    </div>
  );
  return (
    <div>
      {!sampleSufficient && (
        <div style={{ padding: '8px 10px', fontSize: 12, color: colors.warning, borderBottom: `1px solid ${colors.border}`, marginBottom: spacing.sm }}>
          {t('data_hub_sample_insufficient_detail', { users: activeUsers, min: minPlayers })}
        </div>
      )}
      {main.map((g, i) => renderRow(g, teamRankFor(i, sampleSufficient)))}
      {lowFreq.length > 0 && (
        <div data-testid="team_low_freq_group">
          <button
            type="button"
            onClick={() => setLowFreqOpen(!expanded)}
            style={{
              display: 'flex', width: '100%', alignItems: 'center', gap: spacing.sm,
              padding: '8px 4px', border: 'none', borderTop: `1px solid ${colors.border}`,
              background: 'transparent', color: colors.textSecondary, fontSize: 12,
              cursor: 'pointer', textAlign: 'left',
            }}
          >
            <span style={{ fontWeight: 600 }}>
              {t('data_hub_team_low_freq_title', { min: TEAM_LOW_FREQ_THRESHOLD, n: lowFreq.length })}
            </span>
            <span style={{ flex: 1 }} />
            <span style={{ color: colors.primary }}>
              {expanded ? t('data_hub_team_low_freq_collapse') : t('data_hub_team_low_freq_expand')}
            </span>
          </button>
          {expanded && lowFreq.map((g) => renderRow(g, null))}
        </div>
      )}
    </div>
  );
}



/** ADR-305：技能使用面表（出现局数 / 使用率 / 使用账号 / 胜率）。
 *
 * 口径纪律：`battles` = 出现局数（每局每技能 1 次、仅上传者本侧）；
 * 未识别技能（`name=null`）如实展示原 id + 「未识别」标签，**不猜名字**（DBT-PROTO-019）；
 * 样本不足时不展示百分比（沿用全站 `sampleSufficient` 闸）。
 */
function SkillUsageTable({ data }: { data: SkillUsageResponse | null }) {
  const { t } = useTranslation();
  if (!data || data.entries.length === 0) return <DataEmpty />;
  const showRate = data.sampleSufficient;
  const th = (label: string) => (
    <th
      style={{
        textAlign: 'left',
        padding: '8px 10px',
        fontSize: 12,
        color: colors.textTertiary,
        fontWeight: 500,
        borderBottom: `1px solid ${colors.border}`,
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </th>
  );
  return (
    <div data-testid="skill_usage_table" style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            {th(t('data_hub_skill_col_skill'))}
            {th(t('data_hub_skill_col_battles'))}
            {th(t('data_hub_skill_col_users'))}
            {th(t('data_hub_skill_col_winrate'))}
          </tr>
        </thead>
        <tbody>
          {data.entries.map((e) => (
            <tr key={e.skillId} style={{ borderBottom: `1px solid ${colors.border}` }}>
              <td style={{ padding: '8px 10px', fontSize: 13, color: colors.text }}>
                {e.name ?? (
                  <span style={{ color: colors.textSecondary }}>
                    {t('data_hub_skill_unresolved_item', { id: e.skillId })}
                  </span>
                )}
                {e.name && e.kind === 'trait' ? (
                  <span
                    style={{
                      marginLeft: 6,
                      padding: '1px 6px',
                      borderRadius: borderRadius.sm ?? 4,
                      background: tint(colors.primary, 0.12),
                      color: colors.primary,
                      fontSize: 11,
                    }}
                  >
                    {t('data_hub_skill_kind_trait')}
                  </span>
                ) : null}
              </td>
              <td style={{ padding: '8px 10px', fontSize: 13, color: colors.text }}>{e.battles}</td>
              <td style={{ padding: '8px 10px', fontSize: 13, color: colors.textSecondary }}>
                {showRate && typeof e.pickRate === 'number'
                  ? `${pct(e.pickRate)} · ${e.uniqueUsers}`
                  : `— · ${e.uniqueUsers}`}
              </td>
              <td style={{ padding: '8px 10px', fontSize: 13, color: colors.textSecondary }}>
                {e.winRateSufficient && e.winRatePlayer != null
                  ? `${pct(e.winRatePlayer)} · ${e.win + e.loss}${t('data_hub_skill_unit_battles')}`
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ padding: '8px 10px', fontSize: 11, color: colors.textTertiary }}>
        {t('data_hub_skill_footer', {
          games: data.countedGames,
          users: data.activeUsers,
          total: data.entries.length,
        })}
      </div>
    </div>
  );
}

/** ADR-305：我方配置面（性格分布 + 技能携带面）。
 *
 * 两面**不可相加**：性格 = 该形态携带该性格的局数；携带面 = 该形态携带该技能的局数。
 * 无客户端上报（`myTeamConfig` 未发版）⇒ 两个数组皆空 ⇒ 出「尚未收到配置上报」说明，
 * 而不是「暂无数据」——避免把「管道未通」误报成「没人用」（L1-019）。
 */
function PetConfigSections({ data }: { data: PetConfigResponse | null }) {
  const { t } = useTranslation();
  if (!data) return <DataEmpty />;
  const empty = data.natures.length === 0 && data.carriedSkills.length === 0;
  if (empty) {
    return (
      <div data-testid="pet_config_empty" style={{ padding: spacing.xxl, textAlign: 'center', color: colors.textSecondary }}>
        <div style={{ fontSize: 38, marginBottom: spacing.md }}>🧩</div>
        <div style={{ ...typography.body, color: colors.textSecondary }}>{t('data_hub_config_empty_title')}</div>
        <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>{t('data_hub_config_empty_hint')}</div>
      </div>
    );
  }
  const th = (label: string) => (
    <th
      style={{
        textAlign: 'left',
        padding: '8px 10px',
        fontSize: 12,
        color: colors.textTertiary,
        fontWeight: 500,
        borderBottom: `1px solid ${colors.border}`,
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </th>
  );
  const cell = (v: string | number, secondary = false) => (
    <td style={{ padding: '8px 10px', fontSize: 13, color: secondary ? colors.textSecondary : colors.text }}>{v}</td>
  );
  return (
    <div data-testid="pet_config_sections" style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
      <section>
        <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, padding: '8px 10px' }}>
          {t('data_hub_config_nature_title')}
        </div>
        {data.natures.length === 0 ? (
          <div style={{ padding: '8px 10px', fontSize: 12, color: colors.textTertiary }}>{t('data_hub_config_section_empty')}</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  {th(t('data_hub_config_col_pet'))}
                  {th(t('data_hub_config_col_nature'))}
                  {th(t('data_hub_skill_col_battles'))}
                  {th(t('data_hub_config_col_users'))}
                </tr>
              </thead>
              <tbody>
                {data.natures.map((n) => (
                  <tr key={`${n.formUid}|${n.nature}`} style={{ borderBottom: `1px solid ${colors.border}` }}>
                    {cell(n.petName ?? t('data_hub_config_unknown_pet'))}
                    {cell(n.nature)}
                    {cell(n.battles)}
                    {cell(n.uniqueUsers, true)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section>
        <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, padding: '8px 10px' }}>
          {t('data_hub_config_carried_title')}
        </div>
        {data.carriedSkills.length === 0 ? (
          <div style={{ padding: '8px 10px', fontSize: 12, color: colors.textTertiary }}>{t('data_hub_config_section_empty')}</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  {th(t('data_hub_config_col_pet'))}
                  {th(t('data_hub_skill_col_skill'))}
                  {th(t('data_hub_skill_col_battles'))}
                  {th(t('data_hub_config_col_users'))}
                </tr>
              </thead>
              <tbody>
                {data.carriedSkills.map((s) => (
                  <tr key={`${s.formUid}|${s.skillId}`} style={{ borderBottom: `1px solid ${colors.border}` }}>
                    {cell(s.petName ?? t('data_hub_config_unknown_pet'))}
                    {cell(
                      s.skillName ?? t('data_hub_skill_unresolved_item', { id: s.skillId }),
                    )}
                    {cell(s.battles)}
                    {cell(s.uniqueUsers, true)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <div style={{ padding: '0 10px', fontSize: 11, color: colors.textTertiary }}>
        {t('data_hub_skill_footer', {
          games: data.countedGames,
          users: data.activeUsers,
          total: data.natures.length + data.carriedSkills.length,
        })}
      </div>
    </div>
  );
}

/** 数据 Hub */
export default function DataHubPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const MAIN_TAB_LABELS: Record<MainTab, string> = { pets: t('data_hub_tab_pets'), teams: t('data_hub_tab_teams'), skills: t('data_hub_tab_skills') };
  const SUB_TAB_LABELS: Record<SubTab, string> = { tier: t('data_hub_subtab_tier'), usage: t('data_hub_subtab_usage'), matchup: t('data_hub_subtab_matchup'), evaluation: t('data_hub_subtab_evaluation') };
  const SKILL_SUB_TAB_LABELS: Record<SkillSubTab, string> = { usage: t('data_hub_skill_subtab_usage'), config: t('data_hub_skill_subtab_config') };

  // D16/D1 配套：?tab= 初始化（pets|teams|evaluation|trait-rating），外部入口（如 PetDetailPage 排行榜入口 / 工具页特性快评卡）可直达子 Tab
  const initialTab = searchParams.get('tab');
  const [mainTab, setMainTab] = useState<MainTab>(initialTab === 'teams' ? 'teams' : 'pets');
  const [petSubTab, setPetSubTab] = useState<SubTab>(
    initialTab === 'evaluation' ? 'evaluation' : 'tier',
  );

  // 2026-10-14 改版：社区评级迁独立板块 /trait-rating，旧深链（?tab=trait-rating）转发兼容。
  if (searchParams.get('tab') === 'trait-rating') {
    return <Navigate to="/trait-rating" replace />;
  }
  const [formationSubTab, setFormationSubTab] = useState<SubTab>('tier');
  const [range, setRange] = useState<TimeRange>('season');
  const [seasons, setSeasons] = useState<SeasonEntry[]>([]);
  /** 赛季列表加载失败（P1-13：选择器位置提示，不阻塞数据区） */
  const [seasonsLoadFailed, setSeasonsLoadFailed] = useState(false);
  const [seasonId, setSeasonId] = useState<number | null>(null);
  const [pets, setPets] = useState<PetUsageEntry[]>([]);
  /** ADR-176：使用率口径元信息（玩家口径样本闸；null = 尚未加载）。 */
  const [petMeta, setPetMeta] = useState<PetUsageMeta | null>(null);
  const [teams, setTeams] = useState<TeamCompositionEntry[]>([]);
  /** ADR-251：被点击的阵容（弹出来源/隐私占位）。 */
  const [sourceEntry, setSourceEntry] = useState<TeamCompositionEntry | null>(null);
  /** ADR-251：form_uid → 头像（形态级头像；目录加载失败回退名称）。 */
  const [avatarByFormUid, setAvatarByFormUid] = useState<Map<string, string> | null>(null);
  /** ADR-305：技能主 Tab 子页（使用面默认）。 */
  const [skillSubTab, setSkillSubTab] = useState<SkillSubTab>('usage');
  /** ADR-305：技能使用面数据（null = 尚未加载/失败；空 entries = 诚实空态）。 */
  const [skillUsage, setSkillUsage] = useState<SkillUsageResponse | null>(null);
  /** ADR-305：我方配置分布（性格 + 携带面；无客户端上报 ⇒ 两个数组皆空）。 */
  const [petConfig, setPetConfig] = useState<PetConfigResponse | null>(null);
  const [skillsFailed, setSkillsFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadPetCatalog()
      .then((catalog) => {
        if (cancelled) return;
        const map = new Map<string, string>();
        for (const family of catalog) {
          for (const form of family.forms) {
            if (form.formUid && form.iconUrl) map.set(form.formUid, form.iconUrl);
          }
        }
        setAvatarByFormUid(map);
      })
      .catch(() => {
        /* 目录不可用 → 名称级头像兜底 */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  /** ADR-241：阵容榜口径元信息（数据集级样本闸 + 活跃玩家数；null = 尚未加载）。 */
  const [teamMeta, setTeamMeta] = useState<TeamCompositionMeta | null>(null);
  /** ADR-303 D4：第二层变体弹层（选中的分组卡）。 */
  const [variantGroup, setVariantGroup] = useState<TeamVariantGroup | null>(null);
  /** ADR-233：含随机位的阵容骨架（与完整阵容并列的第二口径；无数据 = 空数组）。 */
  const [skeletons, setSkeletons] = useState<TeamSkeletonEntry[]>([]);
  /** ADR-303 D4：固定部分聚合（全固定 + 随机变体合并成一张卡）。 */
  const teamGroups = useMemo(() => groupTeamVariants(teams, skeletons), [teams, skeletons]);
  /** ADR-305 AD-1/AD-2：公开阵容主口径 = `pvp_frames`（真实对局）；数据集切换已删除。 */
  const [loading, setLoading] = useState(true);
  /** D21 对齐 Flutter _ErrorView：加载失败区分于空态，提供重试 */
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [sortKey, setSortKey] = useState<SortKey>('usage');
  const [sortAsc, setSortAsc] = useState(false);

  // 加载赛季列表（一次）
  useEffect(() => {
    let cancelled = false;
    analyticsApi
      .listSeasons()
      .then((list) => {
        if (cancelled) return;
        setSeasons(list);
        const active = list.find((s) => s.is_active);
        setSeasonId(active ? active.id : null);
      })
      .catch(() => {
        // 赛季加载失败不阻塞页面（保持默认「当前赛季」），但显示失败提示（P1-13）
        setSeasonsLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 按主 Tab + 时间范围 + 赛季加载数据（D21：失败置 loadFailed，重试经 reloadTick 重触发）
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    setSkillsFailed(false);
    const apiRange = toApiRange(range);
    const sid = seasonId ?? 0; // 0 表示服务端用活跃赛季
    if (mainTab === 'skills') {
      // ADR-305：技能两面对等拉取（使用面 + 配置面），任一失败只标记该区（诚实错误态）。
      Promise.all([
        skillUsageApi.list(sid, apiRange, 0),
        petConfigApi.get(sid, apiRange, 0),
      ])
        .then(([usage, config]) => {
          if (cancelled) return;
          setSkillUsage(usage);
          setPetConfig(config);
        })
        .catch(() => {
          if (cancelled) return;
          setSkillUsage(null);
          setPetConfig(null);
          setSkillsFailed(true);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
    if (mainTab === 'pets') {
      analyticsApi
        .listPetUsageDetailed(sid, apiRange, 0)
        .then(({ entries: list, meta }) => {
          if (!cancelled) {
            setPets(list);
            setPetMeta(meta);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setPets([]);
            setPetMeta(null);
            setLoadFailed(true);
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      analyticsApi
        .listTeamCompositionGroups(sid, apiRange, 0, undefined, true)
        .then(({ entries, skeletons: skel, meta }) => {
          if (!cancelled) {
            setTeams(entries);
            setSkeletons(skel);
            setTeamMeta(meta);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setTeams([]);
            setSkeletons([]);
            setTeamMeta(null);
            setLoadFailed(true);
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [mainTab, range, seasonId, reloadTick]);

  /** D21：失败重试（重新拉取当前 Tab 数据） */
  const handleRetry = () => {
    setReloadTick((v) => v + 1);
  };

  const handleSort = (k: SortKey) => {
    if (sortKey === k) {
      setSortAsc((v) => !v);
    } else {
      setSortKey(k);
      setSortAsc(false);
    }
  };

  /** D1：精灵 chip/表格行点击 → 数据详情页（带当前过滤上下文，详情页同口径拉取） */
  const navigateToPetDataDetail = (name: string) => {
    const params = new URLSearchParams({ range });
    if (seasonId != null) params.set('season', String(seasonId));
    navigate(`/data/pets/${encodeURIComponent(name)}?${params.toString()}`);
  };

  // 精灵梯度分组（对齐 calculatePetTiers）
  const petTiers = useMemo(() => {
    return calculatePetTiers(pets).map((g) => ({ tier: g.tier, names: g.pets.map((p) => p.pet_name) }));
  }, [pets]);

  // 阵容梯度分组（对齐 calculateTeamTiers；样本不足阵容仅进列表不计梯度，D6 保留完整 entry 供阵容行渲染）
  const teamTiers = useMemo(() => {
    return calculateTeamTiers(teams).map((g) => ({ tier: g.tier, teams: g.teams }));
  }, [teams]);

  // 胜率&使用率表格行（精灵侧专用：胜率 + 服务端加权使用率（对战 0.8 + 分享 0.2）可用时优先，
  // 加权缺失（null）或为 0 时回退「N 次」使用次数口径——0 视为不可用对齐参考端
  // _displayUsageRate 的「null 或 0 都回退」触发语义（data_hub_page.dart:684-693），
  // 回退形态仍为 web 侧口径演进的次数口径而非占比（对齐阵容侧 TeamUsageList，见 D6 会话报告）。
  // 阵容侧改用 TeamUsageList，见 D6）
  const petRows = useMemo(() => {
    return pets.map((p) => {
      // ADR-176 修订：胜率展示优先玩家口径（每账号 1 票 + Beta 收缩）；池化值仅作 tooltip/兼容。
      const playerRate = typeof p.win_rate_player === 'number' ? p.win_rate_player : null;
      const formName = p.form_name ?? null;
      return {
        name: p.pet_name,
        // ADR-247：形态级展示名（同物种多形态不显示成同名多行）。
        displayName: formName && formName !== p.pet_name ? `${p.pet_name}（${formName}）` : p.pet_name,
        formUid: p.form_uid ?? undefined,
        winRate: playerRate ?? p.win_rate,
        winRatePooled: p.win_rate,
        // 旧服务端无该字段 ⇒ 不改变既有行为；新服务端 false ⇒ 显示「—」。
        winRateSufficient: p.win_rate_sufficient !== false,
        winRateDecided: p.win_rate_decided ?? p.win_count + p.loss_count,
        winRateUsers: p.unique_decided_users ?? 0,
        // ADR-176：玩家口径优先（样本充分且服务端给出 pick_rate_player）；
        // 旧服务端 / 新口径尚无数据时回退既有加权/场次口径（不得冒充权威）。
        usage:
          p.sample_sufficient === true && typeof p.pick_rate_player === 'number'
            ? ({ mode: 'rate', value: p.pick_rate_player, caliber: 'player' } as UsageCell)
            : p.weighted_usage_rate != null && p.weighted_usage_rate > 0
              ? ({ mode: 'rate', value: p.weighted_usage_rate, caliber: 'weighted' } as UsageCell)
              : ({ mode: 'count', value: p.usage_count, caliber: 'count' } as UsageCell),
        // 分享样本数（share_usage_count>0 时使用率单元格下追加「含分享N」小字，对齐 data_hub_page.dart）
        shareUsageCount: p.share_usage_count,
      };
    });
  }, [pets]);

  /** ADR-176：口径横幅——样本不足时明确告知（不再用未归一场次冒充排名）+ 数据源标签。 */
  const petSampleNote = useMemo(() => {
    if (!petMeta) return null;
    const datasetLabel =
      petMeta.dataset === 'pvp_frames'
        ? t('data_hub_dataset_pvp_frames')
        : t('data_hub_dataset_uploaded');
    return petMeta.sample_sufficient
      ? `${t('data_hub_player_caliber_note', { users: petMeta.active_users })} · ${t('data_hub_winrate_player_note')} · ${datasetLabel}`
      : `${t('data_hub_sample_insufficient_detail', {
          users: petMeta.active_users,
          min: petMeta.min_players,
        })} · ${datasetLabel}`;
  }, [petMeta, t]);

  // 阵容贝叶斯平滑先验（池内总胜÷总局；ADR-176：优先玩家口径胜率）
  const teamPrior = useMemo(() => {
    const pool = teams.filter(
      (x) => x.usage_count >= TEAM_TIER_MIN_GAMES && x.win_rate_sufficient !== false,
    );
    const wins = pool.reduce(
      (sum, x) => sum + (x.win_rate_player ?? x.win_rate) * x.usage_count,
      0,
    );
    const games = pool.reduce((sum, x) => sum + x.usage_count, 0);
    return games > 0 ? wins / games : 0.5;
  }, [teams]);

  // 阵容 identity → 梯度映射（胜率&使用率行徽标用；样本不足阵容不在映射中）
  const teamTierMap = useMemo(() => {
    const map = new Map<string, TierLevel>();
    for (const group of calculateTeamTiers(teams)) {
      for (const team of group.teams) map.set(team.team_identity, group.tier);
    }
    return map;
  }, [teams]);

  return (
    <div style={{ padding: spacing.xl }}>
      <h1 data-testid="data_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('data_hub_title')}
      </h1>

      {/* 主 Tab（精灵/阵容切换） */}
      <div data-testid="data_tabs" style={{ display: 'flex', gap: 4, borderBottom: `1px solid ${colors.border}`, marginBottom: spacing.lg }}>
        {MAIN_TAB_KEYS.map((tabKey) => (
          <button
            key={tabKey}
            onClick={() => setMainTab(tabKey)}
            style={{
              padding: '10px 18px',
              border: 'none',
              borderBottom: `2px solid ${mainTab === tabKey ? colors.primary : 'transparent'}`,
              background: 'transparent',
              color: mainTab === tabKey ? colors.primary : colors.textSecondary,
              fontWeight: mainTab === tabKey ? 600 : 400,
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            {MAIN_TAB_LABELS[tabKey]}
          </button>
        ))}
      </div>

      {mainTab === 'pets' ? (
        <div data-testid="pet_content">
          <SubTabBar tabs={SUB_TAB_KEYS} active={petSubTab} onChange={(t) => setPetSubTab(t as SubTab)} testId="pet_subtabs" tabLabels={SUB_TAB_LABELS} />
          {petSubTab === 'evaluation' ? (
            /* 综合评价：本地离线评价数据，独立渲染且不显示时间筛选栏 */
            <EvaluationRankingView />
          ) : petSubTab === 'matchup' ? (
            /* 对位胜率（ADR-060 v1.9 meta 天敌榜查询形态）：独立拉取，自带精灵选择器 */
            <MatchupView pets={pets} seasonId={seasonId} timeRange={toApiRange(range)} />
          ) : (
            <>
              <TimeFilterBar range={range} onChangeRange={setRange} seasons={seasons} seasonId={seasonId} onChangeSeason={setSeasonId} seasonLoadFailed={seasonsLoadFailed} />
              <HarmonyCard>
                {loading ? (
                  <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('data_hub_loading')}</div>
                ) : loadFailed ? (
                  <div data-testid="pet_load_failed">
                    <EmptyState icon="⚠️" title={t('data_hub_load_failed')} actionLabel={t('retry')} onAction={handleRetry} />
                  </div>
                ) : petSubTab === 'tier' ? (
                  <TierListView namesByTier={petTiers} onPetClick={navigateToPetDataDetail} />
                ) : petRows.length === 0 ? (
                  <DataEmpty />
                ) : (
                  <>
                    {petSampleNote && (
                      <div
                        data-testid="pet_sample_note"
                        style={{
                          padding: '8px 10px',
                          fontSize: 12,
                          color: petMeta?.sample_sufficient ? colors.textSecondary : colors.warning,
                          borderBottom: `1px solid ${colors.border}`,
                        }}
                      >
                        {petSampleNote}
                      </div>
                    )}
                    <UsageTable rows={petRows} sortKey={sortKey} sortAsc={sortAsc} onSort={handleSort} onRowClick={navigateToPetDataDetail} showRank={petMeta?.sample_sufficient !== false} />
                  </>
                )}
              </HarmonyCard>
            </>
          )}
        </div>
      ) : mainTab === 'teams' ? (
        <div data-testid="formation_content">
          <SubTabBar tabs={FORMATION_SUB_TAB_KEYS} active={formationSubTab} onChange={(t) => setFormationSubTab(t as SubTab)} testId="formation_subtabs" tabLabels={SUB_TAB_LABELS} />
          <TimeFilterBar range={range} onChangeRange={setRange} seasons={seasons} seasonId={seasonId} onChangeSeason={setSeasonId} />
          {/* ADR-305 AD-2：数据集切换已退役——公开面主口径统一为真实对局（pvp_frames），
              自报总体撤出公开页；此处仅保留口径说明文字（不含交互）。 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: colors.textTertiary }} data-testid="formation_caliber_note">
              {t('data_hub_dataset_pvp_frames')} · {t('data_hub_winrate_player_note')}
            </span>
          </div>
          <HarmonyCard>
            {loading ? (
              <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('data_hub_loading')}</div>
            ) : loadFailed ? (
              <div data-testid="formation_load_failed">
                <EmptyState icon="⚠️" title={t('data_hub_load_failed')} actionLabel={t('retry')} onAction={handleRetry} />
              </div>
            ) : formationSubTab === 'tier' ? (
              teamTiers.length === 0 ? (
                <DataEmpty />
              ) : (
                teamTiers.map((g) => (
                  <TeamTierSection
                    key={g.tier}
                    tier={g.tier}
                    entries={g.teams}
                    prior={teamPrior}
                    onOpen={setSourceEntry}
                  />
                ))
              )
            ) : teamGroups.length === 0 ? (
              <DataEmpty />
            ) : (
              /* ADR-303 D4：固定部分相同的随机变体合并成一张卡；独立骨架区已并入卡内第二层 */
              <TeamGroupedList
                groups={teamGroups}
                tierMap={teamTierMap}
                /* 旧服务端无 meta ⇒ 按不充分处理（不排假名次，L1-019） */
                sampleSufficient={teamMeta?.sample_sufficient === true}
                activeUsers={teamMeta?.active_users ?? 0}
                minPlayers={teamMeta?.min_players ?? 10}
                onOpenGroup={(g) => {
                  if (g.randomVariants.length > 0) {
                    setVariantGroup(g);
                  } else if (g.fixed) {
                    setSourceEntry(g.fixed);
                  }
                }}
              />
            )}
          </HarmonyCard>
        </div>
      ) : (
        <div data-testid="skill_content">
          <SubTabBar
            tabs={SKILL_SUB_TAB_KEYS}
            active={skillSubTab}
            onChange={(t) => setSkillSubTab(t as SkillSubTab)}
            testId="skill_subtabs"
            tabLabels={SKILL_SUB_TAB_LABELS}
          />
          <TimeFilterBar range={range} onChangeRange={setRange} seasons={seasons} seasonId={seasonId} onChangeSeason={setSeasonId} />
          {/* ADR-305：口径说明（真实对局主口径；使用面 ≠ 携带面） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: colors.textTertiary }} data-testid="skill_caliber_note">
              {t('data_hub_dataset_pvp_frames')} ·{' '}
              {skillSubTab === 'usage' ? t('data_hub_skill_caliber_usage') : t('data_hub_skill_caliber_config')}
              {skillUsage && skillUsage.unresolvedEntries > 0
                ? ` · ${t('data_hub_skill_unresolved_note', { count: skillUsage.unresolvedEntries })}`
                : ''}
            </span>
          </div>
          <HarmonyCard>
            {loading ? (
              <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('data_hub_loading')}</div>
            ) : skillsFailed ? (
              <div data-testid="skill_load_failed">
                <EmptyState icon="⚠️" title={t('data_hub_load_failed')} actionLabel={t('retry')} onAction={handleRetry} />
              </div>
            ) : skillSubTab === 'usage' ? (
              <SkillUsageTable data={skillUsage} />
            ) : (
              <PetConfigSections data={petConfig} />
            )}
          </HarmonyCard>
        </div>
      )}
      {/* ADR-303 D2：数据来源信息条（三 Tab 共用；字段缺席如实不出条） */}
      {mainTab === 'pets' && petMeta ? (
        <DataProvenanceBar
          windowSince={petMeta.window_since}
          windowUntil={petMeta.window_until}
          countedGames={petMeta.counted_games}
          activeUsers={petMeta.active_users}
        />
      ) : mainTab === 'teams' && teamMeta ? (
        <DataProvenanceBar
          windowSince={teamMeta.window_since}
          windowUntil={teamMeta.window_until}
          countedGames={teamMeta.counted_games}
          activeUsers={teamMeta.active_users}
        />
      ) : mainTab === 'skills' && skillUsage ? (
        <DataProvenanceBar countedGames={skillUsage.countedGames} activeUsers={skillUsage.activeUsers} />
      ) : null}
      {/* ADR-303 D4：第二层变体弹层 */}
      <TeamVariantsModal
        open={variantGroup !== null}
        group={variantGroup}
        onOpenVariant={(variantKey) => {
          const g = variantGroup;
          if (!g) return;
          if (variantKey.startsWith('fixed:') && g.fixed) {
            setSourceEntry(g.fixed);
            return;
          }
          const sk = g.randomVariants.find((v) => `random:${v.skeleton_key}` === variantKey);
          if (sk) {
            // 骨架变体的来源：用骨架键合成最小 entry 走同一弹层（pet_names=固定位名）。
            setSourceEntry({
              team_identity: sk.skeleton_key,
              pet_names: sk.fixed_pet_names,
              resonance_magic_name: null,
              usage_count: sk.usage_count,
              win_count: sk.win_count,
              loss_count: sk.loss_count,
              win_rate: sk.win_rate,
              win_rate_decided: sk.win_rate_decided,
              win_rate_player: sk.win_rate_player ?? null,
              win_rate_sufficient: sk.win_rate_sufficient,
              has_public_source: sk.has_public_source ?? false,
              source_lineups: sk.source_lineups ?? [],
              form_uids: sk.form_uids ?? [],
            } as TeamCompositionEntry);
          }
        }}
        onClose={() => setVariantGroup(null)}
      />
      {sourceEntry && (
        <SourceLineupsModal
          open
          subtitle={[
            typeof sourceEntry.pick_rate_player === 'number'
              ? t('plaza_common_usage_rate', { pct: (sourceEntry.pick_rate_player * 100).toFixed(1) })
              : null,
            t('plaza_common_usage_count', { count: sourceEntry.usage_count }),
          ]
            .filter(Boolean)
            .join(' · ')}
          sources={sourceEntry.source_lineups ?? []}
          formUids={sourceEntry.form_uids}
          petNames={sourceEntry.pet_names ?? []}
          avatarByFormUid={avatarByFormUid}
          onClose={() => setSourceEntry(null)}
        />
      )}
    </div>
  );
}
