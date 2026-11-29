/**
 * 技能公式分校准反馈共享件（ADR-115）
 *
 * SkillFeedbackCard：技能信息卡（题面 + **公式分大字**——任务锚点必须显示，
 * 与特性盲评相反：用户评的就是「这个分准不准」）；不显示携带者精灵与
 * 他人聚合方向（客观性三件套迁移 + 反馈面纯净，ADR §五）。
 * VerdictOptions：三态选项（低了/准/高了；文案唯一真相源 = 服务端 verdict_labels）。
 * SkillFeedbackReveal：提交后揭晓面（你的意见 vs 群体净偏差 + 三态分布条）。
 * 每日合并窗口（TraitQuizDialog）与图鉴自发入口（SkillFeedbackSpontaneousDialog）
 * 共同消费，防两处样式漂移（L2-011 复用、L2-018 令牌取值）。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）
 */
import { useTranslation } from 'react-i18next';
import { TypeIcon, colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import type { SkillFeedbackSummary, SkillVerdictLabel } from '../api/skillFeedback';
import { stripTermMarkup } from '../data/termGlossary';

/** 三态语义色（净低估=被低估偏低是正向补涨？否——中性呈现，色块仅区分选项，
 * low/high 对称用辅助色，ok 用主色；禁语义化「好坏」色引导投票方向）。 */
const VERDICT_COLOR: Record<string, string> = {
  low: colors.warning,
  ok: colors.success,
  high: colors.error,
};

/** 技能反馈客观性备注（TraitObjectivityNote 同构迁移）：只对照技能实际效果评公式分，
 * 勿掺携带精灵强弱（同一技能在不同精灵身上价值不同——评价的是技能本身的纸面质量）。 */
export function SkillObjectivityNote() {
  const { t } = useTranslation();
  return (
    <div
      data-testid="skill_feedback_objectivity_note"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 6,
        background: 'tint(colors.primary, 14)',
        borderRadius: borderRadius.r10,
        padding: '8px 12px',
        marginTop: spacing.sm,
        fontSize: 12,
        lineHeight: 1.6,
        color: colors.text,
      }}
    >
      <span style={{ flexShrink: 0 }}>⚠️</span>
      <span style={{ fontWeight: 600 }}>{t('skill_feedback_objectivity_note')}</span>
    </div>
  );
}

/** 技能信息卡（题面字段 + 公式分；score=null → 显示缺分占位，调用方须禁用提交）。 */
export function SkillFeedbackCard(props: {
  name: string;
  type: string;
  category: string;
  power: number | null;
  cost: number | null;
  description: string;
  /** 本地公式分（百分位 0-100）；null = 本地 skill_scores 无该行（防御分支）。 */
  score: number | null;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="skill_feedback_card"
      style={{
        background: colors.background,
        borderRadius: borderRadius.xl,
        padding: `${spacing.md}px ${spacing.md + 2}px`,
        margin: `${spacing.md}px 0`,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 16, fontWeight: 700, color: colors.primary, lineHeight: 1.5 }}>
              {props.name}
            </span>
            <TypeIcon type={props.type} size={14} />
            <span style={{ fontSize: 12, color: colors.textSecondary }}>{props.category}</span>
          </div>
          <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>
            {t('pet_detail_power')} {props.power ?? '—'} · {t('pet_detail_cost')} {props.cost ?? '—'}
          </div>
          <div style={{ fontSize: 13, color: colors.text, marginTop: 6, lineHeight: 1.7 }}>
            {stripTermMarkup(props.description)}
          </div>
        </div>
        <div
          style={{
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minWidth: 64,
            padding: '6px 10px',
            borderRadius: borderRadius.lg,
            background: 'tint(colors.primary, 12)',
          }}
        >
          <span style={{ fontSize: 11, color: colors.textSecondary }}>{t('skill_feedback_formula_score')}</span>
          <span data-testid="skill_feedback_score" style={{ fontSize: 24, fontWeight: 800, color: colors.text }}>
            {props.score ?? '—'}
          </span>
        </div>
      </div>
      {props.score == null ? (
        <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 6 }}>
          {t('skill_feedback_score_missing')}
        </div>
      ) : null}
    </div>
  );
}

/** 三态选项（渲染顺序 = 服务端下发顺序 low/ok/high；色块仅区分选项，禁好坏语义引导）。 */
export function VerdictOptions(props: {
  labels: SkillVerdictLabel[];
  selected: string | null;
  onSelect: (verdict: 'low' | 'ok' | 'high') => void;
  testidPrefix: string;
  disabled?: boolean;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {props.labels.map((l) => {
        const isSel = props.selected === l.verdict;
        return (
          <button
            key={l.verdict}
            data-testid={`${props.testidPrefix}_${l.verdict}`}
            onClick={() => props.onSelect(l.verdict)}
            disabled={props.disabled}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              border: `1.5px solid ${isSel ? colors.primary : 'transparent'}`,
              background: isSel ? 'tint(colors.primary, 20)' : colors.background,
              borderRadius: borderRadius.lg,
              padding: '10px 14px',
              cursor: props.disabled ? 'default' : 'pointer',
              textAlign: 'left',
              opacity: props.disabled ? 0.6 : 1,
            }}
          >
            <span
              style={{
                width: 26,
                height: 26,
                borderRadius: borderRadius.md,
                background: VERDICT_COLOR[l.verdict] ?? colors.primary,
                flexShrink: 0,
              }}
            />
            <span style={{ fontSize: 14, fontWeight: 700, color: colors.text, width: 48, flexShrink: 0 }}>
              {l.label}
            </span>
            <span style={{ fontSize: 12, color: colors.textSecondary, flex: 1 }}>{l.hint}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 揭晓面：你的意见 vs 群体净偏差 + 三态分布条（total=0 → 占位文案）。 */
export function SkillFeedbackReveal(props: {
  summary: SkillFeedbackSummary;
  myVerdict: 'low' | 'ok' | 'high';
  labels: SkillVerdictLabel[];
}) {
  const { t } = useTranslation();
  const labelOf = (v: string) => props.labels.find((l) => l.verdict === v)?.label ?? v;
  const s = props.summary;
  return (
    <div data-testid="skill_feedback_reveal" style={{ margin: `${spacing.md}px 0` }}>
      <div style={{ fontSize: 13, color: colors.text }}>
        <span style={{ color: colors.textSecondary }}>{t('skill_feedback_your_verdict')}：</span>
        <span style={{ fontWeight: 700 }}>{labelOf(props.myVerdict)}</span>
      </div>
      {s.total > 0 ? (
        <>
          <div style={{ fontSize: 13, color: colors.text, marginTop: 6 }}>
            <span style={{ color: colors.textSecondary }}>{t('skill_feedback_community_net')}：</span>
            <span
              data-testid="skill_feedback_net"
              style={{ fontWeight: 700, color: s.net != null && s.net < 0 ? colors.primary : colors.text }}
            >
              {t('skill_feedback_net_value', { net: s.net ?? 0 })}
            </span>
            <span style={{ fontSize: 11, color: colors.textTertiary, marginLeft: 6 }}>
              {t('skill_feedback_votes', { count: s.total })}
            </span>
          </div>
          {/* 三态分布条（low/ok/high 比例条；净偏差的具象呈现） */}
          <div style={{ display: 'flex', height: 10, borderRadius: borderRadius.sm, overflow: 'hidden', marginTop: 8 }}>
            {(['low', 'ok', 'high'] as const).map((v) =>
              s[v] > 0 ? (
                <div
                  key={v}
                  style={{ width: `${(s[v] / s.total) * 100}%`, background: VERDICT_COLOR[v] ?? colors.primary }}
                  title={`${labelOf(v)} ${s[v]}`}
                />
              ) : null,
            )}
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 6, fontSize: 11, color: colors.textSecondary }}>
            <span>{labelOf('low')} {s.low}</span>
            <span>{labelOf('ok')} {s.ok}</span>
            <span>{labelOf('high')} {s.high}</span>
          </div>
        </>
      ) : (
        <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 6 }}>
          {t('skill_feedback_first_vote')}
        </div>
      )}
    </div>
  );
}
