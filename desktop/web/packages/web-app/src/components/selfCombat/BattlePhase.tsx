/**
 * 左右互搏 · 对战阶段（对应 Flutter DebugBattlePage battle 阶段 · 网页版）
 *
 * 布局：双方当前出战大卡（VS 分隔）→ 六维数值对比（可折叠）→ 效果总览 →
 * 双方操作面板（技能/换人/共鸣 + 明暗分支）→ 执行回合 → 回合日志。
 * 操作面板对齐 Flutter DebugBattleActionPanel：每方独立 技 / 换人 / 共鸣 三态切换；
 * 技能 chip 显示「明/暗」分支（ADR-371：判定 = 快照 skills[].choices 非空，含特性授予）；
 * 换人候选 chip（存活且非当前出战）；共鸣仅在该方可释放时显示（resonance_uses_left>0 && cooldown<=0）。
 * 符合 L1-003（UI 仅渲染，回调由页面编排）、L2-005（const 优先）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, HarmonyCard, ConfirmModal, borderRadius } from '@loyshowdown/shared-ui';
import type { BattlePetView, BattleSideView, BattleSnapshot } from '../../wasm/battleCore';
import { PetBattleCard, SideMarkRow, RosterBar, labelOf, type I18nLabelEntry, type TurnEvent } from '../../pages/battleView';
import { groupLogByTurn, logLineView } from '../battle/EventLog';
// ADR-336：互搏页动效（2026-11-11 接入）——计划/映射/浮字与立绘舞台同源单点
import type { BattleMotionState } from '../battle/motion/useBattleMotion';
import type { FloatSpec } from '../battle/motion/battleMotionPlan';
import { BattleMotionStyle } from '../battle/motion/BattleMotionStyle';

/** 单方操作状态（页面层持有） */
export interface SideActionState {
  skillIdx: number;
  isSwitch: boolean;
  switchTarget: number;
  useResonance: boolean;
  /** 明暗分支（'light' | 'dark' | null，仅明暗技能） */
  skillChoice: 'light' | 'dark' | null;
}

/**
 * 有效能耗 = 引擎权威单点预览值（state JSON skills[].effective_cost；
 * wasm 侧经 SkillPhaseResolver::preview_effective_energy_cost 无副作用导出，
 * 聚合通道含特性 hooks/trait_buffs 标记族/覆写/印记/天气/costImmune 全量）。
 * 旧 wasm 产物缺省该字段时回退基础能耗（不再于 UI 侧重实现聚合——审计 P1：
 * 此前三处各算一套口径分裂）。
 */
export function computeEffectiveCost(_pet: BattlePetView, skill: BattlePetView['skills'][number]): number {
  return Math.max(0, skill.effective_cost ?? skill.energy_cost);
}

export const defaultSideAction = (): SideActionState => ({
  skillIdx: 0,
  isSwitch: false,
  switchTarget: 0,
  useResonance: false,
  skillChoice: null,
});

/** 单方操作面板 props */
export interface SideActionPanelProps {
  /** 展示用方名（已翻译，随语言切换） */
  sideLabel: string;
  /** 测试锚点键（'0' | '1'）：与展示文案解耦，i18n 后锚点仍稳定 */
  sideKey: string;
  accent: string;
  pet: BattlePetView | null;
  side: BattleSideView | undefined;
  state: SideActionState;
  /** 明/暗分支效果文本（会话W 2026-09-08 接 WASM 导出；缺省 null=旧产物，UI 兜底通用文案） */
  getChoiceDescription?: (name: string, choice: 'light' | 'dark') => string | null;
  /** 会话AV（P3）：该方阵容携带共鸣魔法（对齐 debug_battle_action_panel canUseResonance 的
   *  side.hasResonanceMagic——web WASM SideView 无此字段，由页面从队伍配置 magicId 推断传入） */
  hasResonanceMagic?: boolean;
  /** 会话AV（P3）：该方处于引擎暂停（skill_reselect/evolution 等待选择，对齐
   *  isAwaitingSkillReselection/isAwaitingResonancePause——暂停中禁止再切共鸣） */
  paused?: boolean;
  onChange: (patch: Partial<SideActionState>) => void;
}

/** 单方操作面板（技能/换人/共鸣） */
export function SideActionPanel({ sideLabel, sideKey, accent, pet, side, state, getChoiceDescription, hasResonanceMagic = true, paused = false, onChange }: SideActionPanelProps) {
  const { t } = useTranslation();
  /** 共鸣确认弹窗（ConfirmModal 替代 window.confirm；对齐 Flutter _showResonanceConfirmDialog） */
  const [resonanceConfirmOpen, setResonanceConfirmOpen] = useState(false);
  if (!pet || !side) return null;

  // 会话AV（P3）：门禁对齐 debug_battle_action_panel.dart:104-109——暂停态 + 携带共鸣 + 剩余>0 + 冷却<=0
  const canUseResonance = !paused && hasResonanceMagic && side.resonance_uses_left > 0 && side.resonance_cooldown <= 0;
  const aliveSwitchIndices = side.pets
    .map((p, i) => ({ p, i }))
    .filter(({ p, i }) => !p.fainted && i !== side.current_idx)
    .map(({ i }) => i);

  const actionTypeChip = (label: string, selected: boolean, onTap: () => void) => (
    <button
      onClick={onTap}
      style={{
        padding: '6px 10px',
        borderRadius: borderRadius.md,
        border: `1px solid ${selected ? accent : colors.border}`,
        background: selected ? tint(accent, 10) : colors.surfaceSecondary,
        color: selected ? accent : colors.textSecondary,
        fontWeight: selected ? 600 : 400,
        fontSize: 13,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );

  return (
    <div data-testid={`${sideKey}_panel`} style={{ marginTop: spacing.sm }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: 4 }}>{t('self_battle_panel_title', { side: sideLabel, pet: pet.name })}</div>
      {/* 操作类型切换 */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
        {actionTypeChip(t('self_battle_action_skill'), !state.isSwitch, () => onChange({ isSwitch: false, skillChoice: null }))}
        {actionTypeChip(t('self_battle_action_switch'), state.isSwitch, () => onChange({ isSwitch: true, skillChoice: null }))}
        {canUseResonance &&
          actionTypeChip(
            state.useResonance ? t('self_battle_resonance_on') : t('self_battle_resonance'),
            state.useResonance,
            () => {
              // 共鸣确认对话框（对齐 Flutter _showResonanceConfirmDialog）：关闭共鸣无需确认
              if (!state.useResonance) {
                setResonanceConfirmOpen(true);
                return;
              }
              onChange({ useResonance: !state.useResonance });
            },
          )}
      </div>

      {!state.isSwitch ? (
        /* 技能列表 */
        <div data-testid={`${sideKey}_skills`} style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {pet.skills.map((s, i) => {
            const selected = state.skillIdx === i;
            // ADR-371：明暗判定 = 快照 choices 非空（引擎两级判定：固有 + 特性授予；
            // 静态按名判定查不到授予场景，如长久保存制法的聚能暗分支）
            const choiceSkill = (s.choices?.length ?? 0) > 0;
            const choiceColor = state.skillChoice === 'dark' ? '#7C3AED' : '#D97706';
            // 技能禁用态（会话AV P3：有效耗能入合法集合，对齐 Flutter canUse=legalSkillIndices
            // （generateWithEffectiveCost）——能量与有效耗能比较，非基础耗能）
            const effCost = computeEffectiveCost(pet, s);
            const canUse = pet.energy >= effCost;
            // 「耗:x→y」显示（对齐 debug_battle_action_panel.dart:244-246 costText）
            const costText = effCost < s.energy_cost
              ? t('self_battle_skill_cost_drop', { power: s.power, from: s.energy_cost, to: effCost })
              : t('self_battle_skill_power_cost', { power: s.power, cost: s.energy_cost });
            return (
              <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <button
                  data-testid={`${sideKey}_skill_${i}`}
                  disabled={!canUse}
                  onClick={() => canUse && onChange({ skillIdx: i, skillChoice: null })}
                  style={{
                    padding: '6px 10px',
                    borderRadius: borderRadius.md,
                    border: `1.5px solid ${selected ? accent : colors.border}`,
                    background: selected ? tint(accent, 10) : colors.surfaceSecondary,
                    color: canUse ? colors.text : colors.textTertiary,
                    cursor: canUse ? 'pointer' : 'not-allowed',
                    fontSize: 12,
                    textAlign: 'left',
                    opacity: canUse ? 1 : 0.55,
                  }}
                >
                  <div style={{ fontWeight: selected ? 600 : 400 }}>{s.name}</div>
                  <div style={{ fontSize: 10, color: canUse ? colors.textTertiary : colors.textTertiary }}>
                    {costText}
                  </div>
                </button>
                {/* 明暗分支（仅明暗技能选中时显示；效果文本来自 WASM get_choice_description，
                    null 兜底通用文案，对齐 Flutter skill_choice_sheet。
                    ADR-371：优先快照描述（含特性授予文案），固有 WASM 查询仅兜底） */}
                {choiceSkill && selected && canUse && (
                  <div style={{ display: 'flex', gap: 4 }}>
                    {(['light', 'dark'] as const).map((c) => {
                      const desc =
                        (c === 'light' ? s.light_description : s.dark_description) ??
                        getChoiceDescription?.(s.name, c) ??
                        (c === 'light' ? t('self_battle_choice_light_desc') : t('self_battle_choice_dark_desc'));
                      return (
                        <button
                          key={c}
                          data-testid={`${sideKey}_choice_${c}`}
                          onClick={() => onChange({ skillChoice: c })}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'flex-start',
                            gap: 1,
                            padding: '2px 8px',
                            borderRadius: borderRadius.r6,
                            border: `1px solid ${state.skillChoice === c ? choiceColor : colors.border}`,
                            background: state.skillChoice === c ? tint(choiceColor, 15) : colors.surface,
                            color: state.skillChoice === c ? choiceColor : colors.textSecondary,
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <span>{c === 'light' ? t('self_battle_choice_light') : t('self_battle_choice_dark')}</span>
                          <span style={{ fontSize: 10, fontWeight: 400, lineHeight: 1.3, color: colors.textTertiary }}>
                            {desc}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        /* 换人候选 */
        <div data-testid={`${sideKey}_switch`} style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {aliveSwitchIndices.map((idx) => {
            const target = side.pets[idx];
            const selected = state.switchTarget === idx;
            return (
              <button
                key={idx}
                onClick={() => onChange({ switchTarget: idx })}
                style={{
                  padding: '6px 10px',
                  borderRadius: borderRadius.md,
                  border: `1.5px solid ${selected ? accent : colors.border}`,
                  background: selected ? tint(accent, 10) : colors.surfaceSecondary,
                  color: colors.text,
                  cursor: 'pointer',
                  fontSize: 12,
                }}
              >
                {t('self_battle_switch_target', { name: target.name, hp: target.hp, max: target.max_hp })}
              </button>
            );
          })}
          {aliveSwitchIndices.length === 0 && <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('self_battle_no_switch')}</span>}
        </div>
      )}

      {/* 共鸣确认弹窗（对齐 confirm_dialog.dart 形态：取消 + 确认主钮） */}
      <ConfirmModal
        open={resonanceConfirmOpen}
        title={t('self_combat_resonance_title')}
        message={t('self_combat_resonance_confirm')}
        confirmText={t('confirm')}
        cancelText={t('cancel')}
        onConfirm={() => {
          setResonanceConfirmOpen(false);
          onChange({ useResonance: true });
        }}
        onClose={() => setResonanceConfirmOpen(false)}
      />
    </div>
  );
}

/** 六维数值对比（可折叠，对齐 Flutter _buildStatsComparison_debuff*/
export function StatsComparison({ side0, side1, collapsed, onToggle }: { side0: BattleSideView | undefined; side1: BattleSideView | undefined; collapsed: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const pet0 = side0?.pets[side0.current_idx];
  const pet1 = side1?.pets[side1.current_idx];
  if (!pet0 || !pet1) return null;

  const statDefs: Array<{ label: string; get: (p: BattlePetView) => number }> = [
    { label: 'HP', get: (p) => p.max_hp },
    { label: t('self_battle_stat_attack'), get: (p) => p.stats.attack },
    { label: t('self_battle_stat_magic_attack'), get: (p) => p.stats.magic_attack },
    { label: t('self_battle_stat_defense'), get: (p) => p.stats.defense },
    { label: t('self_battle_stat_magic_defense'), get: (p) => p.stats.magic_defense },
    { label: t('self_battle_stat_speed'), get: (p) => p.stats.speed },
  ];

  return (
    <HarmonyCard style={{ marginBottom: spacing.md }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: collapsed ? 0 : 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{t('self_battle_stats_title')}</span>
        <button onClick={onToggle} style={{ border: 'none', background: 'none', color: colors.textTertiary, fontSize: 12, cursor: 'pointer' }}>
          {collapsed ? `${t('expand')} ▾` : `${t('collapse')} ▴`}
        </button>
      </div>
      {!collapsed && (
        <div data-testid="stats_compare">
          <div style={{ display: 'flex', marginBottom: 4 }}>
            <span style={{ flex: 1, textAlign: 'center', fontSize: 11, fontWeight: 600, color: colors.primary }}>{t('self_battle_team1')}</span>
            <span style={{ width: 40, textAlign: 'center', fontSize: 11, fontWeight: 600, color: colors.textTertiary }}>{t('self_battle_stats_type_header')}</span>
            <span style={{ flex: 1, textAlign: 'center', fontSize: 11, fontWeight: 600, color: colors.error }}>{t('self_battle_team2')}</span>
          </div>
          {statDefs.map((def) => {
            const v0 = def.get(pet0);
            const v1 = def.get(pet1);
            const higher0 = v0 > v1;
            const higher1 = v1 > v0;
            const hp0 = def.label === 'HP' ? pet0.hp : null;
            const hp1 = def.label === 'HP' ? pet1.hp : null;
            return (
              <div key={def.label} style={{ display: 'flex', padding: '2px 0' }}>
                <span style={{ flex: 1, textAlign: 'center', fontSize: 12, fontWeight: higher0 ? 700 : 400, color: higher0 ? colors.primary : colors.textSecondary }}>
                  {hp0 != null ? `${hp0}/${v0}` : v0}
                </span>
                <span style={{ width: 40, textAlign: 'center', fontSize: 11, color: colors.textTertiary }}>{def.label}</span>
                <span style={{ flex: 1, textAlign: 'center', fontSize: 12, fontWeight: higher1 ? 700 : 400, color: higher1 ? colors.error : colors.textSecondary }}>
                  {hp1 != null ? `${hp1}/${v1}` : v1}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </HarmonyCard>
  );
}

/** 效果总览（双方印记 + 当前精灵 Buff/Debuff chips，对齐 Flutter DebugBattleEffectsSummary） */
export function EffectsSummary({ side0, side1, markLabels }: { side0: BattleSideView | undefined; side1: BattleSideView | undefined; markLabels: Record<string, I18nLabelEntry> }) {
  const { t } = useTranslation();
  const chipsFor = (side: BattleSideView | undefined, label: string) => {
    if (!side) return null;
    const tags: Array<{ text: string; positive: boolean }> = [];
    const pushMark = (m: { type: string; stacks: number } | null) => {
      if (m) tags.push({ text: `${labelOf(markLabels, m.type)}${m.stacks}`, positive: true });
    };
    pushMark(side.pos_mark);
    (side.extra_pos_marks ?? []).forEach(pushMark);
    (side.extra_neg_marks ?? []).forEach((m) => tags.push({ text: `${labelOf(markLabels, m.type)}${m.stacks}`, positive: false }));
    const pet = side.pets[side.current_idx];
    for (const b of pet?.buffs ?? []) {
      // 永久极性条目加「（永久）」后缀（对齐 Flutter DebugBattleEffectsSummary permanentBuffs
      // 「${label}${stacks}（永久）」语义）。
      const suffix = b.polarity === 'permanent' ? t('self_battle_permanent_suffix') : '';
      tags.push({ text: `${b.key}×${b.stacks}${suffix}`, positive: b.polarity !== 'negative' });
    }
    // 会话W（2026-09-08）：WASM 已导出 permanent_buffs/permanent_debuffs/skill_overrides
    // 三 map，效果总览补永久条目与技能覆写标签（收口会话O 记录的契约缺口）。
    for (const b of pet?.permanent_buffs ?? []) {
      tags.push({ text: `${b.key}×${b.stacks}${t('self_battle_permanent_suffix')}`, positive: true });
    }
    for (const b of pet?.permanent_debuffs ?? []) {
      tags.push({ text: `${b.key}×${b.stacks}${t('self_battle_permanent_suffix')}`, positive: false });
    }
    for (const [skillName, ov] of Object.entries(pet?.skill_overrides ?? {})) {
      const parts: string[] = [];
      if (ov.power_delta !== 0) parts.push(t('self_battle_ov_power', { v: `${ov.power_delta > 0 ? '+' : ''}${ov.power_delta}` }));
      if (ov.cost_delta !== 0) parts.push(t('self_battle_ov_cost', { v: `${ov.cost_delta > 0 ? '+' : ''}${ov.cost_delta}` }));
      if (ov.hit_count_delta !== 0) parts.push(t('self_battle_ov_hits', { v: `${ov.hit_count_delta > 0 ? '+' : ''}${ov.hit_count_delta}` }));
      if (parts.length > 0) {
        tags.push({ text: `${skillName} ${parts.join(' ')}`, positive: ov.power_delta >= 0 });
      }
    }
    for (const st of pet?.status_effects ?? []) {
      tags.push({ text: st.type, positive: false });
    }
    if (pet && pet.moe_stacks > 0) tags.push({ text: t('self_battle_moe', { num: pet.moe_stacks }), positive: false });
    if (pet && pet.priority_delta !== 0) tags.push({ text: t('self_battle_priority', { v: `${pet.priority_delta > 0 ? '+' : ''}${pet.priority_delta}` }), positive: pet.priority_delta > 0 });

    return (
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: colors.textTertiary, marginBottom: 4 }}>{label}</div>
        {tags.length === 0 ? (
          <span style={{ fontSize: 12, color: colors.textTertiary }}>{t('self_battle_no_effects')}</span>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {tags.map((t2, i) => (
              <span
                key={i}
                data-testid="effect_chip"
                style={{
                  fontSize: 10,
                  color: t2.positive ? colors.success : colors.error,
                  background: t2.positive ? tint(colors.success, 12) : tint(colors.error, 10),
                  borderRadius: borderRadius.r6,
                  padding: '1px 6px',
                }}
              >
                {t2.text}
              </span>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <HarmonyCard style={{ marginBottom: spacing.md }}>
      <div data-testid="effects_summary" style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: 8 }}>{t('self_battle_effects_title')}</div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        {chipsFor(side0, t('self_battle_team1'))}
        <div style={{ width: 1, height: 48, background: colors.border, flexShrink: 0 }} />
        {chipsFor(side1, t('self_battle_team2'))}
      </div>
    </HarmonyCard>
  );
}

/** 长按判定时长（对齐 Flutter GestureDetector onLongPress ≈500ms） */
const LONG_PRESS_MS = 500;

/** 回合折叠日志（对齐 Flutter DebugBattleTurnReportPanel _TurnExpansionTile：
 *  按回合分块折叠 + 事件行着色 + 缩进；长按事件行进入选择模式（会话O 2026-09-08）） */
export function TurnLog({
  log,
  collapsed,
  onToggle,
  selectMode,
  selected,
  onToggleSelect,
  onEnterSelectMode,
}: {
  log: string[];
  collapsed: boolean;
  onToggle: () => void;
  selectMode: boolean;
  selected: Set<number>;
  onToggleSelect: (index: number) => void;
  /** 长按事件行进入选择模式（对齐 Flutter 长按进入多选；显式按钮保留为 Web 平 affordance） */
  onEnterSelectMode?: () => void;
}) {
  const { t } = useTranslation();
  /** 展开的回合块 key（缺省展开最新回合；null 段 key 为 'pre'） */
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);

  // 分组只依赖 log（L1-011）：页面每回合整帧重渲染时不再全量正则重分组
  const groups = useMemo(() => groupLogByTurn(log), [log]);

  // 新回合到来时默认展开最新回合（折叠更早回合；选择模式下不改变展开集避免干扰多选）
  useEffect(() => {
    if (selectMode) return;
    const last = groups[groups.length - 1];
    if (!last) return;
    const key = last.turn == null ? 'pre' : `t${last.turn}`;
    setExpanded((prev) => {
      if (prev.has(key) && prev.size === 1) return prev;
      return new Set([key]);
    });
    // groups 由 log 派生，log 引用变化即新回合
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log, selectMode]);

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    };
  }, []);

  const startLongPress = () => {
    if (selectMode) return;
    longPressFiredRef.current = false;
    longPressTimerRef.current = setTimeout(() => {
      longPressFiredRef.current = true;
      onEnterSelectMode?.();
    }, LONG_PRESS_MS);
  };
  const cancelLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };
  /** 点击事件行：长按刚触发过则吞掉本次 click（防止进入选择模式的同时切换选中） */
  const handleLineClick = (index: number) => {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    if (selectMode) onToggleSelect(index);
  };

  const toggleGroup = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderLine = (line: string, index: number) => {
    const view = logLineView(line);
    const isSel = selected.has(index);
    return (
      <div
        key={index}
        data-testid="self_log_line"
        onPointerDown={startLongPress}
        onPointerUp={cancelLongPress}
        onPointerLeave={cancelLongPress}
        onContextMenu={(e) => selectMode && e.preventDefault()}
        onClick={() => handleLineClick(index)}
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: 6,
          fontSize: view.isHeader ? 12 : 12,
          fontWeight: view.bold ? 600 : 400,
          color: view.color,
          padding: '2px 4px',
          paddingLeft: 4 + view.indent * 12,
          lineHeight: 1.5,
          whiteSpace: 'pre-wrap',
          cursor: selectMode ? 'pointer' : 'default',
          background: isSel ? `${colors.primary}1f` : 'transparent',
          borderRadius: borderRadius.sm,
          userSelect: 'none',
        }}
      >
        {selectMode && (
          <span style={{ marginRight: 4, color: isSel ? colors.primary : colors.textTertiary, fontSize: 11 }}>
            {isSel ? '◉' : '○'}
          </span>
        )}
        <span style={{ flex: 1 }}>{line}</span>
      </div>
    );
  };

  return (
    <HarmonyCard>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: collapsed ? 0 : 8 }}>
        <span data-testid="self_log_title" style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{t('self_battle_log_title')}</span>
        <button onClick={onToggle} style={{ border: 'none', background: 'none', color: colors.textTertiary, fontSize: 12, cursor: 'pointer' }}>
          {collapsed ? `${t('expand')} ▾` : `${t('collapse')} ▴`}
        </button>
      </div>
      {!collapsed && (
        <div data-testid="self_log" style={{ maxHeight: 320, overflowY: 'auto', padding: 4 }}>
          {log.length === 0 && <div style={{ fontSize: 13, color: colors.textTertiary }}>{t('self_battle_log_empty')}</div>}
          {groups.map((g) => {
            const key = g.turn == null ? 'pre' : `t${g.turn}`;
            const isOpen = expanded.has(key) || selectMode;
            return (
              <div key={key} data-testid={`self_log_turn_${g.turn ?? 'pre'}`} style={{ marginBottom: 6, border: `1px solid ${colors.border}`, borderRadius: borderRadius.r10, overflow: 'hidden' }}>
                {/* 回合标题（对齐 Flutter 「回合 N」加粗标题 + 「事件 X 条 | 日志 Y 条」副标题；
                    Web 引擎只导出文本日志，不编造事件计数，副标题仅日志行数） */}
                <button
                  onClick={() => toggleGroup(key)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '6px 10px',
                    border: 'none',
                    background: colors.surfaceSecondary,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>
                    {g.turn == null ? t('self_battle_log_pre') : t('self_battle_turn_n', { num: g.turn })}
                    <span style={{ fontSize: 11, fontWeight: 400, color: colors.textTertiary, marginLeft: 8 }}>{t('self_battle_log_count', { num: g.lines.length })}</span>
                  </span>
                  <span style={{ fontSize: 11, color: colors.textTertiary }}>{isOpen ? '▴' : '▾'}</span>
                </button>
                {isOpen && <div style={{ padding: '2px 6px 6px' }}>{g.lines.map(({ line, index }) => renderLine(line, index))}</div>}
              </div>
            );
          })}
        </div>
      )}
    </HarmonyCard>
  );
}

/** 对战阶段 props */
export interface BattlePhaseProps {
  snapshot: BattleSnapshot;
  side0: BattleSideView | undefined;
  side1: BattleSideView | undefined;
  pet0: BattlePetView | null;
  pet1: BattlePetView | null;
  finished: boolean;
  winner: number | null;
  statsCollapsed: boolean;
  logCollapsed: boolean;
  onToggleStats: () => void;
  onToggleLog: () => void;
  sideAction0: SideActionState;
  sideAction1: SideActionState;
  /** 明/暗分支效果文本（会话W 2026-09-08 接 WASM 导出，可选兼容旧调用方） */
  getChoiceDescription?: (name: string, choice: 'light' | 'dark') => string | null;
  onChangeAction0: (patch: Partial<SideActionState>) => void;
  onChangeAction1: (patch: Partial<SideActionState>) => void;
  onExecuteTurn: () => void;
  onReset: () => void;
  /** 共鸣确认分步（对齐 Dart pauseAfterResonance toggle）：任一方武装共鸣提交时
   * 顶层带 pause_after_resonance，引擎 2.1 共鸣生效后暂停供查看效果/重选技能 */
  resonancePauseConfirm: boolean;
  onToggleResonancePauseConfirm: () => void;
  onExport: () => void;
  onEnterReplay: () => void;
  onBugReport: () => void;
  /** 打开完整战报（结构化分阶段回合动态弹窗，数据由页面 turnLog 提供；缺省不渲染入口） */
  onOpenFullLog?: () => void;
  markLabels: Record<string, I18nLabelEntry>;
  /** AI 军师建议（队伍1 = side 0）：建议文本 / 分析中…/ 请求回调
   *  ⚠ 入口可见性由 `showAdvisor` 决定：仅战斗助手模拟（`?assistant=1`）为 true；
   *  左右互搏本体属「对战进行中的界面」，不得出现 AI 建议入口（CORR-BATTLE-006）。 */
  adviceText: string | null;
  isAnalyzingAdvice: boolean;
  onRequestAdvice: () => void;
  /** 是否展示 AI 建议入口与建议横幅（= 战斗助手模拟模式） */
  showAdvisor: boolean;
  /** 本回合关键事件（强制换人/首领化阵亡，父页从引擎新增日志解析） */
  turnEvents: TurnEvent[];
  /** 回合日志选择模式（多选导出，对齐 Flutter 日志长按多选） */
  logSelectMode: boolean;
  logSelected: Set<number>;
  onToggleLogSelectMode: () => void;
  onToggleLogSelect: (index: number) => void;
  /** 长按事件行进入选择模式（对齐 Flutter 长按进入多选） */
  onEnterLogSelectMode?: () => void;
  /** 回放模式（隐藏操作面板，对齐 Flutter 回放时无操作区） */
  replayMode?: boolean;
  /** 会话AV（P3）：双方共鸣门禁补充（对齐 debug_battle_action_panel canUseResonance 的
   *  hasResonanceMagic/暂停态两条件；缺省 true/false 保持原行为） */
  hasResonance0?: boolean;
  hasResonance1?: boolean;
  paused0?: boolean;
  paused1?: boolean;
  /** 动效状态（ADR-336 · 2026-11-11）：页面用 useBattleMotion 产出后透传；
   *  side0 = my / side1 = opp；缺省 = 完全静态（旧调用方零影响）。 */
  motion?: BattleMotionState | null;
}

/** 对战阶段主组件 */
export function BattlePhase(p: BattlePhaseProps) {
  const { t } = useTranslation();
  const { snapshot, side0, side1, pet0, pet1 } = p;
  const isReplaying = false;
  // 动效（ADR-336/373）：side0 = my / side1 = opp；同侧收敛由调度器完成（新动作覆盖旧动作）。
  const motion = p.motion ?? null;
  const myUnit = motion?.activeUnits.find((u) => u.side === 'my') ?? null;
  const oppUnit = motion?.activeUnits.find((u) => u.side === 'opp') ?? null;
  const myFlashSpec = motion?.activeFlashes.find((f) => f.side === 'my') ?? null;
  const oppFlashSpec = motion?.activeFlashes.find((f) => f.side === 'opp') ?? null;
  const myAction = myUnit?.action ?? null;
  const oppAction = oppUnit?.action ?? null;
  const myFlash = myFlashSpec?.tier ?? null;
  const oppFlash = oppFlashSpec?.tier ?? null;
  const floatsOf = (side: 'my' | 'opp'): FloatSpec[] => (motion?.activeFloats ?? []).filter((f) => f.side === side);
  return (
    <div>
      {/* 动效 keyframes 共享注入（卡片形态页面无 BattleStage，须自行挂载；id 幂等） */}
      <BattleMotionStyle />
      {/* 顶栏操作（AI 军师[仅战斗助手]/导出/回放/重置/Bug） */}
      <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.md, alignItems: 'center' }}>
        {p.showAdvisor && (
          <button
            data-testid="advice_btn"
            onClick={p.onRequestAdvice}
            disabled={p.isAnalyzingAdvice || p.finished}
            style={{ ...barBtn(), background: tint(colors.primary, 10), border: `1px solid ${tint(colors.primary, 40)}`, color: colors.primary, fontWeight: 600 }}
          >
            {p.isAnalyzingAdvice ? t('self_battle_ai_analyzing') : t('self_battle_ai_advisor')}
          </button>
        )}
        <button data-testid="export_btn" onClick={p.onExport} style={barBtn()}>
          {t('self_battle_export')}
          {p.logSelected.size > 0 && (
            <span
              style={{
                display: 'inline-flex',
                minWidth: 16,
                height: 16,
                borderRadius: borderRadius.md,
                background: colors.primary,
                color: '#fff',
                fontSize: 10,
                fontWeight: 700,
                alignItems: 'center',
                justifyContent: 'center',
                padding: '0 4px',
                marginLeft: 4,
              }}
            >
              {p.logSelected.size}
            </span>
          )}
        </button>
        {!p.finished && (
          <button data-testid="replay_btn" onClick={p.onEnterReplay} style={barBtn()}>{t('self_battle_replay')}</button>
        )}
        {p.onOpenFullLog && (
          <button data-testid="full_log_btn" onClick={p.onOpenFullLog} style={barBtn()}>{t('online_battle_log_title')}</button>
        )}
        <button
          data-testid="log_select_btn"
          onClick={p.onToggleLogSelectMode}
          style={{
            ...barBtn(),
            border: `1px solid ${p.logSelectMode ? colors.primary : colors.borderStrong}`,
            color: p.logSelectMode ? colors.primary : colors.text,
            fontWeight: p.logSelectMode ? 600 : 400,
            background: p.logSelectMode ? tint(colors.primary, 8) : colors.surface,
          }}
        >
          {p.logSelectMode ? t('self_battle_log_select_done') : t('self_battle_log_select')}
        </button>
        <button data-testid="self_reset" onClick={p.onReset} style={barBtn()}>{t('self_battle_reset')}</button>
        <button data-testid="bug_btn" onClick={p.onBugReport} style={barBtn()}>{t('self_battle_bug_report')}</button>
      </div>

      {/* AI 军师建议横幅（仅战斗助手模拟；左右互搏本体不展示，CORR-BATTLE-006） */}
      {p.showAdvisor && p.adviceText && (
        <div
          data-testid="advice_banner"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            marginBottom: spacing.md,
            padding: '8px 12px',
            borderRadius: borderRadius.r10,
            background: `${colors.primary}14`,
            border: `1px solid ${colors.primary}40`,
          }}
        >
          <span style={{ fontSize: 15, color: colors.primary }}>💡</span>
          <span style={{ fontSize: 13, color: colors.primary, lineHeight: 1.6 }}>{p.adviceText}</span>
        </div>
      )}

      {/* 回合/天气/主场/命格信息（对齐 Flutter _buildTurnInfo） */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', background: colors.surfaceSecondary, borderRadius: borderRadius.md, padding: '8px 12px', marginBottom: spacing.md }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: colors.text }}>{t('self_battle_turn_n', { num: snapshot.turn })}{isReplaying ? t('self_battle_replaying_suffix') : ''}</span>
        <span style={{ fontSize: 13, color: colors.textSecondary }}>
          {t('self_battle_weather_label', { weather: weatherLabel(t, snapshot.weather) })}{snapshot.weather_turns > 0 ? `(${snapshot.weather_turns})` : ''}
        </span>
        <span style={{ fontSize: 11, fontWeight: 600, color: colors.primary, background: tint(colors.primary, 10), borderRadius: borderRadius.sm, padding: '2px 6px' }}>
          {t('self_battle_home_label', { side: snapshot.home_side_idx == null ? t('self_battle_home_unset') : snapshot.home_side_idx === 0 ? t('self_battle_team1') : t('self_battle_team2') })}
        </span>
        <span style={{ fontSize: 13, color: colors.textSecondary }}>{t('self_battle_lives_line', { l1: side0?.lives ?? 0, l2: side1?.lives ?? 0 })}</span>
      </div>

      {/* 回合关键事件横幅（强制换人/首领化/阵亡；会话O 接共享结构化渲染：
          事件行经 logLineView 着色（引擎文本行通道，与 battleEventView 协议通道语义一致），
          不再是纯警告色原文平铺） */}
      {p.turnEvents.length > 0 && (
        <div
          data-testid="turn_events"
          style={{
            marginBottom: spacing.md,
            padding: '8px 12px',
            borderRadius: borderRadius.r10,
            background: colors.surfaceSecondary,
            border: `1px solid ${colors.borderStrong}`,
          }}
        >
          {p.turnEvents.map((e, i) => {
            const view = logLineView(e.text);
            return (
              <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12, lineHeight: 1.6 }}>
                <span style={{ fontSize: 13 }}>{e.kind === 'evolution' ? '🧬' : e.kind === 'faint' ? '💀' : '🔄'}</span>
                <span style={{ color: view.color, fontWeight: view.bold ? 600 : 400, whiteSpace: 'pre-wrap' }}>{e.text}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* 胜负横幅 */}
      {p.finished && (
        <HarmonyCard style={{ marginBottom: spacing.md, borderColor: p.winner === 0 ? colors.success : colors.error }}>
          <div data-testid="self_result" style={{ fontSize: 16, fontWeight: 600, color: p.winner === 0 ? colors.success : colors.error, textAlign: 'center' }}>
            {p.winner === 0 ? t('self_battle_result_winner', { side: t('self_battle_team1') }) : p.winner === 1 ? t('self_battle_result_winner', { side: t('self_battle_team2') }) : t('self_battle_result_unknown')}
          </div>
        </HarmonyCard>
      )}

      {/* 对战区：双方当前出战阵容（含动效浮字层：与横幅同刻、按拍显示） */}
      <div style={{ position: 'relative', display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto minmax(0,1fr)', gap: spacing.md, marginBottom: spacing.md }}>
        <div>
          <div data-testid="self_side0" style={{ fontSize: 12, fontWeight: 600, color: colors.primary, marginBottom: 4 }}>
            {t('self_battle_side_lives', { side: t('self_battle_team1'), lives: side0?.lives ?? 0 })}
          </div>
          {side0 && <SideMarkRow side={side0} sideLabel="self0" />}
          {pet0 ? <PetBattleCard pet={pet0} sideLabel={t('self_battle_team1')} accent={colors.primary} homeBadge={snapshot.home_side_idx === 0} motionAction={myAction} motionActionOrder={myUnit?.order} motionActionDurationMs={myUnit?.durationMs} motionSlowAtMs={myUnit?.slowAtMs} motionSlowFactor={myUnit?.slowFactor} motionFlash={myFlash} motionFlashOrder={myFlashSpec?.order} motionFlashDurationMs={motion?.flashDurationMs} motionFloats={floatsOf('my')} motionFloatDurationMs={motion?.floatDurationMs} facing="left" /> : <div style={{ fontSize: 13, color: colors.textTertiary }}>{t('self_battle_no_active_pet', { side: t('self_battle_team1') })}</div>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <span style={{ fontSize: 16, fontWeight: 700, color: colors.textTertiary }}>VS</span>
        </div>
        <div>
          <div data-testid="self_side1" style={{ fontSize: 12, fontWeight: 600, color: colors.error, marginBottom: 4 }}>
            {t('self_battle_side_lives', { side: t('self_battle_team2'), lives: side1?.lives ?? 0 })}
          </div>
          {side1 && <SideMarkRow side={side1} sideLabel="self1" />}
          {pet1 ? <PetBattleCard pet={pet1} sideLabel={t('self_battle_team2')} accent={colors.error} homeBadge={snapshot.home_side_idx === 1} motionAction={oppAction} motionActionOrder={oppUnit?.order} motionActionDurationMs={oppUnit?.durationMs} motionSlowAtMs={oppUnit?.slowAtMs} motionSlowFactor={oppUnit?.slowFactor} motionFlash={oppFlash} motionFlashOrder={oppFlashSpec?.order} motionFlashDurationMs={motion?.flashDurationMs} motionFloats={floatsOf('opp')} motionFloatDurationMs={motion?.floatDurationMs} facing="right" /> : <div style={{ fontSize: 13, color: colors.textTertiary }}>{t('self_battle_no_active_pet', { side: t('self_battle_team2') })}</div>}
        </div>
      </div>

      {/* 场上阵容紧凑栏 */}
      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: colors.text, marginBottom: spacing.sm }}>{t('self_battle_roster_title')}</div>
        <div style={{ fontSize: 12, color: colors.primary, fontWeight: 600, marginBottom: 4 }}>{t('self_battle_team1')}</div>
        {side0 && <RosterBar side={side0} sideLabel="self0" accent={colors.primary} />}
        <div style={{ fontSize: 12, color: colors.error, fontWeight: 600, marginTop: spacing.sm, marginBottom: 4 }}>{t('self_battle_team2')}</div>
        {side1 && <RosterBar side={side1} sideLabel="self1" accent={colors.error} />}
      </HarmonyCard>

      {/* 六维对比 */}
      <StatsComparison side0={side0} side1={side1} collapsed={p.statsCollapsed} onToggle={p.onToggleStats} />

      {/* 效果总览 */}
      <EffectsSummary side0={side0} side1={side1} markLabels={p.markLabels} />

      {/* 双方操作面板（回放模式隐藏，对齐 FlutterSpacing*/}
      {!p.finished && !p.replayMode && (
        <HarmonyCard style={{ marginBottom: spacing.md }}>
          <SideActionPanel
            sideLabel={t('self_battle_team1')}
            sideKey="0"
            accent={colors.primary}
            pet={pet0}
            side={side0}
            state={p.sideAction0}
            getChoiceDescription={p.getChoiceDescription}
            hasResonanceMagic={p.hasResonance0}
            paused={p.paused0}
            onChange={p.onChangeAction0}
          />
          <div style={{ height: 12 }} />
          <SideActionPanel
            sideLabel={t('self_battle_team2')}
            sideKey="1"
            accent={colors.error}
            pet={pet1}
            side={side1}
            state={p.sideAction1}
            getChoiceDescription={p.getChoiceDescription}
            hasResonanceMagic={p.hasResonance1}
            paused={p.paused1}
            onChange={p.onChangeAction1}
          />
          {/* 执行回合 */}
          <label
            data-testid="self_resonance_pause_confirm"
            style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: spacing.md, fontSize: 12, color: colors.textSecondary, cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={p.resonancePauseConfirm}
              onChange={p.onToggleResonancePauseConfirm}
            />
            {t('battle_resonance_pause_confirm')}
          </label>
          <button data-testid="self_run_turn" onClick={p.onExecuteTurn} style={{ width: '100%', marginTop: spacing.md, padding: '14px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 16, fontWeight: 600, cursor: 'pointer' }}>
            {t('self_battle_execute')}
          </button>
        </HarmonyCard>
      )}

      {/* 回合日志 */}
      <TurnLog
        log={snapshot.log}
        collapsed={p.logCollapsed}
        onToggle={p.onToggleLog}
        selectMode={p.logSelectMode}
        selected={p.logSelected}
        onToggleSelect={p.onToggleLogSelect}
        onEnterSelectMode={p.onEnterLogSelectMode}
      />
    </div>
  );
}

function barBtn(): React.CSSProperties {
  return {
    padding: '6px 12px',
    borderRadius: borderRadius.md,
    border: `1px solid ${colors.borderStrong}`,
    background: colors.surface,
    color: colors.text,
    cursor: 'pointer',
    fontSize: 12,
  };
}

/** 天气标签（i18n；键 self_battle_weather_*，未知天气回落原始标识） */
function weatherLabel(t: (key: string) => string, w: string): string {
  const map: Record<string, string> = {
    none: 'self_battle_weather_none',
    snow: 'self_battle_weather_snow',
    sandstorm: 'self_battle_weather_sandstorm',
    rain: 'self_battle_weather_rain',
    thunder: 'self_battle_weather_thunder',
  };
  return map[w] ? t(map[w]) : w;
}

/** 空槽头像（未选中双方精灵，无法计算引爆6 槽占位） */
export function EmptySlot({ index }: { index: number }) {
  return (
    <div style={{ width: 64, padding: 6, borderRadius: borderRadius.r10, border: `1px dashed ${colors.border}`, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: colors.textTertiary, fontSize: 12 }}>
      {index + 1}
    </div>
  );
}
