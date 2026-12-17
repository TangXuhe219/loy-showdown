/**
 * 对局历史 · 单条行卡（ADR-496：列表与详情统一重做）
 *
 * 一局一行，列宽与页头/筛选工具条同容器同左边缘：
 * - 左：结果色块（胜/负/未判定）；
 * - 中：我方 / 敌方队名 + 段位（有数据才显示）+ 6 槽头像行；
 * - 右：模式标签、回合数/时间，悬停可点进详情。
 *
 * 数据口径全部来自 `battleCardShared`（useBattleCardModel / PetSlotRow / rankText），
 * 本文件只负责排布；窄屏用同一组件重排（不另写一套卡片）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/L2-018（令牌化）、L1-016（单形态收敛）、L1-019（缺数据不造）
 */
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import {
  colors,
  spacing,
  typography,
  borderRadius,
  shadows,
  useResponsive,
} from '@loyshowdown/shared-ui';
import type { BattleHistoryItem } from '../../core/battleHistory';
import type { CloudBattleRankSide } from '../../api/pvpHistory';
import { MiniTag, PetSlotRow, ResultChip, rankText, useBattleCardModel } from './battleCardShared';

export interface BattleHistoryCardProps {
  item: BattleHistoryItem;
  onOpen: (item: BattleHistoryItem) => void;
  /** 旧记录无阵容快照时的回放帧名字兜底（无形态名 → 主形态头像）。 */
  myPetsFallback?: string[];
  opponentPetsFallback?: string[];
}

function TeamBlock({
  name,
  slots,
  rank,
  compact,
  mySideLabel,
}: {
  name: string;
  slots: BattleHistoryItem['mySlots'];
  rank: CloudBattleRankSide | null | undefined;
  compact: boolean;
  mySideLabel?: string;
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div style={{ minWidth: 0, flex: '0 1 auto' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.s6,
          minWidth: 0,
        }}
      >
        <span
          style={{
            ...(compact ? typography.bodySecondary : typography.titleSmall),
            fontWeight: 700,
            color: colors.text,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={name}
        >
          {name}
        </span>
        {mySideLabel && (
          <span style={{ ...typography.caption, color: colors.textTertiary, flexShrink: 0 }}>
            {mySideLabel}
          </span>
        )}
      </div>
      {rank && (
        <div
          style={{
            ...typography.captionSecondary,
            color: colors.textSecondary,
            marginTop: 2,
            overflowWrap: 'anywhere',
            lineHeight: 1.4,
          }}
          title={rankText(rank, t('battle_rank_missing'))}
        >
          {rankText(rank, t('battle_rank_missing'))}
        </div>
      )}
      <div style={{ marginTop: spacing.s6 }}>
        <PetSlotRow slots={slots} size={compact ? 22 : 26} />
      </div>
    </div>
  );
}

/** 单条战报行卡（桌面单列宽行、窄屏双栏紧凑，共用同一数据口径）。 */
export default function BattleHistoryCard({
  item,
  onOpen,
  myPetsFallback,
  opponentPetsFallback,
}: BattleHistoryCardProps): React.ReactElement {
  const { t } = useTranslation();
  const { isCompact } = useResponsive();
  const model = useBattleCardModel(item, myPetsFallback, opponentPetsFallback);
  // ADR-293/296 来源标注：只显示「非默认来源」（云端同步 / 无法与云端合并的旧本机记录）；
  // 普通本机记录不再每张重复贴「本机」标签（2026-12-16 ADR-496）。
  const showSource =
    Boolean(model.sourceLabel) &&
    (item.source === 'client' ||
      (item.source === 'local' && item.mode === 'pvp_assistant' && !item.battleId));
  const rounds =
    typeof item.totalTurns === 'number' && item.totalTurns > 0
      ? t('battle_list_rounds_short', { n: item.totalTurns })
      : null;
  const whenText = [rounds, `${model.date} ${model.clock}`].filter(Boolean).join(' · ');

  return (
    <button
      type="button"
      data-testid="battle_list_item"
      data-layout={isCompact ? 'compact' : 'row'}
      data-battle-id={item.battleId ?? item.localId ?? item.key}
      data-source={item.source}
      onClick={() => onOpen(item)}
      style={{
        width: '100%',
        border: 'none',
        margin: 0,
        background: colors.surface,
        borderRadius: borderRadius.r18,
        boxShadow: shadows.card,
        padding: isCompact ? `${spacing.md}px ${spacing.s14}px` : `${spacing.s14}px ${spacing.s18}px`,
        display: 'grid',
        gridTemplateColumns: isCompact ? 'auto minmax(0, 1fr) auto' : 'auto minmax(0, 1fr) auto auto',
        gridTemplateAreas: isCompact ? '"res teams chev" ". meta meta"' : '"res teams meta chev"',
        alignItems: 'center',
        columnGap: isCompact ? spacing.s10 : spacing.lg,
        rowGap: isCompact ? spacing.sm : 0,
        textAlign: 'left',
        fontFamily: typography.fontFamily,
        color: colors.text,
        cursor: 'pointer',
        boxSizing: 'border-box',
      }}
    >
      <span style={{ gridArea: 'res', display: 'inline-flex' }}>
        <ResultChip result={item.result} label={model.resultLabel} />
      </span>

      <div
        style={{
          gridArea: 'teams',
          display: 'flex',
          alignItems: 'center',
          flexWrap: isCompact ? 'wrap' : 'nowrap',
          gap: isCompact ? spacing.sm : spacing.s18,
          minWidth: 0,
        }}
      >
        <TeamBlock
          name={model.myName}
          slots={model.mySlots}
          rank={item.ranks?.my ?? null}
          compact={isCompact}
          mySideLabel={isCompact ? undefined : t('battle_list_my_side')}
        />
        {!isCompact && (
          <span
            style={{
              ...typography.caption,
              fontWeight: 700,
              letterSpacing: '.6px',
              color: colors.textTertiary,
              flexShrink: 0,
            }}
          >
            VS
          </span>
        )}
        <TeamBlock
          name={model.oppName}
          slots={model.oppSlots}
          rank={item.ranks?.opponent ?? null}
          compact={isCompact}
        />
      </div>

      <div
        style={{
          gridArea: 'meta',
          display: 'flex',
          flexDirection: isCompact ? 'row' : 'column',
          alignItems: isCompact ? 'center' : 'flex-end',
          justifyContent: isCompact ? 'flex-start' : 'center',
          gap: isCompact ? spacing.sm : spacing.xs,
          flexWrap: 'wrap',
          minWidth: 0,
        }}
      >
        <MiniTag label={model.modeLabel} tone="neutral" />
        {showSource && model.sourceLabel && <MiniTag label={model.sourceLabel} tone="primary" />}
        <span
          style={{
            ...typography.caption,
            color: colors.textTertiary,
            whiteSpace: 'nowrap',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {whenText}
        </span>
      </div>

      <ChevronRight
        aria-hidden="true"
        size={18}
        style={{ gridArea: 'chev', color: colors.textTertiary, flexShrink: 0 }}
      />
    </button>
  );
}
