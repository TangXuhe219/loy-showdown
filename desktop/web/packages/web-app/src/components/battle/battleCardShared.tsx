/**
 * 对局历史战报卡 · 宽窄两形态共用部分（2026-11-22 窄屏批）
 *
 * 为什么单列（L1-016 收敛不变量）：战报卡在 ≥600px 是横排三栏、<600px 是双栏紧凑，
 * 但**同一局的数据口径必须只有一份**——我方名/敌方名、来源标签、结果字、时间、
 * 6 槽兜底、段位文案，两套形态各写一份就会出现「同一局两种说法」。
 * 因此模型推导与最小零件（皇冠 / 小标签 / 段位文案）集中在此，两个卡片只负责排布。
 *
 * ✅ 符合 L1-003（只做展示口径，无业务计算）、L1-007/L2-018（颜色/间距/字号取令牌）、
 *     L1-019（缺失显式说明，不伪造）
 */
import { useTranslation } from 'react-i18next';
import { colors, borderRadius, spacing, typography, tint, PetAvatar } from '@loyshowdown/shared-ui';
import type { BattleHistoryItem, BattleSlot } from '../../core/battleHistory';
import type { CloudBattleRankSide } from '../../api/pvpHistory';
import { formatDate } from '../../utils/datetime';
import { petAvatarUrlByPetName, petHeadUrlByPetNameForm } from '../../data/petCatalog';

const TEAM_SLOTS = 6;

/** 模式标签 i18n key（与筛选下拉同源）。 */
export const MODE_LABEL_KEYS: Record<BattleHistoryItem['mode'], string> = {
  pvp_assistant: 'battle_list_mode_pvp_assistant',
  online: 'battle_list_mode_online',
  local_ai: 'battle_list_mode_local_ai',
  draft: 'battle_list_mode_draft',
  manual: 'battle_list_mode_manual',
  other: 'battle_list_mode_other',
};

/** 快照缺席时用回放帧名字兜底（旧记录兼容；无形态名 → 头像回退主形态）。 */
export function fallbackSlots(names?: string[]): Array<BattleSlot | null> {
  const slots: Array<BattleSlot | null> = Array.from({ length: TEAM_SLOTS }, () => null);
  (names ?? []).slice(0, TEAM_SLOTS).forEach((raw, i) => {
    const name = (raw ?? '').replace(/[\u200b-\u200d\ufeff]/g, '').trim();
    if (name) slots[i] = { name, isRandom: false };
  });
  return slots;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 结束时刻（HH:mm）+ 日期（`YYYY年MM月DD日`）。 */
export function splitEndedAt(ts: number): { clock: string; date: string } {
  const d = new Date(ts);
  return { clock: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`, date: formatDate(ts) };
}

export function initialOf(name: string): string {
  return name.trim().slice(0, 1) || '?';
}

/** 皇冠（胜方标记；纯装饰图标，颜色取令牌）。 */
export function Crown(): React.ReactElement {
  return (
    <svg width="15" height="12" viewBox="0 0 16 12" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M1.2 3.4 4.5 5.6 8 1l3.5 4.6 3.3-2.2-1.9 7.1H3.1L1.2 3.4Z" fill={colors.warning} />
      <rect x="3.1" y="10.9" width="9.8" height="1.1" rx="0.55" fill={colors.warning} />
    </svg>
  );
}

/**
 * 训练家徽章（记录不含头像：队名首字占位，不伪造 URL）。
 *
 * 尺寸参数化：宽卡 34px、窄屏双栏 24px（`size` 只影响徽章直径与字号，颜色取令牌）。
 */
export function TrainerBadge({
  name,
  winner,
  size = 34,
}: {
  name: string;
  winner: boolean;
  size?: number;
}): React.ReactElement {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: spacing.chip, flexShrink: 0 }}>
      <span
        style={{
          width: size,
          height: size,
          borderRadius: borderRadius.full,
          background: tint(colors.primary, 16),
          border: `1px solid ${colors.border}`,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: Math.round(size * 0.41),
          fontWeight: 700,
          color: colors.primary,
        }}
      >
        {initialOf(name)}
      </span>
      {winner && <Crown />}
    </span>
  );
}

/** 小标签（模式 / 来源；无框线色块，不参与交互）。 */
export function MiniTag({
  label,
  tone,
}: {
  label: string;
  tone: 'neutral' | 'primary';
}): React.ReactElement {
  return (
    <span
      style={{
        padding: '2px 9px',
        borderRadius: borderRadius.round,
        background: tone === 'primary' ? colors.primarySoft : colors.backgroundSecondary,
        color: tone === 'primary' ? colors.primary : colors.textSecondary,
        fontSize: typography.caption.fontSize,
        fontWeight: 500,
        lineHeight: 1.4,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      {label}
    </span>
  );
}

/** 对局结果色块（列表行卡 / 详情页头部共用；胜=绿 / 负=红 / 未判定=中性）。 */
export function ResultChip({
  result,
  label,
  size = 'md',
  testId,
}: {
  result: BattleHistoryItem['result'];
  label: string;
  size?: 'md' | 'lg';
  testId?: string;
}): React.ReactElement {
  const large = size === 'lg';
  const dim = large ? 56 : 48;
  const short = label.length <= 2;
  const bg =
    result === 'win'
      ? tint(colors.success, 18)
      : result === 'loss'
        ? tint(colors.error, 12)
        : tint(colors.textTertiary, 10);
  const color =
    result === 'win' ? colors.success : result === 'loss' ? colors.error : colors.textSecondary;
  return (
    <span
      data-testid={testId}
      aria-label={label}
      style={{
        width: dim,
        height: dim,
        flex: '0 0 auto',
        borderRadius: large ? borderRadius.xl : borderRadius.r14,
        background: bg,
        color,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: short ? (large ? 21 : 18) : large ? 15 : 11,
        fontWeight: 800,
        lineHeight: 1,
        letterSpacing: '-.2px',
      }}
    >
      {label}
    </span>
  );
}

/**
 * 段位文案（ADR-343）：大师 = 名 · 胜点 · 名次；低段 = 名 · x/y 星。
 *
 * `rankName === null`（star=0/配置外）⇒「未采集」，不伪造段位名；
 * `masterScore/rankOrder === null`（服务端把 0 归一成 null）⇒ 该项「未采集」，**不显示 0**。
 */
export function rankText(rank: CloudBattleRankSide, missing: string): string {
  let text: string;
  if (rank.isMaster) {
    const score = rank.masterScore !== null ? String(rank.masterScore) : missing;
    const order = rank.rankOrder !== null ? String(rank.rankOrder) : missing;
    text = `${rank.rankName ?? missing} · ${score} 胜点 · 第 ${order} 名`;
  } else {
    text = `${rank.rankName ?? missing} · ${rank.starNum ?? 0}/${rank.starTotal ?? 0} 星`;
  }
  return text;
}

/** 头像行默认尺寸（列表行卡 / 详情头部统一 26px；窄屏可缩到 22px）。 */
export const PET_AVATAR_SIZE = 26;
const COMPACT_PET_MAX_SIZE = 22;
/** 随机位角标直径（随头像尺寸固定的小圆点；字号按比例收）。 */
const RANDOM_BADGE_SIZE = 14;

/** 随机位「?」角标（ADR-293 用户口径：左上角；含义 = 该槽是随机精灵，头像仍是抽到的真实形态）。 */
function RandomBadge({ label }: { label: string }): React.ReactElement {
  return (
    <span
      title={label}
      aria-label={label}
      style={{
        width: RANDOM_BADGE_SIZE,
        height: RANDOM_BADGE_SIZE,
        borderRadius: borderRadius.full,
        background: colors.primary,
        // 描边与卡面同色，保证叠在头像上仍可辨识（不引入新令牌色）。
        border: `1.5px solid ${colors.surface}`,
        color: colors.onPrimary,
        fontSize: 9,
        fontWeight: 800,
        lineHeight: 1,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxSizing: 'border-box',
      }}
    >
      ?
    </span>
  );
}

/**
 * 6 槽头像行（宽卡 / 窄卡 / 云端详情共用）。
 *
 * 随机位：真实形态头像 + 左上「?」角标；形态未解析（`name === null`）= 「?」占位，
 * tooltip 显示原始 `#confId`（可审计，不伪造名字）。
 *
 * `fluid`（2026-11-22 窄屏批）：每槽 `flex:1` 等比收缩、上限 26px、间距 2px。
 * 窄屏双栏每列仅约 155px，6×30 会溢出——这是「窄屏零横向滚动」的兜底，
 * 列再窄时继续等比缩到容器宽为止。
 */
export function PetSlotRow({
  slots,
  fluid = false,
  size = PET_AVATAR_SIZE,
}: {
  slots: Array<BattleSlot | null>;
  fluid?: boolean;
  /** 固定尺寸（px）；fluid 时作为上限尺寸。缺省 26。 */
  size?: number;
}): React.ReactElement {
  const { t } = useTranslation();
  const avatarSize = fluid ? Math.min(size, COMPACT_PET_MAX_SIZE) : size;
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: fluid ? spacing.chip : spacing.xs,
        minWidth: 0,
      }}
    >
      {Array.from({ length: TEAM_SLOTS }, (_, i) => {
        const pet = slots[i];
        const slotStyle = fluid
          ? {
              flex: '1 1 0%',
              minWidth: 0,
              maxWidth: avatarSize,
              aspectRatio: '1',
              display: 'inline-flex',
            }
          : {
              width: avatarSize,
              height: avatarSize,
              flexShrink: 0,
              display: 'inline-flex',
            };
        if (!pet) {
          return (
            <span
              key={`empty-${i}`}
              aria-hidden="true"
              style={{
                ...slotStyle,
                borderRadius: borderRadius.ico,
                background: colors.backgroundSecondary,
                boxSizing: 'border-box',
              }}
            />
          );
        }
        const resolvedName = pet.name ?? '';
        // 形态级头像优先（快照/云端带 formName），缺形态名回退按物种名解析；都失败 → 「?」占位。
        const src = resolvedName
          ? (pet.formName ? petHeadUrlByPetNameForm(resolvedName, pet.formName) : null) ??
            petAvatarUrlByPetName(resolvedName) ??
            undefined
          : undefined;
        const displayName = resolvedName
          ? pet.formName
            ? `${resolvedName}（${pet.formName}）`
            : resolvedName
          : '?';
        const title = resolvedName
          ? displayName
          : pet.confId
            ? `#${pet.confId}`
            : t('battle_list_unknown_pet');
        return (
          <span key={`${resolvedName}-${pet.formName ?? ''}-${i}`} title={title} style={slotStyle}>
            <PetAvatar
              fluid={fluid}
              name={displayName}
              src={src}
              size={avatarSize}
              badge={pet.isRandom ? <RandomBadge label={t('battle_list_random_badge')} /> : undefined}
            />
          </span>
        );
      })}
    </div>
  );
}

/** 战报卡展示模型（宽卡与窄卡共用；只做字段映射与兜底，不做业务计算）。 */
export interface BattleCardModel {
  myName: string;
  oppName: string;
  mySlots: Array<BattleSlot | null>;
  oppSlots: Array<BattleSlot | null>;
  modeLabel: string;
  sourceLabel: string | null;
  resultLabel: string;
  clock: string;
  date: string;
}

export function useBattleCardModel(
  item: BattleHistoryItem,
  myPetsFallback?: string[],
  opponentPetsFallback?: string[],
): BattleCardModel {
  const { t } = useTranslation();
  // ADR-333 P1：我方名 = 协议身份表昵称（云端带回）。云端/跨端记录查不到昵称时
  // **显式**标「昵称未采集」——不用本机 OCR 名或笼统的「我方队伍」掩盖身份缺口。
  const myName =
    item.playerName ||
    (item.source === 'cloud' || item.source === 'client'
      ? t('battle_my_nickname_missing')
      : t('battle_team_self'));
  const oppName = item.opponentName || t('battle_list_local_sim');
  // 云端记录直接带 6 槽；本机记录从快照投影；两者都缺 → 回放帧名字兜底。
  const mySlots = item.mySlots.some(Boolean) ? item.mySlots : fallbackSlots(myPetsFallback);
  const oppSlots = item.oppSlots.some(Boolean) ? item.oppSlots : fallbackSlots(opponentPetsFallback);
  const { clock, date } = splitEndedAt(item.endedAt);
  const resultLabel =
    item.result === 'win'
      ? t('battle_list_result_win_short')
      : item.result === 'loss'
        ? t('battle_list_result_loss_short')
        : t('battle_list_result_unknown_short');
  // 来源标签（ADR-293/296）：
  // - `client` = 云端全模式记录（来自其他设备）→「云端」；
  // - `local` = 仅本机；旧助手记录（pre-1.0.32，无 battleId）标「本机旧记录」，
  //   可能与云端同局并存（无精确键可合并，不假装已关联，L1-019）。
  const sourceLabel =
    item.source === 'client'
      ? t('battle_list_source_cloud')
      : item.source === 'local'
        ? item.mode === 'pvp_assistant' && !item.battleId
          ? t('battle_list_source_legacy')
          : t('battle_list_source_local')
        : null;
  return {
    myName,
    oppName,
    mySlots,
    oppSlots,
    modeLabel: t(MODE_LABEL_KEYS[item.mode]),
    sourceLabel,
    resultLabel,
    clock,
    date,
  };
}
