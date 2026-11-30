/**
 * 平台玩家榜表格（ADR-385 D4/D6；ADR-415 生涯聚合）。
 *
 * 两种视角：
 * - `career=false`（本期）：旧四列口径（上榜精灵数 / 总羁绊分 / 最高单分 / 最佳名次）；
 * - `career=true`（范围聚合）：上榜次数 / 连续在榜 / 冠军次数 / 最佳名次 / 最高单榜分 /
 *   最高单期总分 / 平均总分（准入 ≥2 期）/ 累计人次 / 在榜区间。
 *
 * 口径：服务端已聚合并在**截断前排序**（避免「假榜」），本组件只渲染与格式化（L1-003）。
 * 小红花 = `platformUser`（强证据：账号绑定 ∪ 实战记录本人）；**只标不露名**（ADR-385 D4）。
 * ADR-435：两行式——第一行排名数据（原 UI 原样），第二行上榜精灵小头像条
 * （上限 10 + 「+N」直达玩家详情）；`showSpirits=false` 不渲染第二行 = 原本 UI。
 */
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, HarmonyCard, EmptyState, PetAvatar } from '@loyshowdown/shared-ui';
import type { GameRankPlayer, PlayerSortKey } from '../../api/gameRank';
import { formatInt, type RankSortDir } from '../../data/gameRankView';
import { LoySwitch } from '../ui/LoySwitch';
import { SortHeader, SortSelect } from './GameRankSortHeader';

export interface GameRankPlayersTableProps {
  players: GameRankPlayer[] | null;
  loading: boolean;
  isCompact: boolean;
  /** 当前期次（单期空态文案里显式带上，便于分辨「哪一期没人」） */
  period?: string;
  /** 生涯聚合视角（range != period） */
  career?: boolean;
  /** 聚合范围解析说明（期数 / 赛季回退提示；表头下方一行） */
  rangeSummary?: string;
  /** 请求失败：**不能显示成「没有玩家」**（用户 2026-11-22 把加载失败误读为无数据） */
  error?: boolean;
  onRetry?: () => void;
  /** 服务端排序（ADR-395 §七 / ADR-415）：截断前排序 */
  sortKey: PlayerSortKey;
  sortDir: RankSortDir;
  onSort: (key: PlayerSortKey) => void;
  /** ADR-435：精灵小头像开关（关闭 = 原本 UI，不渲染第二行） */
  showSpirits: boolean;
  onShowSpiritsChange: (next: boolean) => void;
  /** 族系 id → 头像 URL（复用族系榜 avatarByFamily；缺图回退首字） */
  avatarOf: (familyId: number) => string | null;
}

/** ADR-435：每行头像条展示上限（宽窄屏同一上限；超出走「+N」）。 */
const SPIRITS_DISPLAY_CAP = 10;

/** 生涯宽屏列（名次 + 玩家 + 9 个指标）；窄屏只显示当前排序指标。 */
const CAREER_GRID = '44px minmax(120px, 1fr) 72px 64px 64px 76px 96px 104px 96px 84px 104px';
const PERIOD_GRID = '48px minmax(140px, 1fr) 84px 104px 104px 92px';

const CAREER_COLUMNS: ReadonlyArray<{ key: PlayerSortKey; labelKey: string }> = [
  { key: 'periods', labelKey: 'game_rank_col_periods' },
  { key: 'streakNow', labelKey: 'game_rank_col_streak' },
  { key: 'champTimes', labelKey: 'game_rank_col_champ' },
  { key: 'bestRank', labelKey: 'game_rank_col_best_rank' },
  { key: 'topScore', labelKey: 'game_rank_col_top_score' },
  { key: 'bestPeriodTotal', labelKey: 'game_rank_col_best_period_total' },
  { key: 'avgScore', labelKey: 'game_rank_col_avg_score' },
  { key: 'spiritCount', labelKey: 'game_rank_col_spirit_periods' },
];

const PERIOD_COLUMNS: ReadonlyArray<{ key: PlayerSortKey; labelKey: string }> = [
  { key: 'spiritCount', labelKey: 'game_rank_col_spirit_count' },
  { key: 'totalScore', labelKey: 'game_rank_col_total_score' },
  { key: 'topScore', labelKey: 'game_rank_col_top_score' },
  { key: 'bestRank', labelKey: 'game_rank_col_best_rank' },
];

export function GameRankPlayersTable({
  players,
  loading,
  isCompact,
  error = false,
  onRetry,
  period,
  career = false,
  rangeSummary,
  sortKey,
  sortDir,
  onSort,
  showSpirits,
  onShowSpiritsChange,
  avatarOf,
}: GameRankPlayersTableProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (loading && !players) {
    return (
      <HarmonyCard padding="0">
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {t('loading')}
        </div>
      </HarmonyCard>
    );
  }
  if (error && (!players || players.length === 0)) {
    return (
      <HarmonyCard padding="0">
        <div style={{ padding: spacing.xl, textAlign: 'center' }}>
          <div style={{ fontSize: 13, color: colors.textSecondary, marginBottom: spacing.md }}>
            {t('game_rank_load_failed')}
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              style={{
                padding: '8px 20px',
                borderRadius: 999,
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
        </div>
      </HarmonyCard>
    );
  }
  if (!players || players.length === 0) {
    return (
      <HarmonyCard padding="0">
        <div style={{ padding: spacing.xl, textAlign: 'center' }}>
          <EmptyState
            title={
              career
                ? t('game_rank_players_empty_range', { range: rangeSummary || t('game_rank_range') })
                : t('game_rank_players_empty_period', { period: period ?? '—' })
            }
          />
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              style={{
                marginTop: spacing.sm,
                padding: '6px 16px',
                borderRadius: 999,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.textSecondary,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('retry')}
            </button>
          )}
        </div>
      </HarmonyCard>
    );
  }

  const columns = career ? CAREER_COLUMNS : PERIOD_COLUMNS;
  /** 窄屏单指标（跟着当前排序键走，避免「按 X 排却显示 Y」）。 */
  const compactMetric = (p: GameRankPlayer): { value: string; label: string } => {
    switch (sortKey) {
      case 'periods':
        return { value: String(p.periods ?? 0), label: t('game_rank_col_periods') };
      case 'streakNow':
        return { value: String(p.streakNow ?? 0), label: t('game_rank_col_streak') };
      case 'champTimes':
        return { value: String(p.champTimes ?? 0), label: t('game_rank_col_champ') };
      case 'bestPeriodTotal':
        return { value: formatInt(p.bestPeriodTotal ?? 0), label: t('game_rank_col_best_period_total') };
      case 'avgScore':
        return {
          value: p.avgScore === null || p.avgScore === undefined ? '—' : formatInt(p.avgScore),
          label: t('game_rank_col_avg_score'),
        };
      case 'spiritCount':
        return {
          value: String(p.spiritCount),
          label: t(career ? 'game_rank_col_spirit_periods' : 'game_rank_col_spirit_count'),
        };
      case 'topScore':
        return { value: formatInt(p.topScore), label: t('game_rank_col_top_score') };
      case 'bestRank':
        return { value: `#${p.bestRank}`, label: t('game_rank_col_best_rank') };
      default:
        return { value: formatInt(p.totalScore), label: t('game_rank_col_total_score') };
    }
  };

  return (
    <HarmonyCard padding="0">
      {/* ADR-435：范围说明 + 精灵小头像开关（关 = 原本 UI） */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.sm,
          flexWrap: 'wrap',
          padding: '8px 14px 0',
        }}
      >
        <span
          data-testid="game_rank_players_range_summary"
          style={{ fontSize: 11, color: colors.textTertiary }}
        >
          {rangeSummary}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: colors.textSecondary }}>
          {t('game_rank_spirits_toggle')}
          <LoySwitch
            checked={showSpirits}
            onChange={onShowSpiritsChange}
            ariaLabel={t('game_rank_spirits_toggle')}
            testId="game_rank_spirits_toggle"
          />
        </span>
      </div>
      {/* 生涯列较宽：宽屏整体横向滚动（表头与行同容器，避免错位/撑破卡片） */}
      <div style={{ overflowX: career && !isCompact ? 'auto' : 'visible' }}>
        <div style={{ minWidth: career && !isCompact ? 900 : undefined }}>
          {!isCompact && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: career ? CAREER_GRID : PERIOD_GRID,
                gap: spacing.md,
                padding: '10px 14px',
                fontSize: 11,
                color: colors.textTertiary,
              }}
            >
              <span>{t('game_rank_col_rank')}</span>
              <span>{t('game_rank_col_player_name')}</span>
              {columns.map((c) => (
                <SortHeader
                  key={c.key}
                  label={t(c.labelKey)}
                  active={sortKey === c.key}
                  dir={sortDir}
                  onClick={() => onSort(c.key)}
                  testId={`game_rank_players_sort_${c.key}`}
                />
              ))}
              {career && <span>{t('game_rank_col_period_span')}</span>}
            </div>
          )}
      {isCompact && (
        <div style={{ padding: '8px 12px', borderBottom: `1px solid ${colors.border}` }}>
          <SortSelect
            testId="game_rank_players_sort"
            options={columns.map((c) => ({ key: c.key, label: t(c.labelKey) }))}
            value={sortKey}
            dir={sortDir}
            onSelect={(k) => onSort(k as PlayerSortKey)}
            onToggleDir={() => onSort(sortKey)}
          />
        </div>
      )}
      {players.map((p, i) => (
        <div
          key={p.infoId ?? `row-${i}`}
          data-testid="game_rank_player_row"
          role={p.infoId ? 'button' : undefined}
          tabIndex={p.infoId ? 0 : undefined}
          onClick={() => {
            if (p.infoId) navigate(`/game-rank/player/${p.infoId}`);
          }}
          onKeyDown={(e) => {
            // 只处理行自身焦点的激活；子按钮（+N）自带激活，避免键盘双触发双导航
            if (e.target !== e.currentTarget) return;
            if (p.infoId && (e.key === 'Enter' || e.key === ' ')) {
              navigate(`/game-rank/player/${p.infoId}`);
            }
          }}
          style={{
            padding: '10px 14px',
            borderTop: `1px solid ${colors.border}`,
            cursor: p.infoId ? 'pointer' : 'default',
          }}
        >
          {/* 第一行：排名数据（原 UI 原样）；第二行：上榜精灵头像条（ADR-435，开关控制） */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isCompact ? '34px 1fr 72px' : career ? CAREER_GRID : PERIOD_GRID,
              alignItems: 'center',
              gap: isCompact ? 8 : spacing.md,
              fontSize: 12,
            }}
          >
          <span style={{ fontWeight: 700, color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
            {i + 1}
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
              {p.name ?? p.infoId ?? '—'}
            </span>
            {p.platformUser && (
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
          {!isCompact &&
            (career ? (
              <>
                <span
                  data-tooltip={t('game_rank_col_periods_hint')}
                  style={{ textAlign: 'right', color: colors.text, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
                >
                  {p.periods ?? 0}
                </span>
                <span
                  data-tooltip={t('game_rank_col_streak_hint', { best: p.streakBest ?? 0 })}
                  style={{ textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}
                >
                  {p.streakNow ?? 0}
                </span>
                <span style={{ textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {p.champTimes ?? 0}
                </span>
                <span style={{ textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {t('game_rank_trend_rank_n', { n: p.bestRank })}
                </span>
                <span style={{ textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {formatInt(p.topScore)}
                </span>
                <span style={{ textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {formatInt(p.bestPeriodTotal ?? 0)}
                </span>
                <span
                  data-tooltip={p.avgScore === null || p.avgScore === undefined ? t('game_rank_avg_admission') : undefined}
                  style={{
                    textAlign: 'right',
                    color: p.avgScore === null || p.avgScore === undefined ? colors.textTertiary : colors.text,
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {p.avgScore === null || p.avgScore === undefined ? '—' : formatInt(p.avgScore)}
                </span>
                <span style={{ textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {formatInt(p.spiritCount)}
                </span>
                <span style={{ textAlign: 'right', color: colors.textTertiary, fontSize: 11, whiteSpace: 'nowrap' }}>
                  {p.firstPeriod && p.lastPeriod
                    ? `${p.firstPeriod.slice(5)}→${p.lastPeriod.slice(5)}`
                    : '—'}
                </span>
              </>
            ) : (
              <>
                <span style={{ textAlign: 'right', color: colors.textSecondary }}>{p.spiritCount}</span>
                <span
                  style={{
                    textAlign: 'right',
                    color: colors.text,
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {formatInt(p.totalScore)}
                </span>
                <span style={{ textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {formatInt(p.topScore)}
                </span>
                <span style={{ textAlign: 'right', color: colors.textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {t('game_rank_trend_rank_n', { n: p.bestRank })}
                </span>
              </>
            ))}
          {isCompact &&
            (() => {
              const metric = compactMetric(p);
              return (
                <span
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: 0,
                  }}
                >
                  <span
                    style={{
                      color: colors.text,
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {metric.value}
                  </span>
                  <span style={{ fontSize: 10, color: colors.textTertiary, whiteSpace: 'nowrap' }}>
                    {metric.label}
                  </span>
                  {career && (
                    <span style={{ fontSize: 10, color: colors.textTertiary, whiteSpace: 'nowrap' }}>
                      {t('game_rank_col_periods')} {p.periods ?? 0}
                    </span>
                  )}
                </span>
              );
            })()}
          </div>
          {/* 第二行：上榜精灵小头像条（上限 10 + 「+N」；+N 直达玩家详情页） */}
          {showSpirits && p.spiritFamilies && p.spiritFamilies.length > 0 && (
            <div
              data-testid="game_rank_player_spirits"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                paddingTop: 6,
                // 缩进对齐「玩家」列起点 = 名次列宽 + 列间距
                paddingLeft: isCompact ? 42 : career ? 56 : 60,
              }}
            >
              {p.spiritFamilies.slice(0, SPIRITS_DISPLAY_CAP).map((f) => (
                <span key={f.familyId} title={f.familyName} style={{ lineHeight: 0 }}>
                  <PetAvatar src={avatarOf(f.familyId) ?? undefined} name={f.familyName} size={24} />
                </span>
              ))}
              {(p.spiritFamilyCount ?? 0) > SPIRITS_DISPLAY_CAP && p.infoId && (
                <button
                  type="button"
                  data-testid="game_rank_player_spirits_more"
                  title={t('game_rank_spirits_more_label', {
                    name: p.name ?? p.infoId,
                    n: (p.spiritFamilyCount ?? 0) - SPIRITS_DISPLAY_CAP,
                  })}
                  aria-label={t('game_rank_spirits_more_label', {
                    name: p.name ?? p.infoId,
                    n: (p.spiritFamilyCount ?? 0) - SPIRITS_DISPLAY_CAP,
                  })}
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate(`/game-rank/player/${p.infoId}`);
                  }}
                  style={{
                    minWidth: 26,
                    height: 24,
                    padding: '0 6px',
                    borderRadius: 999,
                    border: `1px dashed ${colors.borderStrong}`,
                    background: 'transparent',
                    color: colors.textSecondary,
                    fontSize: 11,
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                    cursor: 'pointer',
                  }}
                >
                  +{(p.spiritFamilyCount ?? 0) - SPIRITS_DISPLAY_CAP}
                </button>
              )}
            </div>
          )}
        </div>
      ))}
        </div>
      </div>
    </HarmonyCard>
  );
}
