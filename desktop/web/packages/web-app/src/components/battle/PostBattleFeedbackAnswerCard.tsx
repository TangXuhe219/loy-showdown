/**
 * 赛后反馈 · 详情页答题卡（2026-12-30 · 「回看记录后回不去」修复批）
 *
 * 场景：问题弹窗点「回看这局第 N 回合的记录」跳到对局详情页后，用户想先看回放再作答。
 * 旧实现问题态随导航销毁且频率门已写 7 天 ⇒ 永远答不了（实机 2026-12-29 用户反馈）。
 *
 * 形态：全局 fixed 悬浮卡（右下角，zIndex 低于弹窗），仅当**当前路由 = pending 对局的
 * 详情页**时渲染（同一条 pathname 判断与 Host 恢复弹窗互补：详情页给卡片、其他页恢复
 * 弹窗，双 UI 不同屏）。可收起成小药丸；草稿输入即同步 pending（与弹窗共享同一份）；
 * 提交/跳过走 postBattleFeedbackSubmit 共享通道（提交成功 toast + 卡片消失）。
 *
 * 挂载：App 层 `<Routes>` 外（Router 内），不进 BattleDetailPage（详情页零改动，
 * L1-016 隔离变化点）。路由匹配用 location.pathname 解析（Routes 外拿不到 useParams）。
 *
 * ✅ 符合 L1-003（仅渲染编排）、L1-005（提交经共享 service/api）、L1-007/008（令牌与键集中）、
 *    L2-011（提交/跳过单点复用）、L2-018（视觉变量全取令牌）
 */
import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { useAuthStore } from '../../stores/authStore';
import { loadPendingFeedback, savePendingFeedback, type PostBattleFeedbackPending } from '../../service/postBattleFeedback';
import { declinePostBattleFeedback, submitPostBattleFeedback } from '../../service/postBattleFeedbackSubmit';
import { useToast } from '@loyshowdown/shared-ui';

/** `/battles/<id>` 路由解析（Routes 外无 useParams；与 handleViewRecord 的 encodeURIComponent 对齐）。 */
function battleIdFromPathname(pathname: string): string | null {
  const m = pathname.match(/^\/battles\/([^/]+)/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export default function PostBattleFeedbackAnswerCard() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const location = useLocation();
  const accountId = useAuthStore((s) => s.account?.id ?? null);

  const [pending, setPending] = useState<PostBattleFeedbackPending | null>(null);
  const [matchesRoute, setMatchesRoute] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 路由变化 / 账号变化时重读 pending（Host 弹窗在别的页答完/跳过后，回本页即消失）。
  // 匹配判断与 setPending 用**同一次读取**的结果，避免首挂载 stale-state 竞态。
  useEffect(() => {
    if (!accountId) {
      setPending(null);
      setMatchesRoute(false);
      return;
    }
    const loaded = loadPendingFeedback(accountId);
    const pathBattleId = battleIdFromPathname(location.pathname);
    setPending(loaded);
    setMatchesRoute(pathBattleId !== null && loaded !== null && pathBattleId === loaded.question.battleId);
  }, [location.pathname, accountId]);

  const question = pending?.question ?? null;
  const visible = matchesRoute && pending !== null && question !== null;

  const clearLocal = useCallback(() => {
    setPending(null);
    setMatchesRoute(false);
    setError(null);
    setSubmitting(false);
    setCollapsed(false);
  }, []);

  const handleSubmit = useCallback(async () => {
    if (!accountId || !question || !pending || submitting) return;
    if (pending.answerDraft.trim() === '') return;
    setSubmitting(true);
    setError(null);
    const result = await submitPostBattleFeedback(
      accountId,
      question,
      t(question.questionKey, question.questionParams),
      pending.answerDraft,
    );
    setSubmitting(false);
    if (result === 'submitted') {
      toast(t('post_battle_feedback_thanks_title'), 'success');
      clearLocal();
    } else {
      setError(t('post_battle_feedback_error'));
    }
  }, [accountId, clearLocal, pending, question, submitting, t, toast]);

  const handleSkip = useCallback(() => {
    if (!accountId) return;
    declinePostBattleFeedback(accountId);
    clearLocal();
  }, [accountId, clearLocal]);

  const handleDraftChange = useCallback(
    (value: string) => {
      if (!accountId || !question) return;
      savePendingFeedback(accountId, question, value);
      setPending((cur) => (cur ? { ...cur, answerDraft: value } : cur));
    },
    [accountId, question],
  );

  if (!visible || !question || !pending) return null;

  const range = question.turnStart !== question.turnEnd;
  const tag =
    question.source === 'summary' ? t('post_battle_feedback_tag_summary') : t('post_battle_feedback_tag_record');

  // 收起态：右下角小药丸（触摸目标 ≥40，对齐 HarmonyOS 规范）
  if (collapsed) {
    return (
      <button
        type="button"
        data-testid="post_battle_feedback_card_expand"
        aria-label={t('post_battle_feedback_card_title')}
        onClick={() => setCollapsed(false)}
        style={{
          position: 'fixed',
          right: spacing.lg,
          bottom: spacing.lg,
          zIndex: 1200,
          display: 'inline-flex',
          alignItems: 'center',
          gap: spacing.xs,
          minHeight: 40,
          padding: `8px ${spacing.md}`,
          border: 'none',
          background: colors.primary,
          color: colors.onPrimary,
          ...typography.bodySmall,
          fontWeight: 600,
          cursor: 'pointer',
          boxShadow: '0 6px 18px rgba(0,0,0,0.22)',
          borderRadius: borderRadius.round,
        }}
      >
        <ChevronUp size={16} aria-hidden="true" />
        {t('post_battle_feedback_card_title')}
      </button>
    );
  }

  return (
    <div
      data-testid="post_battle_feedback_card"
      style={{
        position: 'fixed',
        right: spacing.lg,
        bottom: spacing.lg,
        zIndex: 1200,
        width: 360,
        maxWidth: 'calc(100vw - 32px)',
        background: colors.surface,
        borderRadius: borderRadius.xl,
        boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
        padding: spacing.lg,
      }}
    >
      {/* 标题行 + 收起 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
        <div style={{ ...typography.h3, color: colors.text, margin: 0 }}>{t('post_battle_feedback_card_title')}</div>
        <button
          type="button"
          data-testid="post_battle_feedback_card_collapse"
          aria-label={t('post_battle_feedback_card_collapse')}
          onClick={() => setCollapsed(true)}
          disabled={submitting}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 40,
            height: 40,
            border: 'none',
            background: 'transparent',
            color: colors.textSecondary,
            cursor: 'pointer',
            borderRadius: borderRadius.ctrl,
          }}
        >
          <ChevronDown size={18} aria-hidden="true" />
        </button>
      </div>

      {/* 问题（来源标签 · 回合 + 问题文本，与弹窗同源同 key） */}
      <div
        style={{
          marginTop: spacing.sm,
          padding: spacing.md,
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
        {t(question.questionKey, question.questionParams)}
      </div>

      <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.sm }}>
        {t('post_battle_feedback_card_hint')}
      </div>

      <textarea
        data-testid="post_battle_feedback_card_answer"
        value={pending.answerDraft}
        onChange={(e) => handleDraftChange(e.target.value)}
        placeholder={t('post_battle_feedback_placeholder')}
        maxLength={500}
        style={{
          width: '100%',
          minHeight: 72,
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
        <div data-testid="post_battle_feedback_card_error" style={{ ...typography.caption, color: colors.error, marginTop: spacing.xs }}>
          {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: spacing.sm, justifyContent: 'flex-end', marginTop: spacing.md }}>
        <button
          type="button"
          data-testid="post_battle_feedback_card_skip"
          onClick={handleSkip}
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
          data-testid="post_battle_feedback_card_submit"
          onClick={() => void handleSubmit()}
          disabled={submitting || pending.answerDraft.trim() === ''}
          style={{
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            ...typography.bodySmall,
            fontWeight: 600,
            cursor: submitting || pending.answerDraft.trim() === '' ? 'default' : 'pointer',
            opacity: submitting || pending.answerDraft.trim() === '' ? 0.6 : 1,
            padding: '8px 16px',
            borderRadius: borderRadius.ctrl,
          }}
        >
          {submitting ? t('post_battle_feedback_submitting') : t('post_battle_feedback_submit')}
        </button>
      </div>
    </div>
  );
}
