/**
 * 对局历史 · 战报卡（2026-10-19 按用户参考图重做；2026-11-06 ADR-293 统一视图 + 随机位角标）
 *
 * 本文件是**宽屏形态**（≥600px）：一张横向战报 —— 左我方 / 中胜负徽章 / 右敌方 / 最右结束时间与日期。
 * - 双方各展示队名（或玩家名）、训练家首字徽章、6 只精灵小头像；
 * - **随机位**（ADR-293）：头像用**抽到的真实形态**（f12 confId 解析出的名字/形态），
 *   左上角叠「?」角标；形态未解析时只显示「?」占位（不伪造名字，L1-019）；
 * - 胜方在队名旁带皇冠；我方半区按本局结果着色（胜=success / 负=error / 未判定=中性）；
 * - 本机记录（云端未覆盖的模式）在队名旁标「本机」；模式标签常显（筛选闭环）。
 *
 * 窄屏（<600px）切换为 [`BattleHistoryCardCompact`]（双栏紧凑，2026-11-22 用户拍板）；
 * 两形态共用 `battleCardShared` 的数据口径，禁止各写一份。
 *
 * 数据来自统一视图 [`BattleHistoryItem`]（云端 PVP 跨端 + 本机记录，见 core/battleHistory）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/L2-018（令牌化）、L1-019（缺数据不造）
 */
import { useTranslation } from 'react-i18next';
import {
  colors,
  spacing,
  typography,
  tint,
  HarmonyCard,
  useResponsive,
} from '@loyshowdown/shared-ui';
import type { BattleHistoryItem, BattleSlot } from '../../core/battleHistory';
import type { CloudBattleRankSide } from '../../api/pvpHistory';
import BattleHistoryCardCompact from './BattleHistoryCardCompact';
import {
  MiniTag,
  PetSlotRow,
  TrainerBadge,
  rankText,
  useBattleCardModel,
} from './battleCardShared';

interface TeamSideProps {
  name: string;
  slots: Array<BattleSlot | null>;
  side: 'my' | 'opp';
  winner: boolean;
  /** 我方半区按结果着色；敌方半区保持中性底。 */
  background: string;
  modeLabel: string;
  sourceLabel: string | null;
  /** ADR-343：该侧段位（`null`/缺省 = 本局无段位数据 ⇒ 不渲染段位行）。 */
  rank?: CloudBattleRankSide | null;
}

/** ADR-343：单侧段位行（大师 = 名 · 胜点 · 名次；低段 = 名 · x/y 星）。
 *
 * 纪律：
 * - `rankName === null`（star=0/配置外）⇒ 显示「未采集」，不伪造段位名；
 * - `masterScore/rankOrder === null`（服务端把 0 归一成 null）⇒ 该项显示「未采集」，**不显示 0**；
 * - 展示口径 = **开局前**（2026-11-14 裁定）；行尾「赛前」小字已按 2026-11-22 用户口径撤掉（CORR-UI-035，
 *   列表内恒定语义 = 噪音；详情页仍标）。
 */
function RankLine({
  rank,
  alignRight,
}: {
  rank: CloudBattleRankSide;
  alignRight: boolean;
}): React.ReactElement {
  const { t } = useTranslation();
  const text = rankText(rank, t('battle_rank_missing'));
  // 2026-11-22 用户口径（CORR-UI-035）：「赛前」小字从列表撤掉——本列表全部为开局前快照，
  // 恒定出现的标注是噪音。详情页仍保留 赛前/赛后 溯源标（那里两者都会出现，有区分意义）。
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.xs,
        flexDirection: alignRight ? 'row-reverse' : 'row',
        minWidth: 0,
      }}
    >
      <span
        style={{
          ...typography.caption,
          color: colors.textSecondary,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
        title={text}
      >
        {text}
      </span>
    </div>
  );
}

function TeamSide({
  name,
  slots,
  side,
  winner,
  background,
  modeLabel,
  sourceLabel,
  rank,
}: TeamSideProps): React.ReactElement {
  const alignRight = side === 'opp';
  return (
    <div
      style={{
        flex: '1 1 0%',
        padding: `${spacing.md}px ${spacing.lg}px`,
        background,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: spacing.sm,
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.sm,
          flexDirection: alignRight ? 'row-reverse' : 'row',
          minWidth: 0,
        }}
      >
        <TrainerBadge name={name} winner={winner} />
        <span
          style={{
            ...typography.body,
            fontWeight: 700,
            color: colors.text,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={name}
        >
          {name}
        </span>
        {/* 模式 / 来源标签挂在**我方**一侧（敌方半区只放人与精灵，避免视觉噪音） */}
        {side === 'my' && <MiniTag label={modeLabel} tone="neutral" />}
        {side === 'my' && sourceLabel && <MiniTag label={sourceLabel} tone="primary" />}
      </div>
      {/* ADR-343：段位行（无段位数据 ⇒ 整行不渲染，不留空位） */}
      {rank && <RankLine rank={rank} alignRight={alignRight} />}
      <PetSlotRow slots={slots} />
    </div>
  );
}

/** 中央胜负徽章（缎带形 + 结果字）。单字（胜/负）用大字号，三字（未判定）按宽度收字号——ADR-252。 */
function ResultEmblem({
  result,
  label,
}: {
  result: BattleHistoryItem['result'];
  label: string;
}): React.ReactElement {
  const color = result === 'win' ? colors.success : result === 'loss' ? colors.error : colors.textTertiary;
  const fontSize = label.length >= 3 ? 17 : 30;
  return (
    <div
      style={{
        width: 96,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: `${spacing.sm}px 0`,
      }}
    >
      <div style={{ position: 'relative', width: 66, height: 74, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            background: color,
            clipPath: 'polygon(10% 0, 90% 0, 78% 50%, 90% 100%, 10% 100%, 22% 50%)',
          }}
        />
        <span style={{ position: 'relative', fontSize, fontWeight: 900, color: colors.surface, lineHeight: 1 }}>
          {label}
        </span>
      </div>
    </div>
  );
}

export interface BattleHistoryCardProps {
  item: BattleHistoryItem;
  onOpen: (item: BattleHistoryItem) => void;
  /** 旧记录无阵容快照时的回放帧名字兜底（无形态名 → 主形态头像）。 */
  myPetsFallback?: string[];
  opponentPetsFallback?: string[];
}

/** 宽屏单条战报卡（横排四段）。 */
function BattleHistoryCardWide({
  item,
  onOpen,
  myPetsFallback,
  opponentPetsFallback,
}: BattleHistoryCardProps): React.ReactElement {
  const { t } = useTranslation();
  const model = useBattleCardModel(item, myPetsFallback, opponentPetsFallback);
  const isWin = item.result === 'win';
  const myBackground =
    item.result === 'win'
      ? tint(colors.success, 12)
      : item.result === 'loss'
        ? tint(colors.error, 10)
        : tint(colors.textTertiary, 6);

  return (
    <div style={{ overflowX: 'auto' }}>
      <HarmonyCard
        padding={0}
        onClick={() => onOpen(item)}
        style={{ overflow: 'hidden', minWidth: 560 }}
      >
        <div
          role="presentation"
          data-testid="battle_list_item"
          data-layout="wide"
          data-battle-id={item.battleId ?? item.localId ?? item.key}
          data-source={item.source}
          style={{ display: 'flex', alignItems: 'stretch', minHeight: 112 }}
        >
          <TeamSide
            name={model.myName}
            slots={model.mySlots}
            side="my"
            winner={isWin}
            background={myBackground}
            modeLabel={model.modeLabel}
            sourceLabel={model.sourceLabel}
            rank={item.ranks?.my ?? null}
          />
          <ResultEmblem result={item.result} label={model.resultLabel} />
          <TeamSide
            name={model.oppName}
            slots={model.oppSlots}
            side="opp"
            winner={!isWin && item.result === 'loss'}
            background={colors.backgroundSecondary}
            modeLabel={model.modeLabel}
            sourceLabel={null}
            rank={item.ranks?.opponent ?? null}
          />
          <div
            style={{
              width: 92,
              flexShrink: 0,
              borderLeft: `1px solid ${colors.border}`,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 2,
              background: colors.surface,
            }}
          >
            <span style={{ fontSize: 20, fontWeight: 800, color: colors.text, fontVariantNumeric: 'tabular-nums' }}>
              {model.clock}
            </span>
            <span style={{ ...typography.caption, color: colors.textTertiary }}>{model.date}</span>
            <span style={{ ...typography.caption, color: colors.textTertiary }}>
              {t('battle_list_rounds_short', { n: item.totalTurns ?? 0 })}
            </span>
          </div>
        </div>
      </HarmonyCard>
    </div>
  );
}

/**
 * 单条战报卡：窄屏（<600px）走双栏紧凑形态，其余走横排形态。
 *
 * 断点单一真相源 = shared-ui `useResponsive().isCompact`（tokens.breakpoints.tablet - 1）；
 * 600px 恰好等于横排卡 `minWidth: 560` + 页面左右内距 20×2，再窄就必须换形态。
 */
/**
 * 2026-11-24（用户口径：Windows 和 web 统一成现在窄屏的这种样式）：
 * 宽屏四段横排（我方 | 徽章 | 敌方 | 时间）在桌面/网页上被拉成整屏宽，留白巨大、
 * 视觉与手机端分叉。改为**统一使用窄屏双栏紧凑卡**（列表容器限宽见 BattleListPage）。
 * 宽屏形态保留代码（`USE_WIDE_LAYOUT` 置 true 可回退），不再参与默认渲染。
 */
const USE_WIDE_LAYOUT = false;

export default function BattleHistoryCard(props: BattleHistoryCardProps): React.ReactElement {
  const { isCompact } = useResponsive();
  return isCompact || !USE_WIDE_LAYOUT ? <BattleHistoryCardCompact {...props} /> : <BattleHistoryCardWide {...props} />;
}
