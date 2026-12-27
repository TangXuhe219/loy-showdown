/**
 * 首发确认页（人人匹配 UI 集 · 三模式共用；ADR-053 AD-4）
 *
 * 参考端形态：`battle_feature/lib/src/ui/pages/ready_page.dart`
 * （**独立整页、无页级标题**：顶栏 → 双方 6 槽位 → 中央详情区 → 底部操作栏；横竖屏双布局）。
 * 自建房间复用同页（仅多一枚「房间 {id}」胶囊，参考端 `room_entry_page.dart` 同口径）。
 *
 * 三模式（AI 对战 / 在线匹配 / 自建房间）**共用本组件**，差异只走 props：
 * - `isAiOpponent`：敌方名框加机器人标识
 * - `countdownSeconds`：联机/房间有双方确认倒计时；AI 模式无对手等待（参考端亦无），传 undefined 即不渲染
 * - `roomId`：仅房间模式渲染房间码胶囊（对齐参考端 `roomId != null` 条件渲染）
 * - 敌方 6 槽仅 name/type（防作弊口径）；我方槽带 ⓘ 详情接入中央详情区
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-016、L2-011（三模式复用不复制）、L2-018（令牌消费）、ADR-053
 */
import { useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, CheckCircle2, Info, X } from 'lucide-react';
import { colors, spacing, tint, typography, TypeIcon, PetAvatar, borderRadius } from '@loyshowdown/shared-ui';
import type { ReadyPet } from '../../stores/onlineBattleStore';
import { useBattleLayoutMode } from '../../hooks/useBattleLayoutMode';

export interface BattleReadyStageProps {
  /** 我方出战精灵（槽位顺序；空槽由组件补齐「未知精灵」） */
  myPets: ReadyPet[];
  /** 敌方预览（仅 name/types；空数组 = 未收到对手阵容 → 6 个「未知精灵」占位） */
  enemyPets: ReadyPet[];
  /** 选中首发索引 */
  selectedIndex: number;
  onSelectIndex: (index: number) => void;
  /** 打开中央详情区（槽位 ⓘ；参考端 ⓘ = 展开中央详情，与「选中首发」是两条交互） */
  onShowDetail?: (index: number) => void;
  /** 我方已确认（槽位锁定 + 按钮禁用） */
  myConfirmed: boolean;
  /** 敌方已确认（敌方名框加勾） */
  enemyConfirmed: boolean;
  /** 我方玩家名 */
  myPlayerName: string;
  /** 对手名（AI 模式传 AI 对手名） */
  enemyPlayerName: string;
  /** AI 对手标识（敌方名框机器人图标） */
  isAiOpponent?: boolean;
  /** 倒计时秒数（<0 或缺省 = 不渲染倒计时框；值 <10 转警告色） */
  countdownSeconds?: number;
  /** 房间码（仅房间模式） */
  roomId?: string | null;
  /** 退出整个对战流程 */
  onExit: () => void;
  /** 确认首发 */
  onConfirm: () => void;
  /** 额外禁用确认按钮（如联机断线中；禁用但保留原名与语义） */
  confirmDisabled?: boolean;
  /** 确认状态文案（四态；缺省不渲染状态行） */
  statusText?: string;
  /** 中央详情区内容（我方槽 ⓘ 点开后传入；缺省渲染空态提示） */
  detail?: ReactNode;
  /** 顶栏与阵容区之间的附加行（AI 模式放「AI 难度」一次性选择；在线/房间传空） */
  extraTop?: ReactNode;
  /** extraTop 之下的第二附加行（ADR-108 P1-1：AI 模式放「AI 共鸣魔法」选择；缺省不渲染） */
  extraSecondary?: ReactNode;
  /** 槽位数（默认 6，对齐参考端 itemCount 硬编码 6） */
  slotCount?: number;
}

/** 首发确认页（整页） */
export default function BattleReadyStage({
  myPets,
  enemyPets,
  selectedIndex,
  onSelectIndex,
  onShowDetail,
  myConfirmed,
  enemyConfirmed,
  myPlayerName,
  enemyPlayerName,
  isAiOpponent = false,
  countdownSeconds,
  roomId,
  onExit,
  onConfirm,
  confirmDisabled = false,
  statusText,
  detail,
  extraTop,
  extraSecondary,
  slotCount = 6,
}: BattleReadyStageProps) {
  const { t } = useTranslation();
  const { isLandscape, toggle } = useBattleLayoutMode();
  // 槽位变化时收敛越界选中（防越界索引导致按钮文案错位）
  useEffect(() => {
    if (selectedIndex >= myPets.length && myPets.length > 0) onSelectIndex(0);
  }, [myPets.length, selectedIndex, onSelectIndex]);

  const myList = (
    <ReadyTeamList
      pets={myPets}
      slotCount={slotCount}
      side="my"
      selectedIndex={selectedIndex}
      onSelect={myConfirmed ? undefined : onSelectIndex}
      onShowDetail={onShowDetail}
    />
  );
  const enemyList = <ReadyTeamList pets={enemyPets} slotCount={slotCount} side="enemy" />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 360 }}>
      {/* ── 顶栏（横屏单行 / 竖屏两行；元素集相同，仅排布不同） ── */}
      <div
        data-testid="ready_topbar"
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          padding: `${spacing.sm} 0`,
          borderBottom: `1px solid ${colors.border}`,
          marginBottom: spacing.sm,
        }}
      >
        {isLandscape && (
          <button data-testid="ready_exit" onClick={onExit} aria-label={t('online_ready_exit')} title={t('online_ready_exit')} style={iconBtnStyle}>
            <X size={18} />
          </button>
        )}
        <NameBox name={myPlayerName} confirmed={myConfirmed} isEnemy={false} />
        <RankBox label={t('online_ready_rank_placeholder')} />
        {countdownSeconds != null && countdownSeconds >= 0 && <CountdownBox seconds={countdownSeconds} />}
        <RankBox label={t('online_ready_rank_placeholder')} />
        <NameBox name={enemyPlayerName} confirmed={enemyConfirmed} isEnemy isAi={isAiOpponent} />
        {roomId && (
          <span
            data-testid="ready_room_chip"
            style={{ padding: '4px 8px', borderRadius: borderRadius.md, background: colors.primarySoft, fontSize: 11, fontWeight: 700, color: colors.primary, whiteSpace: 'nowrap', marginLeft: 'auto' }}
          >
            {t('online_ready_room_chip', { roomId })}
          </span>
        )}
        {!isLandscape && (
          <button data-testid="ready_exit" onClick={onExit} aria-label={t('online_ready_exit')} title={t('online_ready_exit')} style={{ ...iconBtnStyle, marginLeft: 'auto' }}>
            <X size={18} />
          </button>
        )}
      </div>

      {/* 附加行（AI 难度一次性选择；开局前选定，对局中不可更改） */}
      {extraTop && <div style={{ marginBottom: spacing.sm }}>{extraTop}</div>}
      {extraSecondary && <div style={{ marginBottom: spacing.sm }}>{extraSecondary}</div>}

      {/* ── 主体：横屏三栏（我方 / 中央详情 / 敌方）；竖屏两行（双方并排 → 中央详情） ── */}
      {isLandscape ? (
        <div style={{ display: 'flex', gap: spacing.sm, flex: 1, minHeight: 0 }}>
          <div style={{ flex: 2, minWidth: 0 }}>{myList}</div>
          <Divider />
          <div style={{ flex: 3, minWidth: 0 }}>
            <CenterInfoArea detail={detail} />
          </div>
          <Divider />
          <div style={{ flex: 2, minWidth: 0 }}>{enemyList}</div>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: spacing.sm }}>
            <div style={{ flex: 1, minWidth: 0 }}>{myList}</div>
            <Divider />
            <div style={{ flex: 1, minWidth: 0 }}>{enemyList}</div>
          </div>
          <div style={{ marginTop: spacing.sm }}>
            <CenterInfoArea detail={detail} />
          </div>
        </>
      )}

      {/* ── 状态行（四态文案；由页面提供） ── */}
      {statusText && (
        <div data-testid="ready_status" style={{ ...typography.body, color: colors.text, fontWeight: 600, textAlign: 'center', margin: `${spacing.sm} 0` }}>
          {statusText}
        </div>
      )}

      {/* ── 底部操作栏：朝向切换 + 确认首发 ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, paddingTop: spacing.sm, borderTop: `1px solid ${colors.border}`, marginTop: spacing.sm }}>
        <button data-testid="ready_toggle_layout" onClick={toggle} style={outlineBtnStyle}>
          {isLandscape ? t('ready_toggle_portrait') : t('ready_toggle_landscape')}
        </button>
        <button
          data-testid="ready_confirm"
          onClick={onConfirm}
          disabled={myConfirmed || confirmDisabled || myPets.length === 0}
          style={{
            flex: 1,
            padding: '12px 0',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            fontSize: 15,
            fontWeight: 600,
            cursor: myConfirmed || confirmDisabled || myPets.length === 0 ? 'not-allowed' : 'pointer',
            opacity: myConfirmed || confirmDisabled || myPets.length === 0 ? 0.5 : 1,
          }}
        >
          {myConfirmed ? t('ready_confirmed_waiting') : t('online_battle_ready_confirm_position', { position: myPets.length === 0 ? 0 : selectedIndex + 1 })}
        </button>
      </div>
    </div>
  );
}

/** 列间分隔线（对齐参考端 VerticalDivider indent/endIndent 8） */
function Divider() {
  return <div style={{ width: 1, background: colors.border, margin: '8px 0', flexShrink: 0 }} />;
}

/** 图标按钮样式（退出 ✕） */
const iconBtnStyle = {
  width: 28,
  height: 28,
  borderRadius: borderRadius.md,
  border: 'none',
  background: 'transparent',
  color: colors.textSecondary,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  padding: 0,
} as const;

/** 描边按钮样式（朝向切换） */
const outlineBtnStyle = {
  padding: '10px 14px',
  borderRadius: borderRadius.md,
  border: `1px solid ${colors.borderStrong}`,
  background: colors.surface,
  color: colors.text,
  cursor: 'pointer',
  fontSize: 14,
} as const;

/** 玩家名框（阵营配色；已确认 → 绿勾；AI → 机器人标识） */
function NameBox({ name, confirmed, isEnemy, isAi }: { name: string; confirmed: boolean; isEnemy: boolean; isAi?: boolean }) {
  const color = isEnemy ? colors.error : colors.primary;
  return (
    <span
      data-testid={isEnemy ? 'ready_enemy_name' : 'ready_my_name'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        maxWidth: 180,
        padding: '6px 10px',
        borderRadius: borderRadius.md,
        background: tint(color, 10),
        border: `1px solid ${tint(color, 30)}`,
        color,
        fontSize: 12,
        fontWeight: 700,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
      {isAi && <Bot size={12} />}
      {confirmed && <CheckCircle2 size={14} color={colors.success} />}
    </span>
  );
}

/** 分段信息占位块（参考端硬编码占位字符串，无数据绑定） */
function RankBox({ label }: { label: string }) {
  return (
    <span
      data-testid="ready_rank_placeholder"
      style={{ padding: '6px 10px', borderRadius: borderRadius.md, background: colors.surfaceSecondary, border: `1px solid ${colors.borderStrong}`, fontSize: 11, color: colors.textSecondary, whiteSpace: 'nowrap' }}
    >
      {label}
    </span>
  );
}

/** 倒计时框（标签 + Ns；<10s 转警告色） */
function CountdownBox({ seconds }: { seconds: number }) {
  const { t } = useTranslation();
  const warn = seconds < 10;
  const color = warn ? colors.warning : colors.primary;
  return (
    <span
      data-testid="ready_countdown"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 14px', borderRadius: borderRadius.md, background: tint(color, 10), border: `1px solid ${tint(color, 30)}`, whiteSpace: 'nowrap' }}
    >
      <span style={{ fontSize: 10, color: colors.textSecondary }}>{t('ready_countdown_label')}</span>
      <span style={{ fontSize: 18, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums' }}>{seconds}s</span>
    </span>
  );
}

/** 单侧阵容列表（固定 slotCount 行，不足补「未知精灵」占位） */
function ReadyTeamList({
  pets,
  slotCount,
  side,
  selectedIndex,
  onSelect,
  onShowDetail,
}: {
  pets: ReadyPet[];
  slotCount: number;
  side: 'my' | 'enemy';
  selectedIndex?: number;
  onSelect?: (index: number) => void;
  onShowDetail?: (index: number) => void;
}) {
  return (
    <div data-testid={side === 'my' ? 'ready_my_list' : 'ready_enemy_list'} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {Array.from({ length: slotCount }, (_, i) => {
        const pet = pets[i] ?? null;
        const selected = side === 'my' && selectedIndex === i;
        return (
          <ReadySlot
            key={i}
            pet={pet}
            side={side}
            selected={selected}
            selectable={Boolean(onSelect && pet)}
            onSelect={onSelect ? () => onSelect(i) : undefined}
            onShowDetail={onShowDetail && pet ? () => onShowDetail(i) : undefined}
          />
        );
      })}
    </div>
  );
}

/** 槽位（阵营配色：我方主色 / 敌方错误色；选中 = 阵营色填充 + 白字） */
function ReadySlot({
  pet,
  side,
  selected,
  selectable,
  onSelect,
  onShowDetail,
}: {
  pet: ReadyPet | null;
  side: 'my' | 'enemy';
  selected: boolean;
  selectable: boolean;
  onSelect?: () => void;
  onShowDetail?: () => void;
}) {
  const { t } = useTranslation();
  const color = side === 'enemy' ? colors.error : colors.primary;
  return (
    <div
      data-testid={side === 'enemy' ? 'ready_enemy_slot' : `ready_slot_${selected ? 'selected' : 'idle'}`}
      onClick={selectable ? onSelect : undefined}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '10px 12px',
        borderRadius: borderRadius.md,
        border: `${selected ? 2 : 1}px solid ${selected ? color : colors.border}`,
        background: selected ? color : colors.surface,
        color: selected ? '#FFFFFF' : colors.text,
        cursor: selectable ? 'pointer' : 'default',
        opacity: pet ? 1 : 0.6,
        minHeight: 42,
      }}
    >
      {/* 槽位头像（2026-10-30 槽位卡升级：数据侧 iconUrl 早已就绪但渲染层从未消费；
          复用 shared-ui PetAvatar——图缺/敌方防作弊无图时首字占位，选中态填色上透明图仍可读） */}
      {pet && <PetAvatar name={pet.name} size={30} src={pet.iconUrl ?? undefined} />}
      {/* 形态级呈现（CORR-RECOG-003）：变体形态名随槽显示——多形态同名（4×卡瓦重）
          按槽可区分；默认形态（formName 空）不加行，布局与旧版一致。 */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span style={{ fontSize: 13, fontWeight: selected ? 700 : 500, color: selected ? '#FFFFFF' : pet ? color : colors.textTertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {pet?.name ?? t('ready_unknown_pet')}
        </span>
        {pet?.formName ? (
          <span
            data-testid={side === 'enemy' ? 'ready_enemy_slot_form' : 'ready_slot_form'}
            style={{ fontSize: 10, fontWeight: 400, color: selected ? 'rgba(255,255,255,0.75)' : colors.textTertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {pet.formName}
          </span>
        ) : null}
      </div>
      {pet?.types.slice(0, 2).map((ty) => (
        <TypeIcon key={ty} type={ty} size={14} />
      ))}
      {/* 详情入口：仅我方真实槽位（敌方防作弊不提供；对齐参考端 onDetail 仅我方传入） */}
      {side === 'my' && pet && onShowDetail && (
        <button
          data-testid={`ready_slot_info_${pet.id}`}
          aria-label={t('online_battle_ready_pet_detail')}
          title={t('online_battle_ready_pet_detail')}
          onClick={(e) => {
            e.stopPropagation();
            onShowDetail();
          }}
          style={{ width: 22, height: 22, borderRadius: borderRadius.r6, border: 'none', background: 'transparent', color: selected ? '#FFFFFF' : colors.textSecondary, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, flexShrink: 0 }}
        >
          <Info size={14} />
        </button>
      )}
    </div>
  );
}

/** 中央信息区（空态提示 / 详情卡） */
function CenterInfoArea({ detail }: { detail?: ReactNode }) {
  const { t } = useTranslation();
  if (detail) return <div data-testid="ready_detail">{detail}</div>;
  return (
    <div
      data-testid="ready_detail_hint"
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 20, borderRadius: borderRadius.lg, background: colors.surfaceSecondary, border: `1px solid ${colors.border}`, fontSize: 12, color: colors.textSecondary, textAlign: 'center' }}
    >
      {t('ready_info_hint')}
    </div>
  );
}
