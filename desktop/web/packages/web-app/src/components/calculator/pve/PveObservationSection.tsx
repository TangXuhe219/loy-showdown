/**
 * PVE 第四步：实测观测录入（2026-11-05 重做 · 回合制）。
 *
 * 用户口径：
 * - 「我觉得还是按照回合来记录观测合理一点，不然野怪使用防御没法记录，会有误差」
 *   → 逐回合录入：每回合 = 我方出手（技能+伤害）/ 野怪出手（技能+伤害，
 *     防御等状态技也可记录）/ 本回合是否有状态变化 / 结算后野怪剩余血量%；
 * - 「观测应该改成加一回合这样记录」→「+ 加一回合」按钮；
 * - 「剩余的野怪的血量应该是百分比」→ 血量按血条整数百分比录入，
 *   与截至该回合的累计实际伤害配对送 Rust 引擎（wild_hp_percent 容差核对）；
 * - 勾选「状态变化」的回合：双方伤害观测排除出推算（显式排除而非静默污染，
 *   血量%证据仍采用）。状态技效果通常持续数回合，受影响的后续回合也要勾选。
 */
import { useTranslation } from 'react-i18next';
import { Dropdown, colors, spacing, typography, battleState, borderRadius } from '@loyshowdown/shared-ui';
import type { SkillEntry } from '../../../data/skillCatalog';
import { NumberInput } from '../NumberInput';
import {
  emptyRoundRow,
  isAttackSkill,
  type PveFirstMover,
  type PveRoundRow,
} from './pveModel';

const INPUT: React.CSSProperties = {
  padding: '4px 8px',
  borderRadius: borderRadius.r6,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  color: colors.text,
  fontSize: 12,
};
const LABEL: React.CSSProperties = { fontSize: 12, color: colors.textSecondary };

export interface PveObservationSectionProps {
  rounds: PveRoundRow[];
  onRoundsChange: (rounds: PveRoundRow[]) => void;
  firstMover: PveFirstMover;
  onFirstMoverChange: (v: PveFirstMover) => void;
  /** 我方配置技能全集（含状态技） */
  mySkills: SkillEntry[];
  /** 野怪技能全集（含防御/状态技） */
  wildSkills: SkillEntry[];
  disabled: boolean;
}

/** 技能选择（共享 Dropdown 自绘 listbox；攻击技标威力，状态技标类别） */
function skillSelect(
  value: number | null,
  skills: SkillEntry[],
  onChange: (v: number | null) => void,
  ariaLabel: string,
  placeholder: string,
  placeholderAll: string,
  disabled: boolean,
  /** 已用过的技能 id（按出现顺序）：置顶显示，省得每次重搜 */
  usedIds: number[] = [],
) {
  const options = [
    { value: '', label: skills.length > 0 ? placeholder : placeholderAll },
    ...[...skills]
      .sort((a, b) => {
        const ia = usedIds.indexOf(a.id);
        const ib = usedIds.indexOf(b.id);
        if (ia >= 0 && ib >= 0) return ia - ib;
        if (ia >= 0) return -1;
        if (ib >= 0) return 1;
        return 0;
      })
      .map((s) => {
      // 字段先取值：isAttackSkill 谓词的 false 分支会把 SkillEntry 收窄成 never
      const name = s.name;
      const category = s.category;
      return {
        value: String(s.id),
        label: isAttackSkill(s)
          ? `${name}（${s.power ?? 0}·${category === 'magical' ? '魔' : '物'}）`
          : `${name}（${category === 'defense' ? '防御' : '状态'}）`,
      };
    }),
  ];
  return (
    <Dropdown
      value={value != null ? String(value) : ''}
      options={options}
      onChange={(v) => onChange(v ? Number(v) : null)}
      ariaLabel={ariaLabel}
      disabled={disabled || skills.length === 0}
      compact
      searchable
      style={{ minWidth: 190 }}
    />
  );
}

/** 回合内一侧出手行（技能 + 攻击技才有伤害输入） */
function moveRow(
  row: PveRoundRow,
  patch: (p: Partial<PveRoundRow>) => void,
  side: 'our' | 'wild',
  skills: SkillEntry[],
  disabled: boolean,
  t: (key: string) => string,
  usedIds: number[] = [],
) {
  const skillId = side === 'our' ? row.ourSkillId : row.wildSkillId;
  const skill = skillId != null ? skills.find((s) => s.id === skillId) ?? null : null;
  const damage = side === 'our' ? row.ourDamage : row.wildDamage;
  const damageKey = side === 'our' ? 'ourDamage' : 'wildDamage';
  const skillKey = side === 'our' ? 'ourSkillId' : 'wildSkillId';
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
      <span style={{ ...LABEL, minWidth: 64 }}>
        {side === 'our' ? t('pve_round_our_side') : t('pve_round_wild_side')}
      </span>
      {skillSelect(
        skillId,
        skills,
        (v) => patch({ [skillKey]: v } as Partial<PveRoundRow>),
        side === 'our' ? t('pve_our_skill_label') : t('pve_wild_skill_label'),
        t('pve_select_skill'),
        t('pve_select_skill_empty_pool'),
        disabled,
        usedIds,
      )}
      {isAttackSkill(skill) ? (
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('pve_round_damage_label')}</span>
          <NumberInput
            value={damage}
            min={0}
            max={99999}
            onChange={(v) => patch({ [damageKey]: v } as Partial<PveRoundRow>)}
            placeholder={t('pve_observed_damage')}
            disabled={disabled}
            style={{ ...INPUT, width: 92 }}
            testId={`pve_${side}_damage_input`}
            ariaLabel={t('pve_observed_damage')}
          />
        </label>
      ) : (
        <span style={{ fontSize: 11, color: colors.textSecondary }}>
          {skillId != null ? t('pve_status_skill_no_damage') : ''}
        </span>
      )}
    </div>
  );
}

export function PveObservationSection({
  rounds,
  onRoundsChange,
  firstMover,
  onFirstMoverChange,
  mySkills,
  wildSkills,
  disabled,
}: PveObservationSectionProps) {
  const { t } = useTranslation();

  /** 本组观测里用过的技能（我方/野怪分开），用于下拉置顶 */
  const usedOur = rounds.map((r) => r.ourSkillId).filter((v): v is number => v != null);
  const usedWild = rounds.map((r) => r.wildSkillId).filter((v): v is number => v != null);

  const patchRound = (idx: number, patch: Partial<PveRoundRow>) => {
    onRoundsChange(rounds.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  return (
    <div data-testid="pve_observation_section" style={{ marginBottom: spacing.md }}>
      <div style={{ ...typography.h3, color: colors.text, marginBottom: 4 }}>{t('pve_observations_section')}</div>
      <div style={{ ...LABEL, marginBottom: spacing.sm }}>{t('pve_observations_hint')}</div>
      {disabled && (
        <div style={{ fontSize: 12, color: '#C8842A', marginBottom: spacing.sm }} data-testid="pve_obs_gating_hint">
          {t('pve_obs_gating_hint')}
        </div>
      )}

      {rounds.map((row, idx) => (
        <div
          key={idx}
          style={{ borderLeft: `3px solid ${MY_ACCENT}`, paddingLeft: 10, marginBottom: spacing.md }}
          data-testid={`pve_round_${idx}`}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>
              {t('pve_round_n', { n: idx + 1 })}
            </span>
            <button
              onClick={() => onRoundsChange(rounds.filter((_, i) => i !== idx))}
              style={REMOVE}
              aria-label={t('pve_remove_round')}
              data-testid={`pve_round_remove_${idx}`}
            >
              ✕
            </button>
          </div>
          {moveRow(row, (p) => patchRound(idx, p), 'our', mySkills, disabled, t, usedOur)}
          {moveRow(row, (p) => patchRound(idx, p), 'wild', wildSkills, disabled, t, usedWild)}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
            <button
              onClick={() => patchRound(idx, { hasStatus: !row.hasStatus })}
              disabled={disabled}
              style={{
                padding: '3px 10px',
                borderRadius: borderRadius.r6,
                border: `1px solid ${row.hasStatus ? colors.primary : colors.border}`,
                background: row.hasStatus ? `${colors.primary}14` : 'transparent',
                color: row.hasStatus ? colors.primary : colors.textSecondary,
                fontSize: 12,
                cursor: disabled ? 'not-allowed' : 'pointer',
              }}
              data-testid={`pve_round_status_${idx}`}
            >
              {row.hasStatus ? '★ ' : ''}
              {t('pve_round_has_status')}
            </button>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={LABEL}>{t('pve_remaining_percent')}</span>
              <NumberInput
                value={row.remainingPercent}
                min={1}
                max={99}
                onChange={(v) => patchRound(idx, { remainingPercent: v })}
                disabled={disabled}
                style={{ ...INPUT, width: 64 }}
                testId={`pve_round_hp_${idx}`}
                ariaLabel={t('pve_remaining_percent')}
              />
              <span style={LABEL}>%</span>
            </label>
            <span style={{ fontSize: 11, color: colors.textSecondary }}>{t('pve_remaining_percent_hint')}</span>
            <button
              type="button"
              onClick={() => patchRound(idx, { crit: !row.crit })}
              disabled={disabled}
              style={{
                padding: '3px 10px',
                borderRadius: borderRadius.r6,
                border: `1px solid ${row.crit ? colors.primary : colors.border}`,
                background: row.crit ? `${colors.primary}14` : 'transparent',
                color: row.crit ? colors.primary : colors.textSecondary,
                fontSize: 12,
                cursor: disabled ? 'not-allowed' : 'pointer',
              }}
              data-testid={`pve_round_crit_${idx}`}
            >
              {row.crit ? '★ ' : ''}
              {t('pve_round_crit')}
            </button>
          </div>
        </div>
      ))}

      <button
        onClick={() => onRoundsChange([...rounds, emptyRoundRow()])}
        style={ADD}
        disabled={disabled}
        data-testid="pve_add_round"
      >
        + {t('pve_add_round')}
      </button>

      {/* 先手关系（役级口径，非逐回合） */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: spacing.md }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{t('pve_obs_speed')}</span>
        <Dropdown
          value={firstMover}
          options={[
            { value: 'unknown', label: t('pve_first_unknown') },
            { value: 'enemy_first', label: t('pve_enemy_first') },
            { value: 'our_first', label: t('pve_our_first') },
          ]}
          onChange={(v) => onFirstMoverChange(v as PveFirstMover)}
          ariaLabel={t('pve_obs_speed')}
          disabled={disabled}
          compact
          style={{ minWidth: 130 }}
          testId="pve_first_mover"
        />
      </div>
    </div>
  );
}

const MY_ACCENT = battleState.resist;
const ADD: React.CSSProperties = {
  marginTop: 6,
  padding: '3px 10px',
  borderRadius: borderRadius.r6,
  border: `1px dashed ${colors.border}`,
  background: 'transparent',
  color: colors.textSecondary,
  fontSize: 12,
  cursor: 'pointer',
};
const REMOVE: React.CSSProperties = {
  padding: '2px 6px',
  borderRadius: borderRadius.r6,
  border: 'none',
  background: 'transparent',
  color: colors.textSecondary,
  cursor: 'pointer',
};
