/**
 * 羁绊排行·家族行（ADR-395 D1/D3）。
 *
 * - 名次徽标 = **官方综合分名次**（不随排序变化），下方给名次变化；
 * - 综合分下方给分数变化（相对所选基准期）；
 * - 缩略折线 = 名次走势（反向轴，覆盖所选窗口）；
 * - 宽/窄两套布局，列宽常量与表头共用（L1-016）。
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, ranking, PetAvatar } from '@loyshowdown/shared-ui';
import { ChevronRight } from 'lucide-react';
import type { GameRankFamily } from '../../api/gameRank';
import { formatHeat, formatInt, formatMean, formatMemberCount, type RankSortKey } from '../../data/gameRankView';
import { formatRankMove, formatSigned, type FamilyDelta } from '../../data/gameRankDelta';
import { TrendSparkline } from './TrendSparkline';
import { deltaColor, deltaTextColor, useDeltaColors } from '../../hooks/useDeltaColors';

/** 列宽单源：表头与行共用，宽/窄各一套。 */
export const FAMILY_GRID_WIDE = '42px minmax(150px, 1fr) 92px 74px 76px 84px 78px 76px';
export const FAMILY_GRID_COMPACT = '38px minmax(96px, 1fr) 84px 14px';

export interface FamilySpark {
  /** 名次序列（榜外按 familyCount+1 计入，页面算好）。 */
  values: number[];
  /** 逐期文案（tooltip 用）。 */
  labels: string[];
}

export interface GameRankFamilyRowProps {
  row: GameRankFamily;
  avatarSrc: string | null;
  isCompact: boolean;
  /** 当前排序指标：窄屏只有一个大数字，必须跟着排序键走（ADR-384 补）。 */
  sortKey: RankSortKey;
  delta: FamilyDelta | null;
  spark: FamilySpark;
  onOpen: () => void;
}

function rankMedal(rank: number, unranked: boolean): string | null {
  if (unranked) return null;
  if (rank === 1) return ranking.medalGold;
  if (rank === 2) return ranking.medalSilver;
  if (rank === 3) return ranking.medalBronze;
  return null;
}

export function GameRankFamilyRow({
  row,
  avatarSrc,
  isCompact,
  sortKey,
  delta,
  spark,
  onOpen,
}: GameRankFamilyRowProps) {
  const { t } = useTranslation();
  const palette = useDeltaColors();
  const unranked = row.unranked;
  const medal = rankMedal(row.heatRank, unranked);
  const moveText = formatRankMove(delta);
  const moveColor = delta
    ? delta.kind === 'new'
      ? colors.warning
      : delta.kind === 'out'
        ? palette.down
        : deltaColor(palette, delta.move)
    : colors.textTertiary;
  const strong = !!delta && (Math.abs(delta.move) >= 10 || delta.kind === 'new' || delta.kind === 'out');
  const heatDelta = delta && delta.kind !== 'none' ? delta.heatDelta : null;
  const sparkColor = delta ? deltaColor(palette, delta.move) : palette.flat;
  const sparkEl = spark.values.length >= 2 ? (
    <span
      data-tooltip={spark.labels.join(' · ')}
      style={{ display: 'block', width: isCompact ? 40 : 62 }}
      aria-hidden="true"
    >
      <TrendSparkline values={spark.values} color={sparkColor} height={isCompact ? 14 : 24} invert />
    </span>
  ) : null;

  const badge = (
    <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
      <span
        data-testid="game_rank_rank_badge"
        style={{
          width: 28,
          height: 28,
          borderRadius: '50%',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 12,
          fontWeight: 700,
          color: medal ? '#FFFFFF' : colors.textSecondary,
          background: medal ?? colors.surfaceSecondaryStrong,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {unranked ? '—' : row.heatRank}
      </span>
      {moveText ? (
        <span
          data-testid="game_rank_move_badge"
          style={{
            fontSize: 11,
            fontWeight: 700,
            color: moveColor,
            fontVariantNumeric: 'tabular-nums',
            whiteSpace: 'nowrap',
            padding: strong ? '0 4px' : undefined,
            borderRadius: strong ? 5 : undefined,
            background: strong ? colors.surfaceSecondary : undefined,
            lineHeight: strong ? '14px' : undefined,
          }}
        >
          {moveText}
        </span>
      ) : null}
    </span>
  );

  const nameCell = (
    <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <PetAvatar src={avatarSrc ?? undefined} name={row.familyName} size={30} />
      <span style={{ minWidth: 0 }}>
        <span
          style={{
            display: 'block',
            fontSize: 13,
            fontWeight: 600,
            color: colors.text,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {row.familyName}
        </span>
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 10,
            color: colors.textTertiary,
            minWidth: 0,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
          }}
        >
          <span>#{row.familyId}</span>
          {unranked ? (
            <span data-testid="game_rank_unranked_chip" style={{ color: colors.textTertiary }}>
              {t('game_rank_unranked')}
            </span>
          ) : (
            isCompact && <span>{t('game_rank_members_short', { n: formatMemberCount(row) })}</span>
          )}
          {isCompact && sparkEl ? <span style={{ marginLeft: 'auto' }}>{sparkEl}</span> : null}
        </span>
      </span>
    </span>
  );

  /**
   * 窄屏大数字跟随排序键（宽屏仍是综合热度大字 + 四项原始值列）。
   * 各指标的差值走同源 `FamilyDelta`；名次列的大数字用官方名次（变化已在徽标下）。
   */
  const compactMetric = (() => {
    switch (sortKey) {
      case 'viewCount':
        return {
          value: formatMemberCount(row),
          delta: delta?.viewCountDelta ?? null,
          digits: 0 as const,
          label: t('game_rank_col_members'),
        };
      case 'top1':
        return {
          value: formatInt(row.top1),
          delta: delta?.top1Delta ?? null,
          digits: 0 as const,
          label: t('game_rank_col_top1'),
        };
      case 'meanScore':
        return {
          value: formatMean(row.meanScore),
          delta: delta?.meanDelta ?? null,
          digits: 1 as const,
          label: t('game_rank_col_mean'),
        };
      case 'minScore':
        return {
          value: formatInt(row.minScore),
          delta: delta?.minDelta ?? null,
          digits: 0 as const,
          label: t('game_rank_col_min'),
        };
      case 'rank':
        return {
          value: unranked ? '—' : `#${row.heatRank}`,
          delta: null,
          digits: 0 as const,
          label: t('game_rank_col_rank'),
        };
      default:
        return {
          value: unranked ? '0.0' : formatHeat(row.heat),
          delta: heatDelta,
          digits: 1 as const,
          label: t('game_rank_col_heat'),
        };
    }
  })();
  const metricDelta = isCompact ? compactMetric.delta : heatDelta;
  const metricDeltaText = metricDelta === null ? '' : formatSigned(metricDelta, isCompact ? compactMetric.digits : 1);
  const metricDeltaColor =
    metricDelta === null ? palette.flat : deltaTextColor(palette, metricDelta, metricDeltaText);

  const scoreCell = (
    <span
      data-tooltip={isCompact && sortKey !== 'heat' ? undefined : t('game_rank_col_heat_hint')}
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0 }}
    >
      <span
        data-testid="game_rank_metric_value"
        data-metric={isCompact ? sortKey : 'heat'}
        style={{
          fontSize: isCompact ? 16 : 17,
          fontWeight: 700,
          color: colors.primary,
          textAlign: 'right',
          fontVariantNumeric: 'tabular-nums',
          lineHeight: 1.15,
        }}
      >
        {isCompact ? compactMetric.value : unranked ? '0.0' : formatHeat(row.heat)}
      </span>
      {!unranked && metricDelta !== null ? (
        <span
          data-testid="game_rank_heat_delta"
          style={{
            fontSize: 11,
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
            color: metricDeltaColor,
          }}
        >
          {metricDeltaText}
        </span>
      ) : null}
      {isCompact ? (
        <span
          data-testid="game_rank_metric_label"
          style={{ fontSize: 10, color: colors.textTertiary, whiteSpace: 'nowrap' }}
        >
          {compactMetric.label}
        </span>
      ) : null}
    </span>
  );

  if (isCompact) {
    return (
      <div
        data-testid="game_rank_row"
        data-family-id={row.familyId}
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onOpen();
        }}
        style={{
          display: 'grid',
          gridTemplateColumns: FAMILY_GRID_COMPACT,
          alignItems: 'center',
          gap: 8,
          padding: '9px 10px',
          borderTop: `1px solid ${colors.border}`,
          cursor: 'pointer',
          opacity: unranked ? 0.62 : 1,
        }}
      >
        {badge}
        {nameCell}
        {scoreCell}
        <ChevronRight size={16} color={colors.textTertiary} />
      </div>
    );
  }

  return (
    <div
      data-testid="game_rank_row"
      data-family-id={row.familyId}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onOpen();
      }}
      style={{
        display: 'grid',
        gridTemplateColumns: FAMILY_GRID_WIDE,
        alignItems: 'center',
        gap: spacing.md,
        padding: '10px 14px',
        borderTop: `1px solid ${colors.border}`,
        cursor: 'pointer',
        opacity: unranked ? 0.62 : 1,
      }}
    >
      {badge}
      {nameCell}
      {scoreCell}
      <span style={{ display: 'flex', justifyContent: 'flex-end' }}>{sparkEl}</span>
      <span style={{ fontSize: 12, color: colors.textSecondary, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
        {formatMemberCount(row)}
      </span>
      <span style={{ fontSize: 12, color: colors.textSecondary, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
        {formatInt(row.top1)}
      </span>
      <span style={{ fontSize: 12, color: colors.textSecondary, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
        {formatMean(row.meanScore)}
      </span>
      <span style={{ fontSize: 12, color: colors.textSecondary, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
        {formatInt(row.minScore)}
      </span>
    </div>
  );
}
