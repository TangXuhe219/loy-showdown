/**
 * PVE 第三步：推荐验证方案（2026-10-26 用户口径「依据已有的精灵配置推荐该用哪只精灵」）。
 *
 * 规划结果全部来自 Rust Core `plan_nature_verification`：
 * - 速度维给出「我方速度窗口」与野怪三方向区间（窗口命中 = 先手关系可一刀判定）；
 * - 防御/生命维给出「目标方向可达观测值 vs 其他方向」是否互斥；
 * - 攻击维（野怪技能未知）显式标注需实战录入后收窄，不假装可预先规划。
 */
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import type {
  StatVerificationPlan,
  VerificationRecommendation,
  NatureVerificationOutput,
} from '../../../wasm/damageCore';
import { statLabelKey } from './pveModel';

export interface PveRecommendationListProps {
  output: NatureVerificationOutput | null;
  currentCandidateId: string | null;
  onUse: (rec: VerificationRecommendation) => void;
  hasTarget: boolean;
  hasWild: boolean;
  wasmReady: boolean;
}

/** 离散可达值压缩成区间串（如 81~85 / 90~94） */
export function compressValues(values: number[]): string {
  if (values.length === 0) return '—';
  const sorted = [...values].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const cur = sorted[i];
    if (cur != null && cur === prev + 1) {
      prev = cur;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}~${prev}`);
    if (cur != null) {
      start = cur;
      prev = cur;
    }
  }
  return parts.join(' / ');
}

function PlanLine({ plan, ourSpeed }: { plan: StatVerificationPlan; ourSpeed: number }) {
  const { t } = useTranslation();
  const dir = plan.direction > 0 ? t('pve_dir_up') : plan.direction < 0 ? t('pve_dir_down') : t('pve_dir_neutral');
  const badge = plan.discriminating ? t('pve_badge_discriminating') : t('pve_badge_weak');
  const badgeColor = plan.discriminating ? colors.primary : '#C8842A';

  if (plan.method === 'speed_ordering') {
    const window = plan.our_speed_window;
    return (
      <div style={{ fontSize: 12, color: colors.text }} data-testid={`pve_plan_${plan.stat}`}>
        <b>{t(statLabelKey(plan.stat))}</b>
        <span style={{ color: badgeColor, marginLeft: 6 }}>{badge}</span>
        <div style={{ color: colors.textSecondary }}>
          {window == null
            ? t('pve_plan_speed_no_window', { speed: ourSpeed })
            : plan.discriminating
              ? t('pve_plan_speed_window', { low: window[0], high: window[1], speed: ourSpeed })
              : t('pve_plan_speed_outside', { low: window[0], high: window[1], speed: ourSpeed })}
        </div>
      </div>
    );
  }

  if (plan.method === 'our_skill_damage') {
    if (plan.skill_name == null) {
      return (
        <div style={{ fontSize: 12, color: colors.text }}>
          <b>{t(statLabelKey(plan.stat))}</b> {t('pve_plan_no_attack_skill')}
        </div>
      );
    }
    return (
      <div style={{ fontSize: 12, color: colors.text }} data-testid={`pve_plan_${plan.stat}`}>
        <b>{t(statLabelKey(plan.stat))}</b>
        <span style={{ color: badgeColor, marginLeft: 6 }}>{badge}</span>
        {/* ADR-311 硬规则 3：**不显示引擎预测的伤害数值**——用户会把预测抄进
            「实测伤害」输入框，样本就变成模型回声。这里只给「打哪个技能」。 */}
        <div style={{ color: colors.textSecondary }}>
          {t('pve_plan_damage_action', { skill: plan.skill_name, dir })}
        </div>
      </div>
    );
  }

  if (plan.method === 'wild_hp_total') {
    return (
      <div style={{ fontSize: 12, color: colors.text }} data-testid={`pve_plan_${plan.stat}`}>
        <b>{t(statLabelKey(plan.stat))}</b>
        <span style={{ color: badgeColor, marginLeft: 6 }}>{badge}</span>
        {/* 同上：预测总生命也不上屏（用户可读到的是击杀累计，不能被预测污染）。 */}
        <div style={{ color: colors.textSecondary }}>{t('pve_plan_hp_action', { dir })}</div>
      </div>
    );
  }

  return (
    <div style={{ fontSize: 12, color: colors.text }} data-testid={`pve_plan_${plan.stat}`}>
      <b>{t(statLabelKey(plan.stat))}</b>
      <span style={{ color: '#C8842A', marginLeft: 6 }}>{t('pve_badge_live_only')}</span>
      <div style={{ color: colors.textSecondary }}>{t('pve_plan_wild_damage_live', { dir })}</div>
    </div>
  );
}

export function PveRecommendationList({
  output,
  currentCandidateId,
  onUse,
  hasTarget,
  hasWild,
  wasmReady,
}: PveRecommendationListProps) {
  const { t } = useTranslation();

  if (!wasmReady) {
    return (
      <div data-testid="pve_recommendations">
        <div style={{ ...typography.h3, color: colors.text, marginBottom: spacing.sm }}>{t('pve_recommend_section')}</div>
        <div style={{ fontSize: 12, color: '#C8842A' }}>{t('pve_wasm_unavailable')}</div>
      </div>
    );
  }
  if (!hasTarget || !hasWild) {
    return (
      <div data-testid="pve_recommendations">
        <div style={{ ...typography.h3, color: colors.text, marginBottom: spacing.sm }}>{t('pve_recommend_section')}</div>
        <div style={HINT}>{t('pve_recommend_need_target')}</div>
      </div>
    );
  }

  const recommendations = (output?.recommendations ?? []).slice(0, 5);

  return (
    <div data-testid="pve_recommendations">
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: spacing.sm }}>
        <div style={{ ...typography.h3, color: colors.text }}>{t('pve_recommend_section')}</div>
        <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('pve_recommend_hint')}</span>
      </div>

      {recommendations.length === 0 && (
        <div style={HINT}>{t('pve_recommend_empty')}</div>
      )}

      {recommendations.map((rec) => {
        const isCurrent = rec.candidate_id === currentCandidateId;
        return (
          <div
            key={rec.candidate_id}
            data-testid={`pve_recommend_${rec.candidate_id}`}
            style={{
              border: `1px solid ${isCurrent ? colors.primary : colors.border}`,
              borderRadius: borderRadius.r10,
              padding: spacing.sm,
              marginBottom: spacing.sm,
              background: isCurrent ? `${colors.primary}0A` : colors.surface,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: colors.text }}>{rec.candidate_name}</span>
              {rec.covers_increased && (
                <span style={BADGE_OK}>{t('pve_badge_confirms_increased')}</span>
              )}
              {rec.covers_decreased && (
                <span style={BADGE_OK}>{t('pve_badge_narrows_decreased')}</span>
              )}
              {isCurrent && <span style={BADGE_CURRENT}>{t('pve_badge_current')}</span>}
              <span style={{ fontSize: 11, color: colors.textSecondary }}>
                {t('pve_recommend_stats', {
                  hp: rec.stats.hp,
                  speed: rec.stats.speed,
                  attack: rec.stats.attack,
                  magicAttack: rec.stats.magicAttack,
                  defense: rec.stats.defense,
                  magicDefense: rec.stats.magicDefense,
                })}
              </span>
              {!isCurrent && (
                <button onClick={() => onUse(rec)} style={USE_BUTTON}>
                  {t('pve_recommend_use')}
                </button>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
              {rec.plans.map((plan, idx) => (
                <PlanLine key={`${plan.stat}_${idx}`} plan={plan} ourSpeed={rec.stats.speed} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const HINT: React.CSSProperties = { fontSize: 12, color: colors.textSecondary };
const BADGE_OK: React.CSSProperties = {
  padding: '2px 8px',
  borderRadius: borderRadius.round,
  background: `${colors.primary}18`,
  color: colors.primary,
  fontSize: 11,
  fontWeight: 600,
};
const BADGE_CURRENT: React.CSSProperties = {
  padding: '2px 8px',
  borderRadius: borderRadius.round,
  background: colors.surfaceSecondary,
  color: colors.textSecondary,
  fontSize: 11,
};
const USE_BUTTON: React.CSSProperties = {
  marginLeft: 'auto',
  padding: '4px 10px',
  borderRadius: borderRadius.r6,
  border: `1px solid ${colors.primary}`,
  background: `${colors.primary}1a`,
  color: colors.primary,
  fontSize: 12,
  cursor: 'pointer',
};
