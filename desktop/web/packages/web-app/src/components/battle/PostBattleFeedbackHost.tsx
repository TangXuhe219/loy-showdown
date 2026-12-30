/**
 * 对局结束后的轻量反馈抽样 Host（2026-12-25 · 产品化数据回流）
 *
 * 时机（用户口径）：
 * - 监听 `loy:battle-record-saved`（覆盖本地 AI / 左右互搏 / 在线对战）；对局结束后**立即**弹邀请；
 * - 若对局总结首局询问弹窗正在出现（auto 关闭且未问过），等它关闭事件后再弹，避免双弹窗叠加；
 * - 仅登录 + 已同意当前隐私政策（policyVersion 当前、无需重同意）才弹；频率按账号本地记录
 *   （见 service/postBattleFeedback.ts）。
 * - 问题在用户点「愿意」之前就已在后台准备好：先用本局对局记录生成兜底问题（毫秒级），
 *   同时异步读取已保存的 AI 对局总结，有总结时改为「AI 总结关键点 × 分歧」问题；
 *   总结稍后生成完（BATTLE_SUMMARY_UPDATED_EVENT）且用户尚未输入时再刷新。
 * - 提交走既有 `/feedback`（feedback_type=other，正文含问题/回答/回合，env_info 带 battleId/回合）。
 *
 * ✅ 符合 L1-003（仅 UI 编排）、L1-005（经 API/store）、L1-014（全局 Host）
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { BATTLE_RECORD_SAVED_EVENT, getBattleRecord } from '../../data/battleRecordStore';
import { BATTLE_SUMMARY_UPDATED_EVENT, loadBattleSummary } from '../../data/battleSummaryStore';
import { useAuthStore } from '../../stores/authStore';
import { useBattleSettingsStore } from '../../stores/battleSettingsStore';
import { PRIVACY_POLICY_VERSION, usePrivacyConsentStore } from '../../stores/privacyConsentStore';
import { BATTLE_SUMMARY_ASK_DISMISSED_EVENT, hasAskedBattleSummary } from '../../service/battleSummaryAsk';
import {
  buildPostBattleFeedbackQuestion,
  buildRecordFeedbackQuestion,
  readPostBattleDivergenceTurns,
  isFeedbackPromptEligible,
  loadPostBattleFeedbackState,
  loadPendingFeedback,
  noteFeedbackPromptShown,
  savePendingFeedback,
  type PostBattleFeedbackQuestion,
} from '../../service/postBattleFeedback';
import { declinePostBattleFeedback, submitPostBattleFeedback } from '../../service/postBattleFeedbackSubmit';

type Phase = 'invite' | 'question' | 'thanks';

function ModalShell({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <div
      data-testid={testId}
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: 'rgba(0,0,0,0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: spacing.lg,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 420,
          background: colors.surface,
          borderRadius: borderRadius.xl,
          boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
          padding: spacing.xl,
        }}
      >
        {children}
      </div>
    </div>
  );
}

export default function PostBattleFeedbackHost() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [phase, setPhase] = useState<Phase | null>(null);
  const [question, setQuestion] = useState<PostBattleFeedbackQuestion | null>(null);
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accountIdRef = useRef<string | null>(null);
  const currentBattleRef = useRef<string | null>(null);
  const preparedRef = useRef<PostBattleFeedbackQuestion | null>(null);
  const deferredBattleRef = useRef<string | null>(null);
  const promptedBattlesRef = useRef<Set<string>>(new Set());
  const answerRef = useRef('');
  answerRef.current = answer;
  const phaseRef = useRef<Phase | null>(phase);
  phaseRef.current = phase;

  const canPromptNow = useCallback((): boolean => {
    const consent = usePrivacyConsentStore.getState();
    return (
      consent.loaded &&
      consent.consented &&
      consent.policyVersion === PRIVACY_POLICY_VERSION &&
      !consent.needsReconsent
    );
  }, []);

  const refreshQuestionFromSummary = useCallback(async (battleId: string, accountId: string): Promise<void> => {
    const battle = getBattleRecord(battleId) ?? getBattleRecord(`gb_${battleId}`);
    if (!battle) return;
    try {
      const rec = await loadBattleSummary(battleId);
      if (!rec?.review) return;
      const q = buildPostBattleFeedbackQuestion(battle, rec.review, readPostBattleDivergenceTurns());
      if (!q) return;
      if (currentBattleRef.current !== battleId || accountIdRef.current !== accountId) return;
      preparedRef.current = q;
      // 邀请阶段只更新预生成；问题阶段若用户尚未输入可刷新为更优问题
      if (phaseRef.current === 'question' && answerRef.current.trim() === '') setQuestion(q);
    } catch {
      /* 总结不可用：保留记录兜底问题 */
    }
  }, []);

  const startInvite = useCallback(
    (battleId: string, accountId: string): void => {
      if (promptedBattlesRef.current.has(battleId)) return;
      if (!canPromptNow()) return;
      const now = Date.now();
      if (!isFeedbackPromptEligible(loadPostBattleFeedbackState(accountId), now)) return;
      const battle = getBattleRecord(battleId) ?? getBattleRecord(`gb_${battleId}`);
      if (!battle) return;
      const base = buildRecordFeedbackQuestion(battle, readPostBattleDivergenceTurns());
      if (!base) return;
      promptedBattlesRef.current.add(battleId);
      noteFeedbackPromptShown(accountId, now);
      accountIdRef.current = accountId;
      currentBattleRef.current = battleId;
      preparedRef.current = base;
      setQuestion(base);
      setAnswer('');
      setError(null);
      setPhase('invite');
      // 后台预生成：有已保存 AI 总结则替换为总结锚定问题；没有则等总结生成完事件再刷新
      void refreshQuestionFromSummary(battleId, accountId);
    },
    [canPromptNow, refreshQuestionFromSummary],
  );

  const tryStartForBattle = useCallback(
    (battleId: string): void => {
      const account = useAuthStore.getState().account;
      if (!account) return;
      if (!canPromptNow()) return;
      // 2026-12-30：已有待答反馈（未答完的旧问题）⇒ 不叠加新邀请，先答完旧的
      if (loadPendingFeedback(account.id)) return;
      const now = Date.now();
      if (!isFeedbackPromptEligible(loadPostBattleFeedbackState(account.id), now)) return;
      const auto = useBattleSettingsStore.getState().autoBattleSummary;
      if (!auto && !hasAskedBattleSummary(account.id)) {
        // 对局总结首局询问将弹出：让路，等它关闭后再弹反馈
        deferredBattleRef.current = battleId;
        return;
      }
      startInvite(battleId, account.id);
    },
    [canPromptNow, startInvite],
  );

  useEffect(() => {
    const onSaved = (ev: Event): void => {
      const battleId = (ev as CustomEvent<{ battleId?: string } | undefined>).detail?.battleId;
      if (!battleId) return;
      tryStartForBattle(battleId);
    };
    const onAskDismissed = (): void => {
      const battleId = deferredBattleRef.current;
      deferredBattleRef.current = null;
      if (battleId) tryStartForBattle(battleId);
    };
    const onSummaryUpdated = (ev: Event): void => {
      const battleId = (ev as CustomEvent<{ battleId?: string } | undefined>).detail?.battleId;
      const accountId = accountIdRef.current;
      if (!battleId || !accountId || battleId !== currentBattleRef.current) return;
      void refreshQuestionFromSummary(battleId, accountId);
    };
    window.addEventListener(BATTLE_RECORD_SAVED_EVENT, onSaved);
    window.addEventListener(BATTLE_SUMMARY_ASK_DISMISSED_EVENT, onAskDismissed);
    window.addEventListener(BATTLE_SUMMARY_UPDATED_EVENT, onSummaryUpdated);
    return () => {
      window.removeEventListener(BATTLE_RECORD_SAVED_EVENT, onSaved);
      window.removeEventListener(BATTLE_SUMMARY_ASK_DISMISSED_EVENT, onAskDismissed);
      window.removeEventListener(BATTLE_SUMMARY_UPDATED_EVENT, onSummaryUpdated);
    };
  }, [tryStartForBattle, refreshQuestionFromSummary]);

  // 2026-12-30 恢复待答反馈（「回看记录后回不去」修复）：路由变化/首挂载时，若存在
  // 未过期 pending 且当前不在该对局的详情页（详情页由页面内答题卡承接，避免双 UI），
  // 就把问题弹窗恢复出来（回填草稿）。恢复不走 isFeedbackPromptEligible——是同一次
  // 提问的续答，不是新邀请。刷新/重启应用后同样生效（pending 在 localStorage）。
  useEffect(() => {
    if (phaseRef.current !== null) return;
    const account = useAuthStore.getState().account;
    if (!account) return;
    const pending = loadPendingFeedback(account.id);
    if (!pending) return;
    if (location.pathname === `/battles/${encodeURIComponent(pending.question.battleId)}`) return;
    accountIdRef.current = account.id;
    currentBattleRef.current = pending.question.battleId;
    preparedRef.current = pending.question;
    promptedBattlesRef.current.add(pending.question.battleId);
    setQuestion(pending.question);
    setAnswer(pending.answerDraft);
    setError(null);
    setPhase('question');
  }, [location.pathname]);

  const closePrompt = useCallback(() => {
    setPhase(null);
    setQuestion(null);
    setAnswer('');
    setError(null);
    setSubmitting(false);
    currentBattleRef.current = null;
    accountIdRef.current = null;
    preparedRef.current = null;
  }, []);

  const handleDecline = useCallback(() => {
    const accountId = accountIdRef.current;
    if (accountId) declinePostBattleFeedback(accountId);
    closePrompt();
  }, [closePrompt]);

  const handleAccept = useCallback(() => {
    const q = preparedRef.current;
    if (q) {
      setQuestion(q);
      // 2026-12-30：接受即落 pending——此后回看跳详情页 / 关应用重开都能续答
      const accountId = accountIdRef.current;
      if (accountId) savePendingFeedback(accountId, q, '');
    }
    setPhase('question');
  }, []);

  const questionText = question ? t(question.questionKey, question.questionParams) : '';

  /** 输入即同步草稿到 pending（卡片/弹窗两个 UI 共用同一份，跳转与恢复无缝续答）。 */
  const handleAnswerChange = useCallback(
    (value: string) => {
      setAnswer(value);
      const accountId = accountIdRef.current;
      const q = question;
      if (accountId && q) savePendingFeedback(accountId, q, value);
    },
    [question],
  );

  const handleSubmit = useCallback(async () => {
    const q = question;
    const accountId = accountIdRef.current;
    const text = answer.trim();
    if (!q || !accountId || !text || submitting) return;
    setSubmitting(true);
    setError(null);
    const result = await submitPostBattleFeedback(accountId, q, t(q.questionKey, q.questionParams), text);
    setSubmitting(false);
    if (result === 'submitted') {
      setPhase('thanks');
    } else {
      setError(t('post_battle_feedback_error'));
    }
  }, [answer, question, submitting, t]);

  const handleViewRecord = useCallback(() => {
    const q = question;
    if (!q) return;
    // 2026-12-30：回看前把草稿写回 pending（**不清 pending**）⇒ 详情页答题卡/后续恢复可续答；
    // 旧实现 closePrompt 直接销毁问题态 + 频率门已写 7 天 ⇒ 用户看完回放再也无法作答。
    const accountId = accountIdRef.current;
    if (accountId) savePendingFeedback(accountId, q, answerRef.current);
    closePrompt();
    navigate(`/battles/${encodeURIComponent(q.battleId)}?${q.linkQuery}`);
  }, [closePrompt, navigate, question]);

  if (!phase) return null;

  const titleStyle = { ...typography.h3, color: colors.text, margin: 0 } as const;
  const bodyStyle = { ...typography.bodySmall, color: colors.textSecondary, lineHeight: 1.7 } as const;

  if (phase === 'invite') {
    return (
      <ModalShell testId="post_battle_feedback_invite">
        <div style={titleStyle}>{t('post_battle_feedback_invite_title')}</div>
        <div style={{ ...bodyStyle, marginTop: spacing.sm }}>{t('post_battle_feedback_invite_body')}</div>
        <div style={{ display: 'flex', gap: spacing.sm, justifyContent: 'flex-end', marginTop: spacing.lg }}>
          <button
            type="button"
            data-testid="post_battle_feedback_later"
            onClick={handleDecline}
            style={{
              border: 'none',
              background: 'transparent',
              color: colors.textSecondary,
              ...typography.bodySmall,
              cursor: 'pointer',
              padding: '8px 12px',
              borderRadius: borderRadius.ctrl,
            }}
          >
            {t('post_battle_feedback_later')}
          </button>
          <button
            type="button"
            data-testid="post_battle_feedback_accept"
            onClick={handleAccept}
            style={{
              border: 'none',
              background: colors.primary,
              color: colors.onPrimary,
              ...typography.bodySmall,
              fontWeight: 600,
              cursor: 'pointer',
              padding: '8px 16px',
              borderRadius: borderRadius.ctrl,
            }}
          >
            {t('post_battle_feedback_accept')}
          </button>
        </div>
        <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.sm }}>
          {t('post_battle_feedback_invite_hint')}
        </div>
      </ModalShell>
    );
  }

  if (phase === 'question' && question) {
    const range = question.turnStart !== question.turnEnd;
    const tag = question.source === 'summary'
      ? t('post_battle_feedback_tag_summary')
      : t('post_battle_feedback_tag_record');
    return (
      <ModalShell testId="post_battle_feedback_question">
        <div style={titleStyle}>{t('post_battle_feedback_question_title')}</div>
        <div
          style={{
            marginTop: spacing.sm,
            padding: `${spacing.md}px ${spacing.md}px`,
            borderRadius: borderRadius.ctrl,
            background: colors.backgroundSecondary,
            ...typography.bodySmall,
            color: colors.text,
            lineHeight: 1.65,
            whiteSpace: 'pre-wrap',
          }}
        >
          <div style={{ ...typography.caption, color: colors.primary, fontWeight: 600, marginBottom: spacing.xs }}>
            {tag} · {range ? `${question.turnStart}–${question.turnEnd}` : question.turnStart}
          </div>
          {questionText}
        </div>
        <button
          type="button"
          data-testid="post_battle_feedback_view_record"
          onClick={handleViewRecord}
          style={{
            marginTop: spacing.sm,
            border: 'none',
            background: 'transparent',
            padding: 0,
            color: colors.primaryHover,
            ...typography.caption,
            cursor: 'pointer',
            textDecoration: 'underline',
          }}
        >
          {range
            ? t('post_battle_feedback_view_record_range', { start: question.turnStart, end: question.turnEnd })
            : t('post_battle_feedback_view_record', { turn: question.turnStart })}
        </button>
        <textarea
          data-testid="post_battle_feedback_answer"
          value={answer}
          onChange={(e) => handleAnswerChange(e.target.value)}
          placeholder={t('post_battle_feedback_placeholder')}
          maxLength={500}
          style={{
            width: '100%',
            minHeight: 88,
            marginTop: spacing.sm,
            padding: '10px 12px',
            borderRadius: borderRadius.ctrl,
            border: `1px solid ${colors.borderStrong}`,
            background: colors.surface,
            color: colors.text,
            ...typography.bodySmall,
            resize: 'vertical',
            boxSizing: 'border-box',
          }}
        />
        {error && (
          <div data-testid="post_battle_feedback_error" style={{ ...typography.caption, color: colors.error, marginTop: spacing.xs }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', gap: spacing.sm, justifyContent: 'flex-end', marginTop: spacing.md }}>
          <button
            type="button"
            data-testid="post_battle_feedback_skip"
            onClick={handleDecline}
            disabled={submitting}
            style={{
              border: 'none',
              background: 'transparent',
              color: colors.textSecondary,
              ...typography.bodySmall,
              cursor: submitting ? 'default' : 'pointer',
              padding: '8px 12px',
              borderRadius: borderRadius.ctrl,
            }}
          >
            {t('post_battle_feedback_skip')}
          </button>
          <button
            type="button"
            data-testid="post_battle_feedback_submit"
            onClick={() => void handleSubmit()}
            disabled={submitting || answer.trim() === ''}
            style={{
              border: 'none',
              background: colors.primary,
              color: colors.onPrimary,
              ...typography.bodySmall,
              fontWeight: 600,
              cursor: submitting || answer.trim() === '' ? 'default' : 'pointer',
              opacity: submitting || answer.trim() === '' ? 0.6 : 1,
              padding: '8px 16px',
              borderRadius: borderRadius.ctrl,
            }}
          >
            {submitting ? t('post_battle_feedback_submitting') : t('post_battle_feedback_submit')}
          </button>
        </div>
      </ModalShell>
    );
  }

  return (
    <ModalShell testId="post_battle_feedback_thanks">
      <div style={titleStyle}>{t('post_battle_feedback_thanks_title')}</div>
      <div style={{ ...bodyStyle, marginTop: spacing.sm }}>{t('post_battle_feedback_thanks_body')}</div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: spacing.lg }}>
        <button
          type="button"
          data-testid="post_battle_feedback_ok"
          onClick={closePrompt}
          style={{
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            ...typography.bodySmall,
            fontWeight: 600,
            cursor: 'pointer',
            padding: '8px 16px',
            borderRadius: borderRadius.ctrl,
          }}
        >
          {t('post_battle_feedback_ok')}
        </button>
      </div>
    </ModalShell>
  );
}
