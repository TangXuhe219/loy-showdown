/**
 * PVE 第五步：推算结果（2026-10-26）。
 *
 * 逻辑全部在 Rust Core（`infer_wild_nature` 枚举重放）：
 * - 目标性格是否仍兼容（未被任何观测排除）、兼容/排除档位与排除依据；
 * - 矛盾观测自解释（模型可达区间 vs 实测）；
 * - 目标性格兼容时，折叠展示野怪逐维原始个体可行域（0/7/8/9/10 的子集）。
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import type {
  PveInferenceOutput,
  ShellInferenceOutput,
  StatType,
} from '../../../wasm/damageCore';
import { statLabelKey, statSnake, type PveObservationLabel } from './pveModel';

const LABEL: React.CSSProperties = { fontSize: 12, color: colors.textSecondary };

export interface PveResultSectionProps {
  /**
   * 推算结果；`null` = 还没点「推算」或结果已过期（ADR-311 硬规则 1）。
   *
   * 普通野怪给 `PveInferenceOutput`（含逐维个体），奇遇壳子给 `ShellInferenceOutput`
   * （无逐维个体——壳子没有个体概念）。
   */
  result: PveInferenceOutput | ShellInferenceOutput | null;
  /** 从未点过「推算」⇒ 呈现空态引导（区别于「算过但无结果」）。 */
  neverRun: boolean;
  /** 目标加成项（必选；用户口径「只看正面对」） */
  targetIncreased: StatType | null;
  /** 目标降低项（可选；未选 = 不限） */
  targetDecreased: StatType | null;
  observationCount: number;
  /** 观测语义标签（与观测同序；排除依据下标 → 「回合 N · xxx」可读标签） */
  observationLabels: PveObservationLabel[];
  wasmReady: boolean;
}

function natureLabel(t: (key: string) => string, n: { increased: string | null; decreased: string | null }): string {
  if (!n.increased || !n.decreased) return t('pve_nature_neutral');
  return `${t(statLabelKey(n.increased))}↑ ${t(statLabelKey(n.decreased))}↓`;
}

export function PveResultSection({
  result,
  neverRun,
  targetIncreased,
  targetDecreased,
  observationCount,
  observationLabels,
  wasmReady,
}: PveResultSectionProps) {
  const { t } = useTranslation();

  /** 排除依据下标 → 可读标签（「回合 2 · 野怪伤害」；无标签回落 #序号） */
  const observationRef = (index: number | null): string => {
    if (index == null) return '';
    const label = observationLabels[index];
    if (!label) return `#${index + 1}`;
    const roundPart = label.round != null ? `${t('pve_round_n', { n: label.round })} · ` : '';
    const kindKey = {
      our_damage: 'pve_obs_label_our_damage',
      wild_damage: 'pve_obs_label_wild_damage',
      hp_percent: 'pve_obs_label_hp_percent',
      speed: 'pve_obs_label_speed',
    }[label.kind];
    return `${roundPart}${t(kindKey)}`;
  };

  const incSnake = targetIncreased ? statSnake(targetIncreased) : null;
  const decSnake = targetDecreased ? statSnake(targetDecreased) : null;
  /** 减项已设 = 单一目标性格；减项未设 = 「加成项」集合（任一减项都算） */
  const exactTarget =
    result && incSnake && decSnake
      ? result.verdicts.find(
          (v) => v.nature.increased === incSnake && v.nature.decreased === decSnake,
        ) ?? null
      : null;
  const incMatches = result && incSnake
    ? result.verdicts.filter((v) => v.nature.increased === incSnake)
    : [];
  const incCompatible = incMatches.filter((v) => v.compatible);
  const targetCompatible = decSnake ? exactTarget?.compatible === true : incCompatible.length > 0;
  const targetExcludedBy = decSnake
    ? exactTarget?.excluded_by ?? null
    : incMatches.find((v) => !v.compatible)?.excluded_by ?? null;
  const showTarget =
    observationCount > 0 && incSnake != null && (decSnake == null || exactTarget != null);

  const compatible = result?.verdicts.filter((v) => v.compatible) ?? [];
  const excluded = result?.verdicts.filter((v) => !v.compatible) ?? [];
  /** 全部观测都与模型矛盾 ⇒ 没有产生任何约束（不能把「31/31 兼容」读成目标成立） */
  const hasConflict =
    observationCount > 0 &&
    (result?.observation_diagnostics.length ?? 0) > 0 &&
    result != null &&
    compatible.length === result.verdicts.length;

  return (
    <div data-testid="pve_result_section">
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
        <div style={{ ...typography.h3, color: colors.text }}>{t('pve_result_section')}</div>
        {result && (
          <span style={{ ...LABEL, color: compatible.length > 0 ? colors.primary : '#C8842A' }}>
            {hasConflict
              ? t('pve_no_usable_observation')
              : t('pve_compatible_count', { count: compatible.length, total: result.verdicts.length })}
          </span>
        )}
        {!wasmReady && <span style={{ ...LABEL, color: '#C8842A' }}>{t('pve_wasm_unavailable')}</span>}
      </div>

      {neverRun && <div data-testid="pve_result_idle" style={LABEL}>{t('pve_result_idle_hint')}</div>}
      {!neverRun && observationCount === 0 && <div style={LABEL}>{t('pve_empty_hint')}</div>}

      {/* 壳子不支持项（速度维等）必须显式呈现，禁止当作「该维无约束」 */}
      {result && 'unsupported' in result && result.unsupported.length > 0 && (
        <div data-testid="pve_result_unsupported" style={{ ...LABEL, marginBottom: 8 }}>
          {result.unsupported.map((u, i) => (
            <div key={i}>{u}</div>
          ))}
        </div>
      )}
      {result && 'input_error' in result && result.input_error != null && (
        <div data-testid="pve_result_input_error" style={{ fontSize: 12, color: '#C8842A', marginBottom: 8 }}>
          {result.input_error}
        </div>
      )}

      {result && result.observation_diagnostics.length > 0 && (
        <div style={{ fontSize: 12, color: '#C8842A', marginBottom: 8 }}>
          {result.observation_diagnostics.map((d, i) => (
            <div key={i}>{d}</div>
          ))}
        </div>
      )}

      {/* 目标结论（推算的第一等公民）：减项未设时按「加成项」聚合 */}
      {showTarget && (
        <div
          data-testid="pve_target_verdict"
          style={{
            padding: '8px 10px',
            borderRadius: borderRadius.md,
            marginBottom: spacing.sm,
            border: `1px solid ${targetCompatible ? colors.primary : '#C8842A'}`,
            background: targetCompatible ? `${colors.primary}10` : 'rgba(200,132,42,0.08)',
            fontSize: 13,
            color: colors.text,
          }}
        >
          {hasConflict
            ? exactTarget
              ? t('pve_target_verdict_conflict', { nature: natureLabel(t, exactTarget.nature) })
              : t('pve_target_verdict_conflict_generic')
            : decSnake && exactTarget
              ? exactTarget.compatible
                ? t('pve_target_verdict_compatible', { nature: natureLabel(t, exactTarget.nature) })
                : t('pve_target_verdict_excluded', {
                    nature: natureLabel(t, exactTarget.nature),
                    index: observationRef(exactTarget.excluded_by),
                  })
              : targetCompatible
                ? t('pve_target_verdict_compatible_inc', {
                    stat: t(statLabelKey(incSnake!)),
                    count: incCompatible.length,
                  })
                : t('pve_target_verdict_excluded_inc', {
                    stat: t(statLabelKey(incSnake!)),
                    index: observationRef(targetExcludedBy),
                  })}
        </div>
      )}

      {result && compatible.length > 0 && observationCount > 0 && !hasConflict && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            {compatible
              .filter((v) => v.nature.increased && v.nature.decreased)
              .map((v, i) => (
                <span
                  key={i}
                  data-testid={`pve_compatible_${v.nature.increased}_${v.nature.decreased}`}
                  style={{
                    padding: '4px 10px',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${colors.primary}`,
                    background: `${colors.primary}1a`,
                    color: colors.primary,
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  {natureLabel(t, v.nature)}
                </span>
              ))}
          </div>
          <details>
            <summary style={{ ...LABEL, cursor: 'pointer' }}>
              {t('pve_excluded_list', { count: excluded.length })}
            </summary>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              {excluded.map((v, i) => (
                <span
                  key={i}
                  title={t('pve_excluded_by', { index: observationRef(v.excluded_by) })}
                  style={{
                    padding: '3px 8px',
                    borderRadius: borderRadius.md,
                    border: `1px solid ${colors.border}`,
                    color: colors.textSecondary,
                    fontSize: 12,
                    textDecoration: 'line-through',
                  }}
                >
                  {natureLabel(t, v.nature)}
                </span>
              ))}
            </div>
          </details>
          {result.unconstrained_stats.length > 0 && (
            <div style={{ ...LABEL, marginTop: 8 }}>
              {t('pve_unconstrained_hint', {
                stats: result.unconstrained_stats.map((s) => t(statLabelKey(s))).join('、'),
              })}
            </div>
          )}
          {exactTarget?.compatible && 'per_stat_raw_ivs' in exactTarget && (
            <details style={{ marginTop: 8 }}>
              <summary style={{ ...LABEL, cursor: 'pointer' }}>{t('pve_wild_ivs_toggle')}</summary>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
                {(exactTarget as PveInferenceOutput['verdicts'][number]).per_stat_raw_ivs.map((ivs, idx) => {
                  const stat = ['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed'][idx];
                  return (
                    <div key={stat} style={{ fontSize: 12, color: colors.text }}>
                      <span style={{ color: colors.textSecondary }}>{t(statLabelKey(stat))}</span>{' '}
                      {ivs.length === 0 ? '—' : ivs.join(' / ')}
                    </div>
                  );
                })}
              </div>
              <div style={{ fontSize: 11, color: colors.textSecondary, marginTop: 4 }}>
                {t('pve_wild_ivs_hint')}
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}
