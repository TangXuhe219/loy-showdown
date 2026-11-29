/**
 * 羁绊排行 · 族系详情（ADR-384 D6-2 / D6-3）。
 *
 * 两个视图（同一路由内切换，返回榜单页不丢上下文）：
 * 1. **本期榜单**：期次选择器 + 该期真实 Top100（名次/昵称/等级/羁绊分/击杀/场次）+ 综合分构成拆解；
 * 2. **跨期趋势**：综合分名次变化（↑/↓，用户指定最能直观反映强弱）+ 综合分曲线 + 原始四项曲线。
 *
 * 口径：热度是**当期相对值**，趋势以原始四项与名次为主；首期无差分（不拿 0 冒充）。
 * ✅ 符合 L1-003（纯展示，算分在服务端）、L1-007/008（tokens）、L1-019（缺数据显式说明）
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import {
  colors,
  spacing,
  typography,
  borderRadius,
  HarmonyCard,
  PetAvatar,
  ranking,
  Skeleton,
  EmptyState,
  Dropdown,
  useResponsive,
} from '@loyshowdown/shared-ui';
import { ArrowLeft } from 'lucide-react';
import {
  fetchGameRankFamily,
  fetchGameRankFamilyTrend,
  fetchGameRankSnapshots,
  isForbiddenError,
  type FamilyDetailResponse,
  type FamilyTrendResponse,
  type SnapshotMeta,
  type TrendPoint,
} from '../api/gameRank';
import { GameRankLoginGate } from '../components/gameRank/GameRankLoginGate';
import { loadPetCatalog, petAvatarUrl } from '../data/petCatalog';
import {
  buildPokedexIndex,
  formatCapturedAt,
  formatEntryExtra,
  formatHeat,
  formatInt,
  formatMean,
  formatMemberCount,
  resolveAvatar,
  shortPeriod,
  type FamilyAvatarHit,
} from '../data/gameRankView';
import { COMPOSITION_COLORS, RankDeltaBadge } from '../components/gameRank/HeatCompositionBar';
import { HeatHelpPopover } from '../components/gameRank/HeatHelpPopover';
import { TrendSparkline } from '../components/gameRank/TrendSparkline';
import { deltaColor, useDeltaColors } from '../hooks/useDeltaColors';

type TabKey = 'board' | 'trend';

/** 本期榜单行（Top100 真实榜）。 */
function EntryRow({
  rank,
  name,
  level,
  score,
  kills,
  games,
  isCompact,
  platformUser,
}: {
  rank: number;
  name: string;
  level: string;
  score: string;
  kills: string;
  games: string;
  isCompact: boolean;
  /** 平台用户（强证据命中）：在名字后画小红花，只标不露名 */
  platformUser?: boolean;
}) {
  const { t } = useTranslation();
  const medal =
    rank === 1 ? ranking.medalGold : rank === 2 ? ranking.medalSilver : rank === 3 ? ranking.medalBronze : null;
  return (
    <div
      data-testid="game_rank_entry_row"
      style={{
        display: 'grid',
        gridTemplateColumns: isCompact ? '36px 1fr 84px' : '44px minmax(120px, 1fr) 64px 96px 80px 80px',
        alignItems: 'center',
        gap: spacing.sm,
        padding: '8px 12px',
        borderTop: `1px solid ${colors.border}`,
        fontSize: 12,
      }}
    >
      <span
        style={{
          fontWeight: 700,
          color: medal ?? colors.textSecondary,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {rank}
      </span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        <span
          style={{
            color: colors.text,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {name}
        </span>
        {platformUser && (
          <span
            data-testid="game_rank_platform_badge"
            title={t('game_rank_platform_user')}
            aria-label={t('game_rank_platform_user')}
            style={{ color: colors.error, fontSize: 12, lineHeight: 1 }}
          >
            ✿
          </span>
        )}
      </span>
      {!isCompact && (
        <>
          <span style={{ color: colors.textSecondary, textAlign: 'right' }}>{level}</span>
          <span
            style={{
              color: colors.text,
              fontWeight: 600,
              textAlign: 'right',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {score}
          </span>
          <span style={{ color: colors.textSecondary, textAlign: 'right' }}>{kills}</span>
          <span style={{ color: colors.textSecondary, textAlign: 'right' }}>{games}</span>
        </>
      )}
      {isCompact && (
        <span style={{ color: colors.text, fontWeight: 600, textAlign: 'right' }}>{score}</span>
      )}
    </div>
  );
}

/** 趋势·名次变化表：每期一行，含 ↑/↓。 */
function RankTrendTable({ points }: { points: TrendPoint[] }) {
  const { t } = useTranslation();
  return (
    <div>
      {points.map((p) => (
        <div
          key={p.period}
          data-testid="game_rank_trend_rank_row"
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 64px 56px 64px',
            alignItems: 'center',
            gap: spacing.sm,
            padding: '6px 0',
            borderTop: `1px solid ${colors.border}`,
            fontSize: 12,
          }}
        >
          <span style={{ color: colors.textSecondary }}>{shortPeriod(p.period)}</span>
          <span
            style={{
              color: colors.text,
              fontWeight: 600,
              textAlign: 'right',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {t('game_rank_trend_rank_n', { n: p.heatRank })}
          </span>
          <span style={{ textAlign: 'right' }}>
            <RankDeltaBadge delta={p.heatRankDelta} />
          </span>
          <span
            style={{
              color: colors.textTertiary,
              textAlign: 'right',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {formatHeat(p.heat)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 趋势·单指标卡（原始四项共用）。 */
function MetricTrendCard({
  title,
  color,
  points,
  pick,
  format,
}: {
  title: string;
  color: string;
  points: TrendPoint[];
  pick: (p: TrendPoint) => number;
  format: (v: number) => string;
}) {
  const palette = useDeltaColors();
  const values = points.map(pick);
  const latest = values[values.length - 1];
  const prev = values.length > 1 ? values[values.length - 2] : null;
  const delta = prev === null ? null : latest - prev;
  return (
    <div
      style={{
        border: `1px solid ${colors.border}`,
        borderRadius: borderRadius.md,
        padding: spacing.sm,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          marginBottom: 2,
          fontSize: 11,
          color: colors.textSecondary,
        }}
      >
        <span>{title}</span>
        <span style={{ color, fontWeight: 700 }}>
          {format(latest)}
          {delta !== null && delta !== 0 && (
            <span style={{ marginLeft: 4, color: deltaColor(palette, delta) }}>
              {delta > 0 ? '+' : '−'}
              {format(Math.abs(delta))}
            </span>
          )}
        </span>
      </div>
      <TrendSparkline values={values} color={color} height={40} />
    </div>
  );
}

export default function GameRankFamilyPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isCompact } = useResponsive();
  const params = useParams<{ familyId: string }>();
  const familyId = Number(params.familyId);
  const famIdValid = Number.isFinite(familyId) && familyId > 0;

  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [period, setPeriod] = useState('');
  const [detail, setDetail] = useState<FamilyDetailResponse | null>(null);
  const [trend, setTrend] = useState<FamilyTrendResponse | null>(null);
  const [tab, setTab] = useState<TabKey>('board');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [loginRequired, setLoginRequired] = useState(false);
  const [pokedexIndex, setPokedexIndex] = useState<Map<number, FamilyAvatarHit>>(new Map());

  useEffect(() => {
    let alive = true;
    void loadPetCatalog()
      .then((catalog) => {
        if (alive) setPokedexIndex(buildPokedexIndex(catalog));
      })
      .catch(() => {
        /* 头像缺省，不影响数据 */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void fetchGameRankSnapshots()
      .then((res) => {
        if (alive) setSnapshots(res.periods);
      })
      .catch(() => {
        /* 期次选择器缺失不挡详情（详情自己会回落最新期） */
      });
    return () => {
      alive = false;
    };
  }, []);

  const loadDetail = useCallback(
    async (p: string) => {
      if (!Number.isFinite(familyId) || familyId <= 0) {
        setError(true);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(false);
      setLoginRequired(false);
      try {
        const res = await fetchGameRankFamily(familyId, p || undefined);
        setDetail(res);
        setPeriod(res.period);
      } catch (e) {
        // 匿名访问被锁族系（ADR-397）：403 → 登录引导，不是错误
        if (isForbiddenError(e)) setLoginRequired(true);
        else setError(true);
      } finally {
        setLoading(false);
      }
    },
    [familyId],
  );

  useEffect(() => {
    void loadDetail('');
  }, [loadDetail]);

  useEffect(() => {
    if (!Number.isFinite(familyId) || familyId <= 0) return;
    let alive = true;
    void fetchGameRankFamilyTrend(familyId)
      .then((res) => {
        if (alive) setTrend(res);
      })
      .catch(() => {
        if (alive) setTrend(null);
      });
    return () => {
      alive = false;
    };
  }, [familyId]);

  const avatar = useMemo(
    () => (detail ? resolveAvatar(pokedexIndex, detail.family) : null),
    [detail, pokedexIndex],
  );
  const avatarSrc = avatar ? petAvatarUrl(avatar.family.name, avatar.form) : null;

  const periodOptions = useMemo(
    () =>
      snapshots
        .slice()
        .reverse()
        .map((s) => ({ value: s.period, label: shortPeriod(s.period) })),
    [snapshots],
  );

  const back = (
    <button
      type="button"
      data-testid="game_rank_back"
      onClick={() => navigate('/game-rank')}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '4px 10px 4px 4px',
        border: 'none',
        background: 'transparent',
        color: colors.textSecondary,
        fontSize: 12,
        cursor: 'pointer',
      }}
    >
      <ArrowLeft size={14} /> {t('game_rank_back_to_list')}
    </button>
  );

  if (loginRequired) {
    return (
      <div style={{ padding: spacing.xl }}>
        {back}
        <div style={{ height: spacing.sm }} />
        <GameRankLoginGate
          title={t('game_rank_login_gate_title')}
          description={t('game_rank_detail_login_desc')}
          onLogin={() => navigate('/login')}
        />
      </div>
    );
  }

  if (loading && !detail) {
    return (
      <div style={{ padding: spacing.xl }}>
        {back}
        <div style={{ height: spacing.sm }} />
        <Skeleton width="100%" height={96} />
        <div style={{ height: spacing.md }} />
        <Skeleton width="100%" height={280} />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div style={{ padding: spacing.xl }}>
        {back}
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, marginBottom: spacing.md }}>
            {famIdValid ? t('game_rank_load_failed') : t('game_rank_family_not_found')}
          </div>
          <div style={{ display: 'flex', gap: spacing.sm, justifyContent: 'center' }}>
            {famIdValid && (
              <button
                type="button"
                onClick={() => void loadDetail(period)}
                style={{
                  padding: '8px 20px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {t('retry')}
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/game-rank')}
              style={{
                padding: '8px 20px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.text,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('game_rank_back_to_list')}
            </button>
          </div>
        </HarmonyCard>
      </div>
    );
  }

  const fam = detail.family;
  const points = trend?.periods ?? [];

  return (
    <div style={{ padding: spacing.xl }}>
      {back}

      {/* 头部 + 视图切换合并为**置顶条**（用户 2026-11-22：滚动时保留家族名与本/跨期切换）。
          <main> 是滚动容器 ⇒ sticky top:0 正好贴在导航下方。 */}
      <div
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 15,
          background: colors.background,
          paddingTop: spacing.sm,
          paddingBottom: spacing.sm,
          marginBottom: spacing.sm,
        }}
        data-testid="game_rank_family_sticky"
      >
        <HarmonyCard padding="12px">
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
            <PetAvatar src={avatarSrc ?? undefined} name={fam.familyName} size={36} />
            <div style={{ flex: 1, minWidth: 120 }}>
              <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text }}>
                {fam.familyName}
              </div>
              <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 1 }}>
                #{fam.familyId}
                {!fam.nameResolved && ` · ${t('game_rank_name_unresolved')}`}
              </div>
              {/* 用户 2026-11-22：综合分之外，人数/最高分/平均分/最低分要**呈现原始值**，不要都揉成分数 */}
              <div
                data-testid="game_rank_family_raw_metrics"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 10,
                  marginTop: 3,
                  fontSize: 11,
                  color: colors.textSecondary,
                }}
              >
                <span>{t('game_rank_members_value', { n: formatMemberCount(fam) })}</span>
                <span>
                  {t('game_rank_col_top1')} <b style={{ color: colors.text }}>{formatInt(fam.top1)}</b>
                </span>
                <span>
                  {t('game_rank_col_mean')} <b style={{ color: colors.text }}>{formatMean(fam.meanScore)}</b>
                </span>
                <span>
                  {t('game_rank_col_min')} <b style={{ color: colors.text }}>{formatInt(fam.minScore)}</b>
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, justifyContent: 'flex-end' }}>
              <span style={{ fontSize: 11, color: colors.textSecondary }}>
                {fam.unranked ? t('game_rank_unranked') : t('game_rank_trend_rank_n', { n: fam.heatRank })}
              </span>
              <span
                style={{
                  fontSize: 20,
                  fontWeight: 700,
                  color: colors.primary,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {formatHeat(fam.heat)}
              </span>
              <span style={{ fontSize: 10, color: colors.textTertiary }}>
                {t('game_rank_heat_out_of')}
              </span>
              <HeatHelpPopover family={fam} />
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              gap: 8,
              alignItems: 'center',
              marginTop: spacing.sm,
              flexWrap: 'wrap',
            }}
          >
            {(['board', 'trend'] as TabKey[]).map((k) => (
              <button
                key={k}
                type="button"
                data-testid={`game_rank_tab_${k}`}
                onClick={() => setTab(k)}
                aria-pressed={tab === k}
                style={{
                  padding: '6px 12px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${tab === k ? colors.primary : colors.border}`,
                  background: tab === k ? colors.primarySoft : colors.surface,
                  color: tab === k ? colors.primary : colors.textSecondary,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {k === 'board' ? t('game_rank_tab_board') : t('game_rank_tab_trend')}
              </button>
            ))}
            {tab === 'board' && periodOptions.length > 0 && (
              <div style={{ marginLeft: 'auto' }} data-testid="game_rank_family_period_select_wrap">
                <Dropdown
                  value={period}
                  options={periodOptions}
                  onChange={(v) => void loadDetail(v)}
                  compact
                  ariaLabel={t('game_rank_period_select')}
                  align="right"
                  testId="game_rank_family_period_select"
                />
              </div>
            )}
          </div>
        </HarmonyCard>
      </div>

      {tab === 'board' ? (
        <HarmonyCard padding="0">
          <div
            style={{
              padding: '10px 12px',
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: spacing.sm,
              flexWrap: 'wrap',
            }}
          >
            <span style={{ fontSize: 12, fontWeight: 700, color: colors.text }}>
              {t('game_rank_board_title', { n: detail.entryCount })}
            </span>
            {/* 采集时间从头部条移到这里：保留溯源信息又不占置顶条 */}
            <span style={{ fontSize: 10, color: colors.textTertiary }}>
              {t('game_rank_captured')} {formatCapturedAt(detail.capturedAt)}
            </span>
          </div>
          {detail.entries.length === 0 ? (
            <div style={{ padding: spacing.xl }}>
              <EmptyState
                title={t('game_rank_board_empty')}
                subtitle={t('game_rank_board_empty_hint')}
              />
            </div>
          ) : (
            <>
              {!isCompact && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '44px minmax(120px, 1fr) 64px 96px 80px 80px',
                    gap: spacing.sm,
                    padding: '6px 12px',
                    fontSize: 11,
                    color: colors.textTertiary,
                    borderTop: `1px solid ${colors.border}`,
                  }}
                >
                  <span>{t('game_rank_col_rank')}</span>
                  <span>{t('game_rank_col_player')}</span>
                  <span style={{ textAlign: 'right' }}>{t('game_rank_col_level')}</span>
                  <span style={{ textAlign: 'right' }}>{t('game_rank_col_score')}</span>
                  <span style={{ textAlign: 'right' }}>{t('game_rank_col_kills')}</span>
                  <span style={{ textAlign: 'right' }}>{t('game_rank_col_games')}</span>
                </div>
              )}
              {detail.entries.map((e) => {
                const extra = formatEntryExtra(e);
                return (
                  <EntryRow
                    key={`${e.familyId}-${e.rank}`}
                    rank={e.rank}
                    name={e.name ?? t('game_rank_player_anonymous')}
                    level={e.level === null ? '—' : String(e.level)}
                    score={formatInt(e.score)}
                    kills={extra.kills}
                    games={extra.games}
                    isCompact={isCompact}
                    platformUser={e.platformUser}
                  />
                );
              })}
            </>
          )}
        </HarmonyCard>
      ) : (
        <div style={{ display: 'grid', gap: spacing.md }}>
          <HarmonyCard>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                marginBottom: spacing.sm,
              }}
            >
              <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text }}>
                {t('game_rank_trend_rank_title')}
              </div>
              <span style={{ fontSize: 11, color: colors.textTertiary }}>
                {t('game_rank_trend_periods_n', { n: points.length })}
              </span>
            </div>
            {points.length < 2 ? (
              <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.7 }}>
                {points.length === 1
                  ? t('game_rank_trend_need_more_one', { period: shortPeriod(points[0].period) })
                  : t('game_rank_trend_need_more_none')}
              </div>
            ) : (
              <RankTrendTable points={points} />
            )}
          </HarmonyCard>

          {points.length >= 2 && (
            <>
              <HarmonyCard>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    marginBottom: spacing.sm,
                    flexWrap: 'wrap',
                    gap: 4,
                  }}
                >
                  <div style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text }}>
                    {t('game_rank_trend_heat_title')}
                  </div>
                  <span style={{ fontSize: 11, color: colors.textTertiary }}>
                    {t('game_rank_relative_hint')}
                  </span>
                </div>
                <TrendSparkline
                  values={points.map((p) => p.heat)}
                  color={colors.primary}
                  height={72}
                  minLabel={t('game_rank_trend_heat_low')}
                />
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 10,
                    color: colors.textTertiary,
                    marginTop: 4,
                  }}
                >
                  <span>{shortPeriod(points[0].period)}</span>
                  <span>{shortPeriod(points[points.length - 1].period)}</span>
                </div>
              </HarmonyCard>

              <div
                style={{
                  display: 'grid',
                  gap: spacing.sm,
                  gridTemplateColumns: isCompact ? '1fr' : '1fr 1fr',
                }}
              >
                <MetricTrendCard
                  title={t('game_rank_factor_population')}
                  color={COMPOSITION_COLORS.population}
                  points={points}
                  pick={(p) => p.viewCount}
                  format={(v) => formatInt(v)}
                />
                <MetricTrendCard
                  title={t('game_rank_factor_top1')}
                  color={COMPOSITION_COLORS.top1}
                  points={points}
                  pick={(p) => p.top1}
                  format={(v) => formatInt(v)}
                />
                <MetricTrendCard
                  title={t('game_rank_factor_mean')}
                  color={COMPOSITION_COLORS.mean}
                  points={points}
                  pick={(p) => p.meanScore}
                  format={(v) => formatMean(v)}
                />
                <MetricTrendCard
                  title={t('game_rank_factor_min')}
                  color={COMPOSITION_COLORS.min}
                  points={points}
                  pick={(p) => p.minScore}
                  format={(v) => formatInt(v)}
                />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
