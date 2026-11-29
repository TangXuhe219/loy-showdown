/**
 * 对局历史 · 战报卡（窄屏 <600px · 双栏紧凑形态，2026-11-22 用户拍板）
 *
 * 为什么有第二形态：宽卡是「我方 | 胜负徽章 | 敌方 | 时间」四段横排，`minWidth: 560`
 * 在手机上恒定超出内容宽（390px 屏只可用 350px）⇒ 必须左右滑动才能看全另一边。
 * 窄屏改为「顶部信息栏 + 两列三行」：
 *
 * ```
 * [负] PVP 实战 云端 .................. 19:46  2026年11月22日
 *  [徽] 我方名        │  [徽] 敌方名
 *  段位 · 胜点 · 名次  │  段位 · x/y 星   ← 换行显示，不省略（用户口径）
 *  ⬤⬤⬤⬤⬤⬤          │  ⬤⬤⬤⬤⬤⬤
 * ```
 *
 * 三条纪律：
 * - **同一局口径与宽卡同源**（`useBattleCardModel` / `rankText` / `MiniTag`），禁止各写一份；
 * - **零横向滚动**：头像行按容器宽等比收缩（`PetSlotRow fluid`），320px 屏也不溢出；
 * - **段位不省略**：换行显示；只有超长队伍名用省略号（点击进详情看全名）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/L2-018（令牌化）、L1-016（宽窄共用模型）、
 *     L1-019（缺段位不造假，整格留空）
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, borderRadius, HarmonyCard } from '@loyshowdown/shared-ui';
import type { BattleHistoryItem } from '../../core/battleHistory';
import type { CloudBattleRankSide } from '../../api/pvpHistory';
import { MiniTag, PetSlotRow, TrainerBadge, rankText, useBattleCardModel } from './battleCardShared';

/** 训练家徽章直径（窄屏收一档：28 → 24，两列才放得下名字 + 段位）。 */
const COMPACT_BADGE_SIZE = 24;
/** 结果徽章高度（与信息栏同高）。 */
const COMPACT_CHIP_HEIGHT = 20;
/** 两列内容左右内距（tokens.spacing.s10）。 */
const COMPACT_COLUMN_PADDING = spacing.s10;

/** 结果徽章底色（与宽卡 `ResultEmblem` 同色语义：胜=success / 负=error / 未判定=中性）。 */
function resultColor(result: BattleHistoryItem['result']): string {
  return result === 'win' ? colors.success : result === 'loss' ? colors.error : colors.textTertiary;
}

/** 顶部信息栏 · 结果徽章（单字 12px；「未判定」三字收字号，与宽卡缎带同口径）。 */
function ResultChip({
  result,
  label,
}: {
  result: BattleHistoryItem['result'];
  label: string;
}): React.ReactElement {
  return (
    <span
      style={{
        flexShrink: 0,
        height: COMPACT_CHIP_HEIGHT,
        minWidth: COMPACT_CHIP_HEIGHT,
        padding: `0 ${spacing.xs}px`,
        borderRadius: borderRadius.r6,
        background: resultColor(result),
        color: colors.surface,
        fontSize: label.length >= 3 ? 9 : 12,
        fontWeight: 800,
        lineHeight: 1,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxSizing: 'border-box',
      }}
    >
      {label}
    </span>
  );
}

/** 单列 · 名字格（超长队名省略号；完整名字在 title，详情页可看全）。 */
function NameCell({
  name,
  winner,
}: {
  name: string;
  winner: boolean;
}): React.ReactElement {
  return (
    <div
      style={{
        padding: `0 ${COMPACT_COLUMN_PADDING}px`,
        paddingBottom: spacing.xs,
        minWidth: 0,
        display: 'flex',
        alignItems: 'center',
        gap: spacing.xs,
      }}
    >
      <TrainerBadge name={name} winner={winner} size={COMPACT_BADGE_SIZE} />
      <span
        style={{
          ...typography.bodySecondary,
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
    </div>
  );
}

/**
 * 单列 · 段位格（ADR-343 口径）。
 *
 * - 换行显示，**不省略**（用户 2026-11-22 口径：段位信息可以换行）；
 * - `rank === null` ⇒ 整格留空（不渲染段位行，也不写「未采集」占位——与宽卡一致）；
 * - 「赛前」小字已撤（2026-11-22 用户口径 CORR-UI-035：列表里全是赛前快照，恒定标注是噪音）。
 */
function RankCell({ rank }: { rank: CloudBattleRankSide | null }): React.ReactElement {
  const { t } = useTranslation();
  const text = rank ? rankText(rank, t('battle_rank_missing')) : '';
  return (
    <div
      style={{
        padding: `0 ${COMPACT_COLUMN_PADDING}px`,
        paddingBottom: spacing.xs,
        ...typography.captionSecondary,
        color: colors.textSecondary,
        minWidth: 0,
        overflowWrap: 'anywhere',
      }}
    >
      {rank && <span title={text}>{text}</span>}
    </div>
  );
}

export interface BattleHistoryCardCompactProps {
  item: BattleHistoryItem;
  onOpen: (item: BattleHistoryItem) => void;
  myPetsFallback?: string[];
  opponentPetsFallback?: string[];
}

/** 窄屏单条战报（双栏紧凑；两列三行网格，同行等高，头像行天然齐平）。 */
export default function BattleHistoryCardCompact({
  item,
  onOpen,
  myPetsFallback,
  opponentPetsFallback,
}: BattleHistoryCardCompactProps): React.ReactElement {
  const model = useBattleCardModel(item, myPetsFallback, opponentPetsFallback);
  const isWin = item.result === 'win';
  const isLoss = item.result === 'loss';

  return (
    <HarmonyCard padding={0} onClick={() => onOpen(item)} style={{ overflow: 'hidden' }}>
      <div
        role="presentation"
        data-testid="battle_list_item"
        data-layout="compact"
        data-battle-id={item.battleId ?? item.localId ?? item.key}
        data-source={item.source}
      >
        {/* 顶部信息栏：结果 + 模式/来源 + 结束时刻 + 日期（320px 时日期自动换行到第二行） */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            columnGap: spacing.s6,
            rowGap: spacing.chip,
            padding: `${spacing.s6}px ${COMPACT_COLUMN_PADDING}px`,
            background: colors.backgroundSecondary,
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <ResultChip result={item.result} label={model.resultLabel} />
          <MiniTag label={model.modeLabel} tone="neutral" />
          {model.sourceLabel && <MiniTag label={model.sourceLabel} tone="primary" />}
          <span style={{ flex: '1 1 auto', minWidth: 0 }} />
          <span
            style={{
              ...typography.titleSmall,
              fontWeight: 800,
              color: colors.text,
              fontVariantNumeric: 'tabular-nums',
              letterSpacing: -0.2,
            }}
          >
            {model.clock}
          </span>
          <span
            style={{
              ...typography.caption,
              color: colors.textTertiary,
              whiteSpace: 'nowrap',
              marginLeft: 'auto',
            }}
          >
            {model.date}
          </span>
        </div>

        {/* 两列三行：名字 / 段位（可换行） / 6 槽头像；中缝用绝对定位细线，避免行间断线 */}
        <div style={{ position: 'relative', display: 'grid', gridTemplateColumns: '1fr 1fr', paddingTop: spacing.sm }}>
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '50%',
              top: spacing.sm,
              bottom: 0,
              width: 1,
              background: colors.border,
            }}
          />
          <NameCell name={model.myName} winner={isWin} />
          <NameCell name={model.oppName} winner={isLoss} />
          <RankCell rank={item.ranks?.my ?? null} />
          <RankCell rank={item.ranks?.opponent ?? null} />
          <div style={{ padding: `0 ${COMPACT_COLUMN_PADDING}px` }}>
            <PetSlotRow slots={model.mySlots} fluid />
          </div>
          <div style={{ padding: `0 ${COMPACT_COLUMN_PADDING}px` }}>
            <PetSlotRow slots={model.oppSlots} fluid />
          </div>
        </div>
        <div style={{ height: spacing.s10 }} />
      </div>
    </HarmonyCard>
  );
}
