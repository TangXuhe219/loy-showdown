// @theme-fixed: 战斗域固定视觉语言（血条/伤害描边字/天气与技能图标），不随应用主题；主题相关取色仍走 colors.*（ADR-274 §9.12）
/**
 * Web 对战富界面共用原语（AI 对战 = 在线人人对战 同一界面，2026-09-02 方案 §1）
 *
 * 依据：用户确认「AI 对战与人人对战使用同一套完整界面 + 同一交互，仅对手通道不同」
 * （设计证据：Flutter local_ai_battle_page 对标 66 单打界面 + 匹配超时静默回退本地 AI fallback）。
 * 左右互搏是练习工具不参与；本组件供 AI/Online 两页复用（L2-011 防复制粘贴）。
 * 对齐 Android OnlineBattleScreen：状态栏(天气+回合+存活) / 后备行 BenchChip / 2 列技能操作 /
 * 明暗选择 sheet / 换人 sheet / 共鸣 armed 开关。
 *
 * 说明：与 battleView.tsx（左右互搏富组件）并存；battleView 服务左右互搏，
 * 本文件是 AI/Online 共享的战斗态原语（页面级排版在两页各自组合）。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, Modal, TypeIcon, battleState, borderRadius } from '@loyshowdown/shared-ui';
import { Heart, Sparkles, Zap } from 'lucide-react';
import { PetSpriteImage } from '../PetSpriteImage';
import type { PetFormEntry } from '../../data/petCatalog';

// ── 状态栏：天气 + 回合 + 双方存活 ────────────────────────────────

export interface BattleStatusBarProps {
  /** 回合展示文案（AI：自然回合 N / Online：回合 N，入口注入保证两端同槽位） */
  roundText: string;
  /** 天气文案（含剩余回合） */
  weatherText: string;
  /** 存活文案（我方 a/b · 对手 c/d） */
  livesText: string;
  testId?: string;
}

export function BattleStatusBar({ roundText, weatherText, livesText, testId }: BattleStatusBarProps) {
  return (
    <div
      data-testid={testId}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px',
        borderRadius: borderRadius.r10,
        background: colors.surfaceSecondary,
        border: `1px solid ${colors.border}`,
        fontSize: 12,
        color: colors.textSecondary,
      }}
    >
      <span>{roundText}</span>
      <span style={{ color: colors.border }}>·</span>
      <span>{weatherText}</span>
      <span style={{ color: colors.border }}>·</span>
      <span>{livesText}</span>
    </div>
  );
}

// ── 后备小标（BenchChip）行：非当前精灵（名 + HP 比例色条，阵亡置灰） ──

export interface BenchPet {
  name: string;
  hp: number;
  maxHp: number;
  fainted: boolean;
}

// 分档色来源：tokens.json v1.8 battleState（positive/stun/negative）
function hpColor(fraction: number): string {
  if (fraction > 0.5) return battleState.positive;
  if (fraction > 0.2) return battleState.stun;
  return battleState.negative;
}

export function BenchRow({
  pets,
  currentIdx = null,
  onClick,
  testId,
}: {
  pets: BenchPet[];
  currentIdx?: number | null;
  /** B13：点击整行弹出 TeamStatusSheet（双方 6 只 HP/状态总览；缺省保持纯展示） */
  onClick?: () => void;
  testId?: string;
}) {
  const bench = pets
    .map((p, i) => ({ p, i }))
    .filter(({ i }) => i !== currentIdx);
  if (bench.length === 0) return null;
  return (
    <div
      data-testid={testId}
      onClick={onClick}
      style={{ display: 'flex', flexWrap: 'wrap', gap: 6, cursor: onClick ? 'pointer' : 'default' }}
    >
      {bench.map(({ p }) => {
        const fraction = p.maxHp > 0 ? Math.max(0, Math.min(1, p.hp / p.maxHp)) : 0;
        const color = p.fainted ? colors.textTertiary : hpColor(fraction);
        return (
          <div
            key={p.name}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 2,
              padding: '4px 10px 6px',
              borderRadius: borderRadius.r10,
              background: colors.surfaceSecondary,
              border: `1px solid ${colors.border}`,
              opacity: p.fainted ? 0.5 : 1,
            }}
          >
            <span style={{ fontSize: 11, maxWidth: 90, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: p.fainted ? colors.textTertiary : colors.text }}>
              {p.name}
            </span>
            <div style={{ width: 48, height: 4, borderRadius: borderRadius.sm, background: `${color}55`, overflow: 'hidden' }}>
              <div style={{ width: `${fraction * 100}%`, height: '100%', background: p.fainted ? colors.textTertiary : color }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── 换人 sheet（存活非当前；会话AR 行增强对齐 switch_pet_sheet.dart _buildSelectedDetail：立绘48 + 属性chips(2) + HP条 + 能量） ──

export interface SwitchOption extends BenchPet {
  key: string;
  /** 属性（可选；传入时行内渲染前 2 个 TypeIcon chips） */
  types?: string[];
  /** 能量（可选；传入时行内渲染 ⚡x/上限） */
  energy?: number;
  /** 能量上限（缺省 10） */
  energyCap?: number;
  /** 立绘精灵名（可选；传入时行内渲染 48px default 形态立绘） */
  spritePetName?: string;
}

/** 会话AR：由精灵名构造 default 形态 stub——spriteAssetNameOf 仅消费 formType/formName/petName，
 * default 形态立绘本地覆盖 100%（缺精确形态图时组件内自动回退家族 default） */
function defaultFormStub(petName: string): PetFormEntry {
  return { formType: 'default', formName: '', petName } as PetFormEntry;
}

/**
 * 换人选择 sheet。
 * - mode='pick'（缺省）：点击即选（LocalAiBattlePage 既有行为，不可破坏）
 * - mode='confirm'（B5 · 对齐 Flutter switch_pet_sheet.dart）：点选高亮 →
 *   底部「确认交换」按钮提交；forced 语义由调用方以 onClose 空实现 + 标题区分
 */
export function SwitchSheet({
  open,
  onClose,
  title,
  options,
  onPick,
  mode = 'pick',
  confirmLabel,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  options: SwitchOption[];
  onPick: (key: string) => void;
  mode?: 'pick' | 'confirm';
  /** 确认按钮文案（缺省 t('battle_switch_confirm')「确认交换」） */
  confirmLabel?: string;
}) {
  const { t } = useTranslation();
  // confirm 模式内部选中态（open 重开时复位）
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  useEffect(() => {
    if (open) setSelectedKey(null);
  }, [open]);
  const confirmMode = mode === 'confirm';
  return (
    <Modal open={open} onClose={onClose} title={title} maxWidth={400}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {/* 会话AV（P3）：header 右侧候选计数小字（对齐 switch_pet_sheet.dart:135-138「可选 $count 只」；
            options 已由调用方按 存活且非当前 过滤，length 即候选数） */}
        {options.length > 0 && (
          <div style={{ textAlign: 'right', fontSize: 12, color: colors.textTertiary }}>{t('battle_switch_count', { num: options.length })}</div>
        )}
        {options.length === 0 && (
          <div style={{ fontSize: 13, color: colors.textTertiary, textAlign: 'center', padding: spacing.md }}>{t('battle_switch_empty')}</div>
        )}
        {options.map((o) => {
          const selected = selectedKey === o.key;
          const fraction = o.maxHp > 0 ? Math.max(0, Math.min(1, o.hp / o.maxHp)) : 0;
          return (
            <button
              key={o.key}
              data-testid={`switch_sheet_${o.key}`}
              onClick={() => (confirmMode ? setSelectedKey(o.key) : onPick(o.key))}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '10px 12px',
                borderRadius: borderRadius.r10,
                border: `1.5px solid ${confirmMode && selected ? colors.primary : colors.borderStrong}`,
                background: confirmMode && selected ? colors.primarySoft : colors.surfaceSecondary,
                color: colors.text,
                cursor: 'pointer',
                fontSize: 14,
                textAlign: 'left',
              }}
            >
              {/* 会话AR：48px default 形态立绘（对齐 _buildSelectedDetail PetSpriteImage size 48） */}
              {o.spritePetName && (
                <PetSpriteImage
                  familyName={o.spritePetName}
                  form={defaultFormStub(o.spritePetName)}
                  style={{ width: 48, height: 48, flexShrink: 0, borderRadius: borderRadius.md }}
                />
              )}
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontWeight: 600 }}>{o.name}</span>
                  {/* 属性 chips（前 2 个，对齐 pet.types.take(2) TypeChip compact） */}
                  {(o.types ?? []).slice(0, 2).map((ty) => (
                    <TypeIcon key={ty} type={ty} size={14} />
                  ))}
                </span>
                {/* 6px HP 条（对齐 HpBar height 6；复用本文件 hpColor，同一 0.2 阈值口径） */}
                <span style={{ display: 'block', width: '100%', height: 6, borderRadius: borderRadius.sm, background: `${o.fainted ? colors.textTertiary : hpColor(fraction)}55`, overflow: 'hidden' }}>
                  <span style={{ display: 'block', width: `${fraction * 100}%`, height: '100%', background: o.fainted ? colors.textTertiary : hpColor(fraction) }} />
                </span>
                {/* 能量 ⚡x/上限（v1.9 裁定=battleState.info：参考端能量为正文色无专色，
                    原「BattleTheme.energyColor 紫」经查参考端不存在该符号，属虚指） */}
                {o.energy != null && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontSize: 11, fontWeight: 700, color: battleState.info }}>
                    <span style={{ fontSize: 12 }}>⚡</span>
                    {o.energy}/{o.energyCap ?? 10}
                  </span>
                )}
              </span>
              <span style={{ marginLeft: 'auto', fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>
                HP {o.hp}/{o.maxHp}
              </span>
              {confirmMode && (
                <span style={{ fontSize: 14, color: selected ? colors.primary : colors.borderStrong, flexShrink: 0 }}>
                  {selected ? '✓' : '○'}
                </span>
              )}
            </button>
          );
        })}
        {confirmMode && options.length > 0 && (
          <button
            data-testid="switch_sheet_confirm"
            disabled={!selectedKey}
            onClick={() => selectedKey && onPick(selectedKey)}
            style={{
              marginTop: 6,
              width: '100%',
              padding: '12px 0',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#fff',
              fontWeight: 600,
              fontSize: 15,
              cursor: selectedKey ? 'pointer' : 'not-allowed',
              opacity: selectedKey ? 1 : 0.5,
            }}
          >
            {confirmLabel ?? t('battle_switch_confirm')}
          </button>
        )}
      </div>
    </Modal>
  );
}

// ── 明/暗分支选择 sheet（E8 选择系统：明/暗 + 可带说明） ────────────

export function ChoiceSkillSheet({
  open,
  onClose,
  onPick,
  skillName,
  lightLabel,
  darkLabel,
  lightDesc,
  darkDesc,
  dismissible = true,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (choice: 'light' | 'dark') => void;
  /** 会话BF（P3）：标题附技能名（对齐 skill_choice_sheet.dart:150-157「选择技能分支 · ${skillId}」；
   * web 侧用 skillNameResolver 解析为可读名，解析失败由调用方兜底原始 id） */
  skillName?: string | null;
  lightLabel?: string;
  darkLabel?: string;
  lightDesc?: string | null;
  darkDesc?: string | null;
  /** 会话AV（P3）：false=强制选择（对齐 skill_choice_sheet.dart isDismissible:false +
   *  PopScope canPop:false——调用方以 onClose 空实现配合，仅可通过点选分支关闭） */
  dismissible?: boolean;
}) {
  const { t } = useTranslation();
  const option = (choice: 'light' | 'dark') => (
    <button
      data-testid={`choice_${choice}`}
      onClick={() => onPick(choice)}
      style={{
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        alignItems: 'flex-start',
        padding: '12px 14px',
        borderRadius: borderRadius.r10,
        border: `1px solid ${choice === 'light' ? '#D97706' : '#7C3AED'}`,
        background: colors.surfaceSecondary,
        color: colors.text,
        cursor: 'pointer',
        fontSize: 14,
        textAlign: 'left',
      }}
    >
      <span style={{ fontWeight: 600, color: choice === 'light' ? '#D97706' : '#7C3AED' }}>
        {choice === 'light' ? (lightLabel ?? t('battle_choice_light')) : (darkLabel ?? t('battle_choice_dark'))}
      </span>
      {(choice === 'light' ? lightDesc : darkDesc) ? (
        <span style={{ fontSize: 11, color: colors.textSecondary }}>{choice === 'light' ? lightDesc : darkDesc}</span>
      ) : null}
    </button>
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={skillName ? `${t('battle_choice_title')} · ${skillName}` : t('battle_choice_title')}
      maxWidth={340}
      closeOnOverlay={dismissible}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {option('light')}
        {option('dark')}
        {/* 底部提示（对齐 skill_choice_sheet.dart _buildHint「点击即选择并关闭」） */}
        <div style={{ textAlign: 'center', fontSize: 11, color: colors.textTertiary }}>{t('battle_choice_hint')}</div>
      </div>
    </Modal>
  );
}

// ── 印记/奉献/共鸣 信息行（AI 与 Online 共用：pos/neg 印记 + 奉献 + 共鸣剩余/冷却） ──
import { MARK_LABELS, DEVOTION_LABELS, labelOf } from '../../pages/battleView';
// 会话BF（P3）：非组件纯函数取文案走 i18n 单例（调用点取值先例）
import i18n from '../../i18n';

/** 单侧印记信息（BattleSideView 与 WsSide 共用的最小结构）。 */
export interface MarkLikeSide {
  pos_mark?: { type: string; stacks: number } | null;
  neg_mark?: { type: string; stacks: number } | null;
  devotions?: Record<string, number>;
  resonance_uses_left?: number;
  resonance_cooldown?: number;
}

export interface SideInfoItem {
  text: string;
  color: string;
}

/** 从单侧构建 印记/奉献/共鸣 chips（颜色语义：正面印记蓝、负面印记红、奉献主色、共鸣灰）。 */
export function buildSideInfoItems(side?: MarkLikeSide | null): SideInfoItem[] {
  if (!side) return [];
  const items: SideInfoItem[] = [];
  const mark = (m: MarkLikeSide['pos_mark'], color: string) => {
    if (m) items.push({ text: `${labelOf(MARK_LABELS, m.type)}×${m.stacks}`, color });
  };
  mark(side.pos_mark, '#1e88e5');
  mark(side.neg_mark, battleState.danger);
  for (const [k, v] of Object.entries(side.devotions ?? {})) {
    if (v !== 0) items.push({ text: i18n.t('battle_devotion_item', { name: labelOf(DEVOTION_LABELS, k), count: v }), color: '#1e88e5' });
  }
  if (side.resonance_uses_left && side.resonance_uses_left > 0) {
    items.push({ text: i18n.t('battle_resonance_left', { count: side.resonance_uses_left }), color: colors.textTertiary });
  }
  if (side.resonance_cooldown && side.resonance_cooldown > 0) {
    items.push({ text: i18n.t('battle_resonance_cooldown', { count: side.resonance_cooldown }), color: colors.textTertiary });
  }
  return items;
}

export function SideInfoRow({ items, testId }: { items: SideInfoItem[]; testId?: string }) {
  if (items.length === 0) return null;
  return (
    <div data-testid={testId} style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
      {items.map((c, i) => (
        <span
          key={`${c.text}-${i}`}
          style={{ fontSize: 10, color: c.color, background: `${c.color}1f`, borderRadius: borderRadius.sm, padding: '1px 6px' }}
        >
          {c.text}
        </span>
      ))}
    </div>
  );
}

// ── 共鸣 armed 开关（未 armed=FilterChip；armed=说明条，对齐 action_panel.dart:146-151/:169-277） ──

const RESONANCE_COLOR = '#0d9488';

// 共鸣魔法口径（type / id 映射 / 归一化）单点在 ./resonanceKind（纯函数，可脱离 UI 单测）
export { resonanceTypeOfMagicId, normalizeResonanceKind } from './resonanceKind';
export type { ResonanceKind } from './resonanceKind';
import type { ResonanceKind as ResonanceKindT } from './resonanceKind';
/** 三型 armed 文案/主题（对齐 action_panel.dart _buildWishCancelChip=teal+bolt /
 * _buildEvolutionCancelChip=purple+auto_awesome / _buildPhotosynthesisHealCancelChip=green+favorite） */
const RESONANCE_KIND_THEME: Record<ResonanceKindT, { color: string; Icon: typeof Zap; labelKey: string }> = {
  willpower_enhance: { color: '#00897b', Icon: Zap, labelKey: 'battle_resonance_armed_wish' },
  evolution_power: { color: '#7b1fa2', Icon: Sparkles, labelKey: 'battle_resonance_armed_evolution' },
  photosynthesis_heal: { color: '#2e7d32', Icon: Heart, labelKey: 'battle_resonance_armed_photosynthesis' },
};

export function ResonanceArmChip({
  armed,
  onToggle,
  disabled,
  label,
  kind,
  testId,
  disabledReason,
  onConfirm,
}: {
  armed: boolean;
  onToggle: () => void;
  disabled?: boolean;
  label: string;
  /** 会话BF（P3）：共鸣魔法引擎类型——armed 时映射三型差异化文案/配色
   * （愿力强化=首技能替换预告 / 进化之力=首领化预告 / 光合治愈=回血预告）；
   * 缺省/未知走通用「共鸣已就绪」形态（在线端类型字段未透传前的兜底）。 */
  kind?: ResonanceKindT | string | null;
  testId?: string;
  /** 不可用原因（用户 2026-11-10 反馈「没显示无法使用」）：禁用时作为提示展示。 */
  disabledReason?: string | null;
  /**
   * 确认即生效（用户 2026-11-11：进化之力「确认后就变形，再选技能」）。
   * 提供时 armed 条上出现「确认」按钮，点击直接触发（不再随技能提交）。
   */
  onConfirm?: () => void;
}) {
  const { t } = useTranslation();
  // armed 说明条（会话AV P3 对齐 _buildWishCancelChip 紧凑横条：图标+「已就绪—效果」+取消 chip）。
  // armed 取消不走 disabled 门禁（本地态清零，随时可撤）。
  if (armed) {
    const theme = (kind && (RESONANCE_KIND_THEME as Record<string, { color: string; Icon: typeof Zap; labelKey: string }>)[kind]) || null;
    const color = theme?.color ?? RESONANCE_COLOR;
    const Icon = theme?.Icon ?? Zap;
    return (
      <div
        data-testid={testId}
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '4px 10px',
          borderRadius: borderRadius.md,
          background: `${color}14`,
          border: `1px solid ${color}4d`,
        }}
      >
        <Icon size={12} color={color} />
        <span style={{ flex: 1, fontSize: 10, fontWeight: 700, color, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {t(theme?.labelKey ?? 'battle_resonance_armed_hint')}
        </span>
        {onConfirm && (
          <button
            data-testid={testId ? `${testId}_confirm` : undefined}
            onClick={onConfirm}
            style={{
              padding: '1px 8px',
              borderRadius: borderRadius.round,
              border: `1px solid ${color}`,
              background: color,
              color: '#FFFFFF',
              fontSize: 10,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            {t('confirm')}
          </button>
        )}
        <button
          data-testid={testId ? `${testId}_cancel` : undefined}
          onClick={onToggle}
          style={{
            padding: '1px 8px',
            borderRadius: borderRadius.round,
            border: `1px solid ${color}`,
            background: 'transparent',
            color,
            fontSize: 10,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          {t('cancel')}
        </button>
      </div>
    );
  }
  return (
    <button
      data-testid={testId}
      onClick={onToggle}
      disabled={disabled}
      title={disabled ? (disabledReason ?? undefined) : undefined}
      aria-label={disabled && disabledReason ? `${label}（${disabledReason}）` : undefined}
      style={{
        padding: '6px 14px',
        borderRadius: borderRadius.round,
        border: `1px solid ${RESONANCE_COLOR}`,
        background: colors.surface,
        color: colors.text,
        cursor: disabled ? 'not-allowed' : 'pointer',
        fontSize: 12,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {label}
      {disabled && disabledReason ? ` · ${disabledReason}` : ''}
    </button>
  );
}
