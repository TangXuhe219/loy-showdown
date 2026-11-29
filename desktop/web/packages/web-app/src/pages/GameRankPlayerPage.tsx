/**
 * 平台玩家详情（ADR-385 D4 扩展）：点玩家 → 他当期上榜了哪些精灵 → 展开看「那只精灵」的跨期变化。
 *
 * 数据：`/game-rank/player/{infoId}` + `/game-rank/player/{infoId}/family/{familyId}/trend`；
 * 本页只渲染与格式化（L1-003）。小红花与玩家榜同口径：`platformUser` 来自服务端强证据，只标不露名。
 *
 * ✅ 符合 L1-007/008（tokens）、L1-019（首期无差分显式说明，不拿 0 冒充）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import {
  colors,
  spacing,
  typography,
  borderRadius,
  HarmonyCard,
  PetAvatar,
  Skeleton,
  EmptyState,
  useResponsive,
} from '@loyshowdown/shared-ui';
import { ArrowLeft, ChevronDown, ChevronRight } from 'lucide-react';
import {
  ANON_PREVIEW_LIMIT,
  fetchGameRankPlayerDetail,
  fetchGameRankPlayerFamilyTrend,
  isForbiddenError,
  type PlayerFamilyTrendResponse,
  type PlayerSpiritRow,
} from '../api/gameRank';
import { GameRankLoginGate } from '../components/gameRank/GameRankLoginGate';
import { loadPetCatalog, petAvatarUrl } from '../data/petCatalog';
import { buildPokedexIndex, formatInt, formatMean, resolveAvatar, type FamilyAvatarHit } from '../data/gameRankView';
import { RankDeltaBadge } from '../components/gameRank/HeatCompositionBar';
import { TrendSparkline } from '../components/gameRank/TrendSparkline';
import { deltaColor, useDeltaColors } from '../hooks/useDeltaColors';

/** 单只精灵的展开行：期次 / 名次 / 羁绊分 / 变化。 */
function SpiritTrend({ infoId, familyId }: { infoId: string; familyId: number }) {
  const { t } = useTranslation();
  const palette = useDeltaColors();
  const [data, setData] = useState<PlayerFamilyTrendResponse | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    void fetchGameRankPlayerFamilyTrend(infoId, familyId)
      .then((res) => alive && setData(res))
      .catch(() => alive && setData(null))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [infoId, familyId]);

  if (loading) {
    return <div style={{ fontSize: 12, color: colors.textSecondary }}>{t('loading')}</div>;
  }
  if (!data || data.points.length === 0) {
    return <div style={{ fontSize: 12, color: colors.textSecondary }}>{t('game_rank_trend_need_more_none')}</div>;
  }
  return (
    <div>
      <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 4 }}>
        {t('game_rank_player_trend_title')}
      </div>
      {data.points.length < 2 ? (
        <div style={{ fontSize: 12, color: colors.textSecondary }}>{t('game_rank_player_trend_empty')}</div>
      ) : (
        <>
          {/* 用户口径（2026-11-22）：名次比分数直观 ⇒ 曲线画名次（数值越小越好 → 反向纵轴） */}
          <TrendSparkline
            values={data.points.map((p) => p.rank)}
            color={colors.primary}
            height={44}
            invert
          />
          <div style={{ marginTop: 6 }}>
            {data.points.map((p) => (
              <div
                key={p.period}
                data-testid="game_rank_player_trend_row"
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 64px 84px 68px 76px',
                  gap: spacing.sm,
                  padding: '4px 0',
                  fontSize: 12,
                  borderTop: `1px solid ${colors.border}`,
                }}
              >
                <span style={{ color: colors.textSecondary }}>{p.period}</span>
                <span
                  style={{
                    textAlign: 'right',
                    color: colors.text,
                    fontWeight: 700,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {t('game_rank_trend_rank_n', { n: p.rank })}
                </span>
                <span style={{ textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {formatInt(p.score)}
                </span>
                <span style={{ textAlign: 'right' }}>
                  <RankDeltaBadge delta={p.rankDelta} />
                </span>
                <span
                  style={{
                    textAlign: 'right',
                    color: deltaColor(palette, p.scoreDelta ?? 0),
                  }}
                >
                  {p.scoreDelta === null ? '' : p.scoreDelta > 0 ? `+${formatInt(p.scoreDelta)}` : formatInt(p.scoreDelta)}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default function GameRankPlayerPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isCompact } = useResponsive();
  const params = useParams<{ infoId: string }>();
  const infoId = (params.infoId ?? '').trim();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [loginRequired, setLoginRequired] = useState(false);
  const [data, setData] = useState<Awaited<ReturnType<typeof fetchGameRankPlayerDetail>> | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  /** 详情范围（ADR-415）：默认赛季 = 历史视角（历史精灵 + 每只最高） */
  const [range, setRange] = useState<'period' | 'season' | 'all'>('season');
  const [pokedexIndex, setPokedexIndex] = useState<Map<number, FamilyAvatarHit>>(new Map());

  useEffect(() => {
    let alive = true;
    void loadPetCatalog()
      .then((catalog) => alive && setPokedexIndex(buildPokedexIndex(catalog)))
      .catch(() => {
        /* 头像缺省即可 */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!infoId) {
      setError(true);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(false);
    setLoginRequired(false);
    void fetchGameRankPlayerDetail(infoId, undefined, range)
      .then((res) => alive && setData(res))
      .catch((e) => {
        if (!alive) return;
        // 匿名访问玩家详情（ADR-397）：403 → 登录引导
        if (isForbiddenError(e)) setLoginRequired(true);
        else setError(true);
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [infoId, range]);

  const back = (
    <button
      type="button"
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
      <ArrowLeft size={14} /> {t('game_rank_player_back')}
    </button>
  );

  if (loginRequired) {
    return (
      <div style={{ padding: spacing.xl }}>
        {back}
        <div style={{ height: spacing.sm }} />
        <GameRankLoginGate
          title={t('game_rank_login_gate_title')}
          description={t('game_rank_players_login_desc', { n: ANON_PREVIEW_LIMIT })}
          onLogin={() => navigate('/login')}
        />
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div style={{ padding: spacing.xl }}>
        {back}
        <div style={{ height: spacing.sm }} />
        <Skeleton width="100%" height={88} />
        <div style={{ height: spacing.md }} />
        <Skeleton width="100%" height={240} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div style={{ padding: spacing.xl }}>
        {back}
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, marginBottom: spacing.md }}>
            {t('game_rank_family_not_found')}
          </div>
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
            {t('game_rank_player_back')}
          </button>
        </HarmonyCard>
      </div>
    );
  }

  const player = data.player;
  const rangePeriods = data.periods ?? [];
  const isHistory = range !== 'period';
  const rangeName =
    range === 'season'
      ? (data.season?.name ?? t('game_rank_range_season'))
      : range === 'all'
        ? t('game_rank_range_all')
        : '';
  const rangeText = isHistory
    ? `${rangeName}${rangePeriods.length ? ` · ${t('game_rank_player_periods_n', { n: rangePeriods.length })}` : ''}`
    : `${t('game_rank_period')} ${data.period}`;
  const spiritCount = isHistory ? (player.rangeSpiritCount ?? player.spiritCount) : player.spiritCount;
  const totalScore = isHistory ? (player.rangeTotalScore ?? player.totalScore) : player.totalScore;
  const avgPerPeriod = totalScore / Math.max(1, isHistory ? rangePeriods.length : 1);

  const renderSpirit = (row: PlayerSpiritRow) => {
    const avatar = resolveAvatar(pokedexIndex, {
      pokedexNo: row.pokedexNo,
      nameResolved: row.nameResolved,
    });
    const src = avatar ? petAvatarUrl(avatar.family.name, avatar.form) : null;
    const open = expanded === row.familyId;
    return (
      <div key={row.familyId} data-testid="game_rank_player_spirit_row">
        <div
          role="button"
          tabIndex={0}
          onClick={() => setExpanded(open ? null : row.familyId)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') setExpanded(open ? null : row.familyId);
          }}
          style={{
            display: 'grid',
            // 用户 2026-11-22：这里要**那只精灵的名次**（直观），不是分数
            gridTemplateColumns: isCompact
              ? '28px 1fr 76px 26px'
              : '32px minmax(120px, 1fr) 62px 62px 74px 74px 70px 24px',
            alignItems: 'center',
            gap: spacing.sm,
            padding: '8px 12px',
            borderTop: `1px solid ${colors.border}`,
            cursor: 'pointer',
          }}
        >
          <PetAvatar src={src ?? undefined} name={row.familyName} size={26} />
          <span style={{ display: 'inline-flex', flexDirection: 'column', minWidth: 0 }}>
            <span style={{ fontSize: 12, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {row.familyName}
            </span>
            {isHistory && row.periodsOnBoard !== undefined && (
              <span style={{ fontSize: 10, color: colors.textTertiary }}>
                {t('game_rank_player_periods_n', { n: row.periodsOnBoard })}
              </span>
            )}
          </span>
          {/* 名次优先且加粗；分数降为次要信息（宽屏才显示） */}
          <span
            data-tooltip={isHistory ? t('game_rank_player_latest') : undefined}
            style={{
              fontSize: 13,
              textAlign: 'right',
              color: colors.text,
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {t('game_rank_trend_rank_n', { n: row.rank })}
          </span>
          {!isCompact && (
            <>
              <span
                data-tooltip={t('game_rank_player_best')}
                style={{ fontSize: 12, textAlign: 'right', color: colors.primary, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
              >
                {row.bestRank !== undefined ? t('game_rank_trend_rank_n', { n: row.bestRank }) : '—'}
              </span>
              <span
                data-tooltip={t('game_rank_player_top')}
                style={{ fontSize: 12, textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}
              >
                {formatInt(row.topScore ?? row.score)}
              </span>
              <span style={{ fontSize: 12, textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                {formatInt(row.score)}
              </span>
              <span style={{ fontSize: 11, textAlign: 'right', color: colors.textTertiary }}>
                {t('game_rank_col_kills')} {formatInt(row.kills)}
              </span>
            </>
          )}
          {open ? <ChevronDown size={14} color={colors.textTertiary} /> : <ChevronRight size={14} color={colors.textTertiary} />}
        </div>
        {open && (
          <div style={{ padding: '8px 12px 12px' }}>
            <SpiritTrend infoId={player.infoId} familyId={row.familyId} />
          </div>
        )}
      </div>
    );
  };

  return (
    <div style={{ padding: spacing.xl }}>
      {back}
      {/* 范围（ADR-415）：本期 = 当期四列原口径；赛季/总 = 历史精灵 + 每只最高 */}
      <div
        role="group"
        aria-label={t('game_rank_range')}
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: spacing.sm }}
      >
        <span style={{ fontSize: 11, color: colors.textTertiary }}>{t('game_rank_range')}</span>
        {(['period', 'season', 'all'] as const).map((r) => (
          <button
            key={r}
            type="button"
            data-testid={`game_rank_player_range_${r}`}
            aria-pressed={range === r}
            onClick={() => setRange(r)}
            style={{
              font: 'inherit',
              fontSize: 11,
              fontWeight: 600,
              padding: '4px 10px',
              borderRadius: 8,
              border: `1px solid ${colors.border}`,
              cursor: 'pointer',
              background: range === r ? colors.primarySoft : colors.surface,
              color: range === r ? colors.primary : colors.textSecondary,
            }}
          >
            {r === 'period'
              ? t('game_rank_range_period')
              : r === 'season'
                ? (data.season?.name ?? t('game_rank_range_season'))
                : t('game_rank_range_all')}
          </button>
        ))}
      </div>
      <HarmonyCard style={{ marginTop: spacing.sm, marginBottom: spacing.md }} padding="12px">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap' }}>
          <span style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text }}>
            {player.name ?? player.infoId}
          </span>
          {player.platformUser && (
            <span
              title={t('game_rank_platform_user')}
              aria-label={t('game_rank_platform_user')}
              style={{ color: colors.error, fontSize: 12 }}
            >
              ✿
            </span>
          )}
          <span style={{ fontSize: 11, color: colors.textTertiary }}>#{player.infoId}</span>
          <span style={{ marginLeft: 'auto', fontSize: 11, color: colors.textTertiary }}>
            {rangeText}
          </span>
        </div>
        <div style={{ display: 'flex', gap: spacing.lg, marginTop: 6, fontSize: 12, color: colors.textSecondary, flexWrap: 'wrap' }}>
          <span>
            {t('game_rank_col_spirit_count')} <b style={{ color: colors.text }}>{spiritCount}</b>
          </span>
          <span>
            {t(isHistory ? 'game_rank_player_accum_score' : 'game_rank_col_total_score')}{' '}
            <b style={{ color: colors.primary }}>{formatInt(totalScore)}</b>
          </span>
          <span>
            {t(isHistory ? 'game_rank_player_avg_period' : 'game_rank_player_avg_score')}{' '}
            <b style={{ color: colors.text }}>{formatMean(avgPerPeriod)}</b>
          </span>
        </div>
      </HarmonyCard>

      <HarmonyCard padding="0">
        <div style={{ padding: '10px 12px', fontSize: 12, fontWeight: 700, color: colors.text }}>
          {t('game_rank_player_spirits_title')}
        </div>
        {data.spirits.length === 0 ? (
          <div style={{ padding: spacing.xl }}>
            <EmptyState title={t('game_rank_players_empty')} />
          </div>
        ) : (
          data.spirits.map(renderSpirit)
        )}
      </HarmonyCard>
    </div>
  );
}
