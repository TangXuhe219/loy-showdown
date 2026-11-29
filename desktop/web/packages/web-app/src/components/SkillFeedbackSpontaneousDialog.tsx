/**
 * 图鉴技能详情浮窗的自发反馈弹窗（ADR-115 P0：反馈面第二入口）
 *
 * 与每日推题主通道（TraitQuizDialog 合并队列）同构但独立：技能信息取自图鉴本地
 * SkillEntry，source=spontaneous（服务端不校验当日分配，分析时按来源分层对冲
 * 自选择偏差，ADR §六）；提交后揭晓群体净偏差。反馈面纯净原则同款：只有公式分
 * 与技能信息，不显示他人聚合方向。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { fetchSkillFeedbackToday, submitSkillFeedback, type SkillFeedbackSubmitResult, type SkillVerdictLabel } from '../api/skillFeedback';
import { getSkillScoresVersion } from '../data/petDimensionScores';
import { getAccessToken } from '../stores/authStore';
import { SkillFeedbackCard, SkillFeedbackReveal, SkillObjectivityNote, VerdictOptions } from './SkillFeedbackParts';
import { beginImmersiveSession, endImmersiveSession } from '../utils/immersiveSession';

/** 三态文案本地兜底（正常路径 = 服务端 verdict_labels；离线/拉取失败时评价仍可用）。 */
const FALLBACK_LABELS: SkillVerdictLabel[] = [
  { verdict: 'low', label: '低了', hint: '实际效果比这个分强，被低估了' },
  { verdict: 'ok', label: '准', hint: '分数符合你的体感' },
  { verdict: 'high', label: '高了', hint: '实际效果比这个分弱，被高估了' },
];

export default function SkillFeedbackSpontaneousDialog(props: {
  skill: {
    id: number;
    name: string;
    type: string;
    category: string;
    power: number | null;
    costBase: number | null;
    description: string;
  };
  score: number | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  useEffect(() => {
    beginImmersiveSession();
    return () => endImmersiveSession();
  }, []);
  const { toast } = useToast();
  const [labels, setLabels] = useState<SkillVerdictLabel[]>(FALLBACK_LABELS);
  const [verdict, setVerdict] = useState<'low' | 'ok' | 'high' | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SkillFeedbackSubmitResult | null>(null);

  // verdict_labels 顺路复用 today 的下发（公开契约单源；未登录 today 会 401 → 兜底文案）。
  useEffect(() => {
    if (!getAccessToken()) return;
    fetchSkillFeedbackToday().then((q) => {
      if (q?.verdict_labels?.length) setLabels(q.verdict_labels);
    });
  }, []);

  const submit = async () => {
    if (verdict == null || submitting || props.score == null) return;
    setSubmitting(true);
    try {
      const r = await submitSkillFeedback({
        skill_id: props.skill.id,
        verdict,
        reason: reason || undefined,
        seen_score: props.score,
        seen_version: getSkillScoresVersion() ?? 'unknown',
        source: 'spontaneous',
      });
      setResult(r);
    } catch {
      toast(t('skill_feedback_submit_failed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="skill_feedback_spontaneous"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 230,
        padding: spacing.lg,
      }}
      onClick={props.onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 400,
          background: colors.surface,
          borderRadius: borderRadius.card,
          padding: spacing.lg,
          maxHeight: '86vh',
          overflowY: 'auto',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ fontSize: 18, fontWeight: 700, color: colors.text }}>
          {t('skill_feedback_spontaneous_title')}
        </div>
        <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 1.6 }}>
          {t('skill_feedback_daily_sub')}
        </div>
        <SkillObjectivityNote />
        <SkillFeedbackCard
          name={props.skill.name}
          type={props.skill.type}
          category={props.skill.category}
          power={props.skill.power}
          cost={props.skill.costBase}
          description={props.skill.description}
          score={props.score}
        />
        {result ? (
          <>
            <SkillFeedbackReveal summary={result.summary} myVerdict={result.my_verdict} labels={result.verdict_labels} />
            <div style={{ display: 'flex', marginTop: spacing.md }}>
              <button
                onClick={props.onClose}
                style={{
                  flex: 1,
                  background: colors.primary,
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: borderRadius.lg,
                  padding: 12,
                  fontSize: 15,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {t('skill_feedback_done_ok')}
              </button>
            </div>
          </>
        ) : (
          <>
            <VerdictOptions
              labels={labels}
              selected={verdict}
              onSelect={setVerdict}
              testidPrefix="skill_feedback_verdict"
              disabled={props.score == null}
            />
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value.slice(0, 200))}
              placeholder={t('skill_feedback_reason_placeholder')}
              rows={2}
              style={{
                width: '100%',
                marginTop: spacing.sm,
                border: `1px solid ${colors.border}`,
                borderRadius: borderRadius.r10,
                padding: '8px 10px',
                fontSize: 13,
                color: colors.text,
                background: colors.background,
                resize: 'none',
                fontFamily: 'inherit',
              }}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: spacing.md }}>
              <button
                onClick={props.onClose}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: colors.textSecondary,
                  fontSize: 13,
                  cursor: 'pointer',
                  padding: '8px 4px',
                }}
              >
                {t('trait_quiz_skip')}
              </button>
              <button
                onClick={submit}
                disabled={verdict == null || props.score == null || submitting}
                style={{
                  flex: 1,
                  background: verdict == null ? 'rgba(0,0,0,0.10)' : colors.primary, /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
                  color: verdict == null ? colors.textSecondary : '#FFFFFF',
                  border: 'none',
                  borderRadius: borderRadius.lg,
                  padding: 12,
                  fontSize: 15,
                  fontWeight: 700,
                  cursor: verdict == null ? 'default' : 'pointer',
                }}
              >
                {t('skill_feedback_submit')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
