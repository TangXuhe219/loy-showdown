/**
 * 羁绊排行·飙升榜 / 反向飙升（ADR-395 D4）。
 *
 * 排序口径 = **综合分变化**（不是名次提升）：名次提升会把「刚上榜的冷门家族」全部顶到前面，
 * 压过真正快速爬升的家族。纳入门槛 `|Δheat| ≥ 0.5` 或 `|Δmove| ≥ 5`（纯逻辑在 data/gameRankDelta）。
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, ranking, PetAvatar } from '@loyshowdown/shared-ui';
import { ChevronRight } from 'lucide-react';
import {
  countHeatAtLeast,
  countHeatAtMost,
  formatRankMove,
  formatSigned,
  sparkSlice,
  type MomentumDir,
  type MomentumEntry,
} from '../../data/gameRankDelta';
import { formatHeat, formatMemberCount, shortPeriod, type RankSortDir } from '../../data/gameRankView';
import { FAMILY_GRID_COMPACT, FAMILY_GRID_WIDE } from './GameRankFamilyRow';
import { TrendSparkline } from './TrendSparkline';
import { SortHeader, SortSelect, type SortOption } from './GameRankSortHeader';
import { deltaColor, deltaTextColor, useDeltaColors } from '../../hooks/useDeltaColors';

/** 飙升榜可排序键（走势/家族不参与）。 */
type MomentumSortKey =
  | 'rank'
  | 'move'
  | 'heatDelta'
  | 'top1Delta'
  | 'vcDelta'
  | 'viewCount';

/** 默认方向：名次升序；当前人数降序；变化类跟随榜单方向（正向降序 / 反向升序）。 */
function defaultDir(key: MomentumSortKey, down: boolean): RankSortDir {
  if (key === 'rank') return 'asc';
  if (key === 'viewCount') return 'desc';
  return down ? 'asc' : 'desc';
}

export interface GameRankMomentumTableProps {
  entries: MomentumEntry[];
  dir: MomentumDir;
  onDirChange: (dir: MomentumDir) => void;
  baselineLabel: string;
  periods: readonly string[];
  fromIdx: number;
  toIdx: number;
  isCompact: boolean;
  familyCount: number;
  avatarOf: (familyId: number) => string | null;
  onOpen: (familyId: number) => void;
}

function rankMedal(rank: number): string | null {
  if (rank === 1) return ranking.medalGold;
  if (rank === 2) return ranking.medalSilver;
  if (rank === 3) return ranking.medalBronze;
  return null;
}

export function GameRankMomentumTable({
  entries,
  dir,
  onDirChange,
  baselineLabel,
  periods,
  fromIdx,
  toIdx,
  isCompact,
  familyCount,
  avatarOf,
  onOpen,
}: GameRankMomentumTableProps) {
  const { t } = useTranslation();
  const palette = useDeltaColors();
  const down = dir === 'down';
  /** 本榜排序：默认综合热度变化（正向降序 / 反向升序），表头可切指标与升降序。 */
  const [sortKey, setSortKey] = useState<MomentumSortKey>('heatDelta');
  const [sortDir, setSortDir] = useState<RankSortDir>(defaultDir('heatDelta', down));
  useEffect(() => {
    // 切换「飙升/反向飙升」时回到本榜默认口径，避免把升序意图带到反向榜
    setSortKey('heatDelta');
    setSortDir(defaultDir('heatDelta', down));
  }, [down]);

  const handleSort = (key: MomentumSortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
      return;
    }
    setSortKey(key);
    setSortDir(defaultDir(key, down));
  };

  const sortedEntries = useMemo(() => {
    const valueOf = (e: MomentumEntry) => {
      const point = e.family.points[toIdx];
      switch (sortKey) {
        case 'rank':
          return point && point.viewCount > 0 ? point.rank : familyCount + 1;
        case 'move':
          return e.delta.move;
        case 'top1Delta':
          return e.delta.top1Delta;
        case 'vcDelta':
          return e.delta.viewCountDelta;
        case 'viewCount':
          return point?.viewCount ?? 0;
        default:
          return e.delta.heatDelta;
      }
    };
    const out = [...entries];
    out.sort((a, b) => {
      const diff = sortDir === 'asc' ? valueOf(a) - valueOf(b) : valueOf(b) - valueOf(a);
      if (diff !== 0) return diff;
      const byHeat = down ? a.delta.heatDelta - b.delta.heatDelta : b.delta.heatDelta - a.delta.heatDelta;
      if (byHeat !== 0) return byHeat;
      return (b.family.points[toIdx]?.heat ?? 0) - (a.family.points[toIdx]?.heat ?? 0);
    });
    return out;
  }, [entries, sortKey, sortDir, toIdx, down, familyCount]);

  const sortOptions: SortOption[] = [
    { key: 'rank', label: t('game_rank_col_rank') },
    { key: 'move', label: t('game_rank_col_rank_change') },
    { key: 'heatDelta', label: t('game_rank_col_heat') },
    { key: 'top1Delta', label: t('game_rank_momentum_col_top1') },
    { key: 'vcDelta', label: t('game_rank_momentum_col_members') },
    { key: 'viewCount', label: t('game_rank_col_members') },
  ];
  const news = entries.filter((e) => e.delta.kind === 'new').length;
  const drops = entries.filter((e) => e.delta.kind === 'out').length;
  const hot5 = countHeatAtLeast(entries, 5);
  const cold5 = countHeatAtMost(entries, -5);
  const first = entries[0];
  const maxHeat = entries.reduce((m, e) => Math.max(m, Math.abs(e.delta.heatDelta)), 1);
  const slice = sparkSlice(fromIdx, toIdx);
  const outOfBoard = familyCount + 1;

  const summary = (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '6px 14px', fontSize: 12, color: colors.textSecondary }}>
      <span style={{ color: colors.text, fontWeight: 700 }}>{baselineLabel}</span>
      <span>
        {down
          ? t('game_rank_momentum_down_n', { n: entries.length })
          : t('game_rank_momentum_up_n', { n: entries.length })}
        {down
          ? cold5 > 0 && ` ${t('game_rank_momentum_below_5', { n: cold5 })}`
          : hot5 > 0 && ` ${t('game_rank_momentum_above_5', { n: hot5 })}`}
      </span>
      {first && (
        <span>
          {t(down ? 'game_rank_momentum_max_down' : 'game_rank_momentum_max_up', {
            v: formatSigned(first.delta.heatDelta, 1),
            name: first.family.familyName,
          })}
        </span>
      )}
      <span>
        {down
          ? t('game_rank_momentum_out_n', { n: drops })
          : t('game_rank_momentum_new_n', { n: news })}
      </span>
    </div>
  );

  const head = isCompact ? null : (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: FAMILY_GRID_WIDE,
        alignItems: 'center',
        gap: spacing.md,
        padding: '9px 14px',
        fontSize: 11,
        color: colors.textTertiary,
      }}
    >
      <SortHeader
        label={t('game_rank_col_rank')}
        active={sortKey === 'rank'}
        dir={sortDir}
        onClick={() => handleSort('rank')}
        align="left"
        testId="game_rank_momentum_sort_rank"
      />
      <span>{t('game_rank_col_family')}</span>
      <SortHeader
        label={t('game_rank_col_rank_change')}
        active={sortKey === 'move'}
        dir={sortDir}
        onClick={() => handleSort('move')}
        align="left"
        testId="game_rank_momentum_sort_move"
      />
      <SortHeader
        label={t('game_rank_col_heat')}
        active={sortKey === 'heatDelta'}
        dir={sortDir}
        onClick={() => handleSort('heatDelta')}
        testId="game_rank_momentum_sort_heatDelta"
        tooltip={t('game_rank_momentum_heat_sort_hint')}
      />
      <span style={{ textAlign: 'right' }}>{t('game_rank_col_trend')}</span>
      <SortHeader
        label={t('game_rank_momentum_col_top1')}
        active={sortKey === 'top1Delta'}
        dir={sortDir}
        onClick={() => handleSort('top1Delta')}
        testId="game_rank_momentum_sort_top1Delta"
      />
      <SortHeader
        label={t('game_rank_momentum_col_members')}
        active={sortKey === 'vcDelta'}
        dir={sortDir}
        onClick={() => handleSort('vcDelta')}
        testId="game_rank_momentum_sort_vcDelta"
      />
      <SortHeader
        label={t('game_rank_col_members')}
        active={sortKey === 'viewCount'}
        dir={sortDir}
        onClick={() => handleSort('viewCount')}
        testId="game_rank_momentum_sort_viewCount"
      />
    </div>
  );

  return (
    <div
      style={{
        background: colors.surface,
        borderRadius: 14,
        border: `1px solid ${colors.border}`,
        overflow: 'hidden',
      }}
    >
      <div style={{ padding: '10px 14px', borderBottom: `1px solid ${colors.border}` }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: 3,
            borderRadius: 10,
            background: colors.surfaceSecondary,
            border: `1px solid ${colors.border}`,
            marginBottom: 8,
          }}
          role="group"
          aria-label={t('game_rank_dir')}
        >
          <span style={{ fontSize: 11, color: colors.textTertiary, padding: '0 4px 0 6px' }}>
            {t('game_rank_dir')}
          </span>
          {(['up', 'down'] as const).map((key) => (
            <button
              key={key}
              type="button"
              data-testid={`game_rank_dir_${key}`}
              aria-pressed={dir === key}
              onClick={() => onDirChange(key)}
              style={{
                font: 'inherit',
                fontSize: 11,
                fontWeight: 600,
                padding: '4px 9px',
                borderRadius: 8,
                border: 0,
                cursor: 'pointer',
                background: dir === key ? colors.surface : 'transparent',
                color: dir === key ? colors.text : colors.textSecondary,
                boxShadow: dir === key ? '0 1px 2px rgba(0,0,0,0.12)' : undefined,
              }}
            >
              {t(key === 'up' ? 'game_rank_dir_up' : 'game_rank_dir_down')}
            </button>
          ))}
        </div>
        {summary}
        {isCompact && (
          <SortSelect
            testId="game_rank_momentum_sort"
            options={sortOptions}
            value={sortKey}
            dir={sortDir}
            onSelect={(k) => handleSort(k as MomentumSortKey)}
            onToggleDir={() => handleSort(sortKey)}
          />
        )}
      </div>
      {head}
      {entries.length === 0 ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', fontSize: 12, color: colors.textTertiary }}>
          {t(down ? 'game_rank_momentum_empty_down' : 'game_rank_momentum_empty_up')}
        </div>
      ) : (
        // 登录态默认展开全部达标族系（本身就是榜，高高低低都该在；不再截前 24）
        sortedEntries.map((entry) => {
          const { family, delta } = entry;
          const point = family.points[toIdx];
          const heat = point?.heat ?? 0;
          const rank = point && point.viewCount > 0 ? point.rank : outOfBoard;
          const medal = rankMedal(rank);
          const moveText = formatRankMove(delta);
          const moveColor = delta.kind === 'new'
            ? colors.warning
            : delta.kind === 'out'
              ? palette.down
              : deltaColor(palette, delta.move);
          const strong = Math.abs(delta.move) >= 10 || delta.kind === 'new' || delta.kind === 'out';
          const top1Text = formatSigned(delta.top1Delta, 0);
          const vcText = formatSigned(delta.viewCountDelta, 0);
          const values = family.points
            .slice(slice.start, slice.end + 1)
            .map((p) => (p.viewCount > 0 ? p.rank : outOfBoard));
          const labels = periods
            .slice(slice.start, slice.end + 1)
            .map((period, i) => {
              const p = family.points[slice.start + i];
              return `${shortPeriod(period)} #${p && p.viewCount > 0 ? p.rank : '榜外'}`;
            });
          const sparkColor = deltaColor(palette, delta.heatDelta);
          const pct = Math.max(4, Math.round((Math.abs(delta.heatDelta) / maxHeat) * 100));
          const member = point
            ? {
                viewCount: point.viewCount,
                viewCountCapped: point.viewCountCapped,
              }
            : { viewCount: 0, viewCountCapped: false };
          const badge = (
            <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
              <span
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
                {point && point.viewCount > 0 ? rank : '—'}
              </span>
              <span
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
            </span>
          );
          const nameCell = (
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <PetAvatar src={avatarOf(family.familyId) ?? undefined} name={family.familyName} size={30} />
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
                  {family.familyName}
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
                  <span>#{family.familyId}</span>
                  {isCompact && (
                    <span style={{ marginLeft: 'auto', display: 'block', width: 40 }} data-tooltip={labels.join(' · ')}>
                      <TrendSparkline values={values} color={sparkColor} height={14} invert />
                    </span>
                  )}
                </span>
              </span>
            </span>
          );
          const scoreCell = (
            <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0 }}>
              <span
                style={{
                  fontSize: isCompact ? 16 : 17,
                  fontWeight: 700,
                  color: colors.primary,
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: 1.15,
                }}
              >
                {formatHeat(heat)}
              </span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                  color: deltaColor(palette, delta.heatDelta),
                }}
              >
                {formatSigned(delta.heatDelta, 1)}
              </span>
              {!isCompact && (
                <span
                  style={{
                    display: 'block',
                    width: '100%',
                    height: 3,
                    borderRadius: 2,
                    background: colors.surfaceSecondaryStrong,
                    overflow: 'hidden',
                    marginTop: 2,
                  }}
                  aria-hidden="true"
                >
                  <span
                    style={{
                      display: 'block',
                      height: '100%',
                      width: `${pct}%`,
                      borderRadius: 2,
                      background: sparkColor,
                    }}
                  />
                </span>
              )}
            </span>
          );
          if (isCompact) {
            return (
              <div
                key={family.familyId}
                data-testid="game_rank_momentum_row"
                role="button"
                tabIndex={0}
                onClick={() => onOpen(family.familyId)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') onOpen(family.familyId);
                }}
                style={{
                  display: 'grid',
                  gridTemplateColumns: FAMILY_GRID_COMPACT,
                  alignItems: 'center',
                  gap: 8,
                  padding: '9px 10px',
                  borderTop: `1px solid ${colors.border}`,
                  cursor: 'pointer',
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
              key={family.familyId}
              data-testid="game_rank_momentum_row"
              role="button"
              tabIndex={0}
              onClick={() => onOpen(family.familyId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onOpen(family.familyId);
              }}
              style={{
                display: 'grid',
                gridTemplateColumns: FAMILY_GRID_WIDE,
                alignItems: 'center',
                gap: spacing.md,
                padding: '10px 14px',
                borderTop: `1px solid ${colors.border}`,
                cursor: 'pointer',
              }}
            >
              {badge}
              {nameCell}
              <span style={{ fontSize: 11, fontWeight: 700, color: moveColor }}>{moveText}</span>
              {scoreCell}
              <span
                style={{ display: 'flex', justifyContent: 'flex-end', width: 62 }}
                data-tooltip={labels.join(' · ')}
                aria-hidden="true"
              >
                <TrendSparkline values={values} color={sparkColor} height={24} invert />
              </span>
              <span
                style={{
                  fontSize: 12,
                  textAlign: 'right',
                  fontVariantNumeric: 'tabular-nums',
                  color: deltaTextColor(palette, delta.top1Delta, top1Text),
                }}
              >
                {top1Text}
              </span>
              <span
                style={{
                  fontSize: 12,
                  textAlign: 'right',
                  fontVariantNumeric: 'tabular-nums',
                  color: deltaTextColor(palette, delta.viewCountDelta, vcText),
                }}
              >
                {vcText}
              </span>
              <span style={{ fontSize: 12, color: colors.textSecondary, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {formatMemberCount(member)}
              </span>
            </div>
          );
        })
      )}
      <div style={{ padding: '8px 14px', fontSize: 11, color: colors.textTertiary }}>
        {t('game_rank_momentum_note', { min: 0.5, rank: 5, total: familyCount })}
      </div>
    </div>
  );
}
