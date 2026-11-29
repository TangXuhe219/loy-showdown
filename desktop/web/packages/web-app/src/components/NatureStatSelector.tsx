/**
 * 性格加减属性选择器（共享组件；对齐 Flutter team_member_editor _buildNatureSelector，#20 形态）。
 *
 * 形态：性格名 chip（仅展示）+ 加/减属性两个 PopupMenu（6 属性）+ 加减冲突自动换算。
 * TeamEdit/PetBuildEdit 两页同源消费（PetBuildEdit 内联副本已迁出，BB 甩尾）。
 * onChange 契约：(nature, ctx:{changedPlus}) —— 调用方依赖 changedPlus 驱动
 * 「加生命→IV autofill」（X#20 行为保持现状，由页面侧实现，组件不掺和）。
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, tint, borderRadius } from '@loyshowdown/shared-ui';
import { NATURE_ID_TO_NAME, NATURE_ID_TO_MODIFIER } from '../core/lineupCodeCore';
import { natureToStats as natureToStatsPure } from '../core/natureLookup';

/** 加减属性 PopupMenu 选项顺序（对齐 Flutter _allStatTypes） */
export const NATURE_STAT_ORDER = ['hp', 'attack', 'magicAttack', 'defense', 'magicDefense', 'speed'] as const;
export type NatureStat = (typeof NATURE_STAT_ORDER)[number];

/** NatureStat → locale 键尾缀（复用 pet_build_edit_stat_* 六维键） */
export const NATURE_STAT_LABEL_KEY: Record<NatureStat, string> = {
  hp: 'hp', attack: 'attack', magicAttack: 'magic_attack', defense: 'defense', magicDefense: 'magic_defense', speed: 'speed',
};

/** 性格完整名（"胆小 速度+ 物攻-"）→ [加属性, 减属性]；无性格/解析失败 → null（前缀反查，标签文本不参与）。
 *  实现已下沉纯函数模块 `core/natureLookup`（数据层可复用/可单测，2026-11-06），此处再导出保持调用方不变。 */
export function natureToStats(nature: string | null | undefined): [NatureStat, NatureStat] | null {
  return natureToStatsPure(nature) as [NatureStat, NatureStat] | null;
}

/** 加属性冲突时的相对减属性（对齐 Flutter _inferOppositeDecrease；IV 仅在选择那一刻读取） */
function inferOppositeDecrease(plus: NatureStat, ivs: Record<string, number | undefined>): NatureStat {
  switch (plus) {
    case 'attack': return 'magicAttack';
    case 'magicAttack': return 'attack';
    case 'defense': return 'magicAttack';
    case 'magicDefense': return 'attack';
    case 'speed':
    case 'hp':
      // IV 依赖：已选物攻 → 减魔攻；否则（含已选魔攻）减物攻
      return (ivs.attack ?? 0) > 0 ? 'magicAttack' : 'attack';
  }
}

/** 减属性冲突时的相对加属性（对齐 Flutter _inferOppositeIncrease） */
function inferOppositeIncrease(minus: NatureStat): NatureStat {
  switch (minus) {
    case 'attack': return 'magicAttack';
    case 'magicAttack': return 'attack';
    case 'defense': return 'magicAttack';
    case 'magicDefense': return 'attack';
    case 'speed': return 'hp';
    case 'hp': return 'speed';
  }
}

/** 加减属性弹出按钮（当前项以色点标记，不用对勾；对齐 Flutter _buildStatPopupButton）。
 *  `noneLabel` 存在时额外渲染「不限」项（PVE 目标性格减项可选）。 */
export function NatureStatPopupButton({
  label,
  color,
  currentStat,
  testId,
  onSelect,
  noneLabel,
  onSelectNone,
}: {
  label: string;
  color: string;
  currentStat: NatureStat;
  testId: string;
  onSelect: (s: NatureStat) => void;
  noneLabel?: string;
  onSelectNone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  return (
    <span style={{ position: 'relative', display: 'inline-block' }}>
      <button
        data-testid={testId}
        onClick={() => setOpen((v) => !v)}
        style={{ padding: '4px 10px', borderRadius: borderRadius.md, border: `1.5px solid ${color}`, background: tint(color, 15), color, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
      >
        {label} ▾
      </button>
      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 60 }} onClick={() => setOpen(false)} />
          <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, zIndex: 61, background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 10, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', overflow: 'hidden', whiteSpace: 'nowrap' }}> {/* @theme-fixed: 浮层投影（固定深度，不随主题） */}
            {noneLabel != null && (
              <div
                role="button"
                tabIndex={0}
                onClick={() => { setOpen(false); onSelectNone?.(); }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(false); onSelectNone?.(); } }}
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', fontSize: 12, color: colors.textSecondary, cursor: 'pointer', borderBottom: `1px solid ${colors.border}` }}
              >
                <span style={{ width: 8, flexShrink: 0 }} />
                {noneLabel}
              </div>
            )}
            {NATURE_STAT_ORDER.map((s) => {
              const isCurrent = s === currentStat;
              return (
                <div
                  key={s}
                  role="button"
                  tabIndex={0}
                  onClick={() => { setOpen(false); onSelect(s); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(false); onSelect(s); } }}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', fontSize: 12, color: isCurrent ? color : colors.text, fontWeight: isCurrent ? 600 : 400, cursor: 'pointer' }}
                >
                  {isCurrent ? <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flexShrink: 0 }} /> : <span style={{ width: 8, flexShrink: 0 }} />}
                  {t(`pet_build_edit_stat_${NATURE_STAT_LABEL_KEY[s]}`)}
                </div>
              );
            })}
          </div>
        </>
      )}
    </span>
  );
}

export interface NatureStatSelectorProps {
  /** 性格完整名（"胆小 速度+ 物攻-"）；null/空 = 未选择 */
  value: string | null | undefined;
  /** 当前个体值（仅冲突换算那一刻读取，对齐 Flutter _inferOppositeDecrease 的 IV 依赖分支） */
  ivs?: Record<string, number | undefined>;
  /** 性格变化回调：完整名 + 变更方向（调用方按 changedPlus 驱动加生命 IV autofill） */
  onChange: (nature: string, ctx: { changedPlus: boolean }) => void;
  /** 未选择时 chip 文案 */
  notSelectedText: string;
  /** 无加减属性时「加」按钮占位文案 */
  plusText: string;
  /** 无加减属性时「减」按钮占位文案 */
  minusText: string;
}

/** 加生命性格（沉默/忧郁/平和/粗心/踏实：生命+、速度-，选中后由调用方自动填充 HP/物防/魔防个体值；
 *  TeamEdit / 伤害计算器两页同源消费，原 TeamEditPage 内联副本迁出） */
export function isHpBoostingNature(nature: string): boolean {
  const prefix = nature.trim().split(' ')[0] ?? '';
  return ['沉默', '忧郁', '平和', '粗心', '踏实'].includes(prefix);
}

/** 性格加减属性选择器（性格名 chip + 加/减属性 PopupMenu；对齐 Flutter team_member_editor） */
export function NatureStatSelector({ value, ivs, onChange, notSelectedText, plusText, minusText }: NatureStatSelectorProps) {
  const { t } = useTranslation();
  const natureStats = natureToStats(value);
  const statLabel = (s: NatureStat) => t(`pet_build_edit_stat_${NATURE_STAT_LABEL_KEY[s]}`);

  const handleStatChange = (isPlus: boolean, picked: NatureStat) => {
    const cur = natureStats;
    let plus: NatureStat;
    let minus: NatureStat;
    if (isPlus) {
      plus = picked;
      minus = cur?.[1] != null && cur[1] !== picked ? cur[1] : inferOppositeDecrease(picked, ivs ?? {});
    } else {
      minus = picked;
      plus = cur?.[0] != null && cur[0] !== picked ? cur[0] : inferOppositeIncrease(picked);
    }
    // [加属性, 减属性] → 性格完整名（前缀取 NATURE_ID_TO_NAME 功能表；后缀仅展示可本地化）
    const idStr = Object.entries(NATURE_ID_TO_MODIFIER).find(([, v]) => v[0] === plus && v[1] === minus)?.[0];
    const name = idStr != null ? NATURE_ID_TO_NAME[Number(idStr)] : undefined;
    if (name) onChange(`${name} ${statLabel(plus)}+ ${statLabel(minus)}-`, { changedPlus: isPlus });
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span data-testid="nature_name_chip" style={{ padding: '6px 12px', borderRadius: borderRadius.md, background: colors.surfaceSecondaryStrong, fontWeight: 600, fontSize: 12, color: colors.text }}>
        {(value ?? '').split(' ')[0] || notSelectedText}
      </span>
      <NatureStatPopupButton
        testId="nature_plus_stat"
        label={natureStats ? t('nature_stat_plus_label', { stat: statLabel(natureStats[0]) }) : plusText}
        color={colors.success}
        currentStat={natureStats ? natureStats[0] : 'hp'}
        onSelect={(s) => handleStatChange(true, s)}
      />
      <NatureStatPopupButton
        testId="nature_minus_stat"
        label={natureStats ? t('nature_stat_minus_label', { stat: statLabel(natureStats[1]) }) : minusText}
        color={colors.error}
        currentStat={natureStats ? natureStats[1] : 'hp'}
        onSelect={(s) => handleStatChange(false, s)}
      />
    </div>
  );
}
