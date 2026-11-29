/**
 * 配队编辑页单张精灵卡（ADR-380）。
 *
 * 卡面只放：头像 / 名字 / 属性+血脉（纯图标）/ 4 技能+能耗 / 全部定位标签。
 * 点击卡 = 现有「选中槽位」语义（页面决定是否展开编辑面板）；空槽/随机槽入口保持不变。
 * 技能图标悬停/点击由父级转给现有 `SkillDetailPopup`（不新造详情窗）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（尺寸/色走 tokens）、L2-005（常量优先）
 */
import { memo, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  BloodlineIcon,
  borderRadius,
  breakpoints,
  colors,
  getTypeColor,
  isDarkTheme,
  shadows,
  spacing,
  teamCard,
  tint,
  typography,
  TypeIcon,
} from '@loyshowdown/shared-ui';
import { useTranslation } from 'react-i18next';
import type { PetFamily } from '../../data/petCatalog';
import { petAvatarUrl } from '../../data/petCatalog';
import { ivSummary } from './ivSummary';
import type { SkillEntry } from '../../data/skillCatalog';
import type { TeamSlot } from '../../data/teamStore';
import type { PetPositionResult } from '../../core/petPosition';
import type { SortableItemBinding } from '../../hooks/useSortableDrag';
import {
  EXT_LABEL_KEY,
  MARK_CLEAR_LABEL_KEY,
  POSITION_LABEL_KEY,
  ROLE_LABEL_KEY,
  RULE_KEY,
} from './TeamAnalysisCard';
import { SkillSlotIcon } from './SkillSlotIcon';

export interface TeamSlotCardProps {
  slot: TeamSlot;
  index: number;
  family?: PetFamily;
  skillMap: Map<number, SkillEntry>;
  position: PetPositionResult | null;
  selected: boolean;
  isDropTarget: boolean;
  /** 共享拖拽原语绑定（ADR-386）：指针/键盘手势 + `data-sortable-id` */
  dragBinding: SortableItemBinding;
  containerWidth: number;
  /**
   * 展开态（2026-11-24 账号偏好单源，与阵容广场互通）：false = 收起只留立绘/名字/属性血脉/4 技能图标，
   * 定位标签不渲染。缺省 true（未接入开关的调用方行为不变）。
   */
  expanded?: boolean;
  onClick: (index: number) => void;
  onSkillHoverStart: (skill: SkillEntry) => void;
  onSkillHoverEnd: () => void;
  onSkillSelect: (skill: SkillEntry) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}

/** 属性/血脉图标行（只图标，无文字；title/aria 保留可读名） */
function TypeBloodlineRow({ types, bloodlineType }: { types: string[]; bloodlineType: string | null }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: spacing.xs, minHeight: teamCard.typeIconSize }}>
      {types.map((type) => (
        <TypeIcon key={type} type={type} size={teamCard.typeIconSize} />
      ))}
      <span aria-hidden style={{ color: colors.textTertiary, fontSize: typography.tiny.fontSize, lineHeight: 1 }}>·</span>
      <BloodlineIcon type={bloodlineType} size={teamCard.typeIconSize} />
    </div>
  );
}

/** 定位标签行（全部标签；角色/倾泻/扩展用语义色） */
function PositionTags({ position, t }: { position: PetPositionResult | null; t: TeamSlotCardProps['t'] }) {
  if (!position) return null;
  const tags: Array<{ key: string; label: string; tone: string; rule?: string }> = [];
  for (const p of position.topPositions) {
    tags.push({ key: `pos-${p}`, label: t(POSITION_LABEL_KEY[p] ?? p), tone: colors.primary, rule: RULE_KEY[p] ? t(RULE_KEY[p]) : undefined });
  }
  if (position.teamRole) {
    tags.push({
      key: `role-${position.teamRole}`,
      label: t(ROLE_LABEL_KEY[position.teamRole] ?? position.teamRole),
      tone: colors.success,
      rule: RULE_KEY[position.teamRole] ? t(RULE_KEY[position.teamRole]) : undefined,
    });
  }
  if (position.hasMarkClear) {
    tags.push({ key: 'mark-clear', label: t(MARK_CLEAR_LABEL_KEY), tone: colors.warning, rule: t(RULE_KEY.clear) });
  }
  for (const ext of position.extensions) {
    tags.push({
      key: `ext-${ext}`,
      label: t(EXT_LABEL_KEY[ext] ?? ext),
      tone: colors.textSecondary,
      rule: RULE_KEY[ext] ? t(RULE_KEY[ext]) : undefined,
    });
  }
  if (tags.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 3, marginTop: 'auto', width: '100%' }}>
      {tags.map((tag) => (
        <span
          key={tag.key}
          title={tag.rule}
          style={{
            fontSize: typography.tiny.fontSize,
            lineHeight: 1.4,
            padding: `${spacing.chip}px ${spacing.s6}px`,
            borderRadius: borderRadius.round,
            background: tint(tag.tone, 10),
            color: tag.tone,
            whiteSpace: 'nowrap',
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {tag.label}
        </span>
      ))}
    </div>
  );
}

function TeamSlotCardImpl({
  slot,
  index,
  family,
  skillMap,
  position,
  selected,
  isDropTarget,
  dragBinding,
  containerWidth,
  expanded = true,
  onClick,
  onSkillHoverStart,
  onSkillHoverEnd,
  onSkillSelect,
  t,
}: TeamSlotCardProps) {
  const { t: tHook } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const [artFailed, setArtFailed] = useState(false);
  const pet = slot.pet;
  const isRandom = slot.slotType === 'random';
  const canDrag = Boolean(pet) || isRandom;

  const form = family
    ? (pet?.formId != null ? family.forms.find((f) => f.formId === pet.formId) ?? family.mainForm : family.mainForm)
    : null;
  const types = form ? [form.primaryType, form.secondaryType].filter((x): x is string => Boolean(x)) : [];
  const primaryType = types[0] ?? slot.randomType ?? 'normal';
  const typeInfo = getTypeColor(primaryType);

  /** 血脉展示口径与编辑面板一致：未设置 → 首个系别；首领 → 首领图标（null） */
  const bloodlineType: string | null = pet
    ? pet.bloodline === 'leader'
      ? null
      : pet.bloodline?.startsWith('type:')
        ? pet.bloodline.slice(5)
        : (form?.primaryType ?? null)
    : null;

  const pad = containerWidth >= breakpoints.desktop ? teamCard.cardPaddingWide : teamCard.cardPaddingNarrow;
  const artUrl = family && form ? petAvatarUrl(family.name, form) ?? pet?.iconUrl ?? null : pet?.iconUrl ?? null;
  const cardBackground = isDarkTheme()
    ? `linear-gradient(165deg, color-mix(in srgb, ${typeInfo.color} ${teamCard.typeTintDarkPct}%, ${colors.surface}) 0%, ${colors.surface} 72%)`
    : `linear-gradient(165deg, ${typeInfo.background} 0%, ${colors.surface} 72%)`;

  const baseStyle: CSSProperties = {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: spacing.chip,
    width: '100%',
    height: '100%',
    minWidth: 0,
    padding: pad,
    borderRadius: teamCard.cardRadius,
    border: isDropTarget
      ? `2px dashed ${colors.primary}`
      : selected
        ? `2px solid ${colors.primary}`
        : `1px solid ${colors.border}`,
    background: cardBackground,
    boxShadow: selected ? `0 0 0 3px ${tint(colors.primary, 20)}` : shadows.card,
    cursor: canDrag ? 'grab' : 'pointer',
    transform: hovered ? 'translateY(-1px)' : undefined,
    transition: 'transform 120ms ease, box-shadow 120ms ease',
    touchAction: canDrag ? 'pan-y' : undefined,
    userSelect: 'none',
    containerType: 'inline-size',
    outline: 'none',
  } as CSSProperties;

  const interactions = {
    ref: dragBinding.ref,
    'data-sortable-id': dragBinding['data-sortable-id'],
    role: 'button' as const,
    tabIndex: 0,
    'aria-pressed': selected,
    onPointerDown: dragBinding.onPointerDown,
    onPointerMove: dragBinding.onPointerMove,
    onPointerUp: dragBinding.onPointerUp,
    onPointerCancel: dragBinding.onPointerCancel,
    onClick: () => onClick(index),
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      dragBinding.onKeyDown(e);
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      onClick(index);
    },
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
  };

  // 空槽
  if (!pet && !isRandom) {
    return (
      <div
        data-testid="slot_item"
        {...interactions}
        aria-label="空槽，添加精灵"
        style={{
          ...baseStyle,
          justifyContent: 'center',
          borderStyle: 'dashed',
          background: colors.surfaceSecondary,
          cursor: 'pointer',
          minHeight: 180,
        }}
      >
        <span style={{ fontSize: typography.h2.fontSize, fontWeight: 300, lineHeight: 1, color: colors.textTertiary }}>+</span>
        <span style={{ fontSize: typography.caption.fontSize, color: colors.textSecondary }}>{t('team_edit_add_pet')}</span>
      </div>
    );
  }

  // 随机槽
  if (!pet && isRandom) {
    return (
      <div
        data-testid="slot_item"
        {...interactions}
        aria-label={t('team_edit_random_pet')}
        style={{
          ...baseStyle,
          justifyContent: 'center',
          borderStyle: 'dashed',
          minHeight: 180,
        }}
      >
        <span
          aria-hidden
          style={{
            position: 'absolute',
            top: 8,
            left: 8,
            width: 18,
            height: 18,
            borderRadius: borderRadius.round,
            background: colors.surfaceSecondaryStrong,
            color: colors.textSecondary,
            fontSize: typography.tiny.fontSize,
            fontWeight: 700,
            lineHeight: '18px',
            textAlign: 'center',
          }}
        >
          {index + 1}
        </span>
        <span style={{ fontSize: typography.h2.fontSize, fontWeight: 700, lineHeight: 1, color: typeInfo.color }}>?</span>
        <span style={{ fontSize: typography.caption.fontSize, color: colors.textSecondary }}>{t('team_edit_random_pet')}</span>
        {slot.randomType && (
          <span style={{ fontSize: typography.tiny.fontSize, padding: `0 ${spacing.s6}px`, borderRadius: borderRadius.round, color: typeInfo.color, background: tint(typeInfo.color, 10) }}>
            {typeInfo.label}
          </span>
        )}
      </div>
    );
  }

  const petSkillIds = pet!.skills;
  // 展开态补充信息（2026-11-24 用户反馈「编辑页展开后技能名称呢？性格个体呢？」）：
  // 与广场详情展开态同源展示——技能名带（图标下方）+ 性格（label+原名+一加一减）+ 个体（加点项名）。
  const natureParts = (pet!.nature ?? '').trim().split(/\s+/).filter(Boolean);
  const natureName = natureParts[0] ?? '';
  const natureEffect = natureParts.slice(1).join(' ');
  const hasIvs = Object.values(pet!.ivs ?? {}).some((v) => (v ?? 0) > 0);
  const ivText = hasIvs ? ivSummary(pet!.ivs, tHook) : '';
  return (
    <div
      data-testid="slot_item"
      {...interactions}
      aria-label={`${pet!.name}${types.length ? `，${types.map((x) => getTypeColor(x).label).join('/')}系` : ''}${pet!.bloodline ? `，血脉${pet!.bloodline}` : ''}，${petSkillIds.length} 个技能`}
      style={baseStyle}
    >
      <span
        aria-hidden
        style={{
          position: 'absolute',
          top: 8,
          left: 8,
          width: 18,
          height: 18,
          borderRadius: borderRadius.round,
          background: colors.surfaceSecondaryStrong,
          color: colors.textSecondary,
          fontSize: typography.tiny.fontSize,
          fontWeight: 700,
          lineHeight: '18px',
          textAlign: 'center',
        }}
      >
        {index + 1}
      </span>

      {artUrl && !artFailed ? (
        <img
          src={artUrl}
          alt=""
          loading="lazy"
          draggable={false}
          onDragStart={(e) => e.preventDefault()}
          onError={() => setArtFailed(true)}
          style={{ width: 'clamp(64px, 30cqi, 104px)', height: 'clamp(64px, 30cqi, 104px)', objectFit: 'contain', marginTop: 2, filter: 'drop-shadow(0 4px 8px rgba(0,0,0,0.12))' }}
        />
      ) : (
        <span style={{ width: 72, height: 72, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: typography.h2.fontSize, fontWeight: 700, color: typeInfo.color }}>
          {pet!.name.slice(0, 1)}
        </span>
      )}

      <div style={{ fontSize: typography.body.fontSize, fontWeight: 700, lineHeight: 1.3, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {pet!.name}
      </div>

      <TypeBloodlineRow types={types} bloodlineType={bloodlineType} />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: spacing.xs, width: '100%', marginTop: spacing.xs }}>
        {Array.from({ length: 4 }).map((_, i) => {
          const id = petSkillIds[i];
          const skill = id != null ? skillMap.get(id) ?? null : null;
          return (
            <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
              <SkillSlotIcon
                skill={skill}
                maxSize={teamCard.skillIconSizeWide}
                onHoverStart={onSkillHoverStart}
                onHoverEnd={onSkillHoverEnd}
                onSelect={onSkillSelect}
                onEmptyClick={() => onClick(index)}
              />
              {/* 技能名带（仅展开态；视觉对齐广场 TeamSlotCardView 同款名带）
                  2026-11-24 用户口径：图标居中（SkillSlotIcon 的 justifySelf 只对网格项生效，
                  包一层 flex 后改用 alignItems:center），名带宽度跟随图标（100% + maxWidth 上限） */}
              {expanded && (
                <span
                  style={{
                    width: '100%',
                    maxWidth: teamCard.skillIconSizeWide,
                    marginTop: 2,
                    background: skill ? tint(colors.primary, 12) : 'transparent',
                    textAlign: 'center',
                    fontSize: typography.tiny.fontSize,
                    lineHeight: 1.5,
                    color: skill ? colors.text : colors.textTertiary,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    boxSizing: 'border-box',
                  }}
                >
                  {skill ? skill.name : '—'}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* 定位标签（2026-11-24 账号偏好：收起态不展示，展开时出现——与广场详情同口径） */}
      {expanded && <PositionTags position={position} t={t} />}

      {/* 性格 / 个体（仅展开态；2026-11-24 用户口径「展开信息要全」——与广场展开态同源展示） */}
      {expanded && natureName && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.s6, width: '100%', ...typography.captionSecondary }}>
          <span style={{ fontWeight: 700, color: colors.text }}>{t('team_slot_nature_label')}</span>
          <span style={{ fontWeight: 700, color: colors.textSecondary }}>{natureName}</span>
          {natureEffect && <span style={{ color: colors.textSecondary }}>{natureEffect}</span>}
        </div>
      )}
      {expanded && ivText && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.s6, width: '100%', ...typography.captionSecondary }}>
          <span style={{ fontWeight: 700, color: colors.text }}>{t('team_slot_iv_label')}</span>
          <span style={{ color: colors.textSecondary }}>{ivText}</span>
        </div>
      )}
    </div>
  );
}
export const TeamSlotCard = memo(TeamSlotCardImpl);
