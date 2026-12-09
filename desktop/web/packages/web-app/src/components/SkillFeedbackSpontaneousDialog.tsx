/**
 * 图鉴技能详情浮窗的自发反馈弹窗（ADR-115 P0 第二入口 + ADR-462 D4/D5/D7 · S2）
 *
 * 与每日推题主通道（TraitQuizDialog 合并队列）同构但独立：技能信息取自图鉴本地
 * SkillEntry，source=spontaneous（服务端不校验当日分配）；提交后揭晓群体净偏差。
 *
 * ADR-462 口径：
 * - 主数字 = **技能综合分**：在线先取 `/summary`（公开读）拿综合分 8 字段与组合锚；
 *   离线回退显示本地合模分 + 「校正需联网」（D7）；缺合模分 → 「默认分」仍可评价（D4）；
 * - seen_version = `{score_version}:{correction_version}` 组合锚（在线）；
 *   离线回落本地产物版本（票只进原始净偏差 summary，显式降级——L1-019）；
 * - 发币（D5）：首评 5 / ≥10 字理由首现 +5，toast 按合计展示；改票 0 币不弹；
 * - 剩余额度提示（D5）：剩 1 次 / 已满文案按 reward 块（服务端下发）渲染；
 *   提交后以响应 spontaneous_remaining 刷新。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, borderRadius } from '@loyshowdown/shared-ui';
import {
  compositeAnchor,
  fetchSkillFeedbackSummary,
  fetchSkillFeedbackToday,
  submitSkillFeedback,
  type SkillCompositeFields,
  type SkillFeedbackReward,
  type SkillFeedbackSubmitResult,
  type SkillVerdictLabel,
} from '../api/skillFeedback';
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
  /** 本地合模分（图鉴 skill_scores 产物；离线回退显示源，null = 本地无该行）。 */
  offlineBase: number | null;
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
  /** 在线综合分 8 字段（/summary 公开读；null = 未返回 → 离线回退路径）。 */
  const [composite, setComposite] = useState<SkillCompositeFields | null>(null);
  const [summaryError, setSummaryError] = useState(false);
  /** 发币额度块（today 下发；提交后以响应 spontaneous_remaining 刷新）。 */
  const [reward, setReward] = useState<SkillFeedbackReward | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);

  // verdict_labels / reward 顺路复用 today 的下发（需登录；未登录 401 → 兜底文案，
  // 提交时服务端也会 401，额度提示无需展示）。
  useEffect(() => {
    if (!getAccessToken()) return;
    fetchSkillFeedbackToday().then((q) => {
      if (q?.verdict_labels?.length) setLabels(q.verdict_labels);
      if (q?.reward) setReward(q.reward);
    });
  }, []);

  // 在线综合分（公开读，未登录也可取）——主数字与组合锚的数据源；失败 → 离线回退。
  useEffect(() => {
    fetchSkillFeedbackSummary(props.skill.id).then((s) => {
      if (s?.composite) {
        setComposite(s.composite);
        if (s.my_verdict) setVerdict(s.my_verdict);
      } else {
        setSummaryError(true);
      }
    });
  }, [props.skill.id]);

  const offlineAnchor = getSkillScoresVersion();
  // seen_score/seen_version（ADR-462 D7）：在线综合分优先；离线回退本地合模分 +
  // 本地产物版本锚（不进校正样本，显式降级）。两者都无 → 禁提交。
  const seenScore = composite ? composite.composite_score : props.offlineBase;
  const seenVersion = composite
    ? compositeAnchor(composite) ?? offlineAnchor ?? 'unknown'
    : offlineAnchor ?? 'unknown';
  const canSubmit = seenScore != null && verdict != null && !submitting;

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const r = await submitSkillFeedback({
        skill_id: props.skill.id,
        verdict,
        reason: reason || undefined,
        seen_score: seenScore,
        seen_version: seenVersion,
        source: 'spontaneous',
      });
      // 发币 toast（ADR-462 D5）：合计 5（首评）/ 10（首评 + 足字理由）；0 币不弹。
      const coins = r.awarded + r.reason_bonus_awarded;
      if (coins > 0) toast(t('skill_feedback_coins_toast', { amount: coins }), 'success');
      setRemaining(r.spontaneous_remaining);
      setResult(r);
    } catch {
      toast(t('skill_feedback_submit_failed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  /** 剩余额度文案（D5：剩 1 次 / 已满 / 常规 N 次；null = 不展示）。 */
  const remainingText = (): string | null => {
    const n = remaining ?? reward?.spontaneous_remaining ?? null;
    if (n == null) return null;
    if (n <= 0) return t('skill_spontaneous_remaining_full');
    if (n === 1) return t('skill_spontaneous_remaining_one');
    return t('skill_spontaneous_remaining_left', { count: n });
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
          composite={composite}
          offlineBase={props.offlineBase}
        />
        {/* 离线回退且无本地分：无法锚定 seen_score → 提示联网（D7 显式降级，L1-019）。 */}
        {seenScore == null && summaryError ? (
          <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: -6, marginBottom: 6 }}>
            {t('skill_feedback_offline_no_score')}
          </div>
        ) : null}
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
              disabled={seenScore == null}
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
            {/* 理由奖励提示 + 自发日剩余额度（数值全服务端下发，禁硬编码——L1-018）。 */}
            {reward ? (
              <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 4, lineHeight: 1.6 }}>
                {t('skill_feedback_reason_bonus_hint', {
                  chars: reward.reason_min_chars,
                  coins: reward.reason_bonus_coins,
                })}
                {remainingText() ? ` · ${remainingText()}` : ''}
              </div>
            ) : null}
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
                disabled={!canSubmit}
                style={{
                  flex: 1,
                  background: canSubmit ? colors.primary : 'rgba(0,0,0,0.10)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
                  color: canSubmit ? '#FFFFFF' : colors.textSecondary,
                  border: 'none',
                  borderRadius: borderRadius.lg,
                  padding: 12,
                  fontSize: 15,
                  fontWeight: 700,
                  cursor: canSubmit ? 'pointer' : 'default',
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
