/**
 * 我的提交统一时间线（对齐 Flutter lib/pages/my_submissions_timeline_page.dart；A4/BUG-5）。
 *
 * 实际实现效果：
 * - 同时拉取 feedbackApi.getMyFeedbacks（反馈列表）+ dataProposalsApi.listMine（提案列表）
 * - 合并为统一时间线，按创建时间倒序排列
 * - 类型筛选 chips：全部 / 反馈 / 提案
 * - 反馈卡片：#ID + 类型标签 + 状态标签 + 描述 + 创建时间；管理员备注、可能重复标记；
 *   pending_verification 状态可「确认已解决 / 未解决」
 * - 提案卡片：复用 DataProposalCard（展开详情 + 撤回）
 * - 手动刷新（refreshToken 变化时亦重拉，供提交成功后同步时间线）
 *
 * 设计决策：
 * - 无路由/无标题壳，作为 FeedbackPage「我的提交」Tab 的可嵌入视图（父级保证已登录）
 * - 提案卡片不复制实现，直接复用 MyDataProposalsPage 提取出的 DataProposalCard
 *
 * ✅ 符合 L1-002（API 层收口）、L1-003（UI 仅渲染）、L1-007/008（shared-ui tokens）
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, useToast, ConfirmModal, borderRadius } from '@loyshowdown/shared-ui';
import {
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_TYPE_LABELS,
  feedbackApi,
  type FeedbackItem,
} from '../api/feedback';
import { dataProposalsApi, type DataProposal } from '../api/dataProposals';
import { useAuthStore } from '../stores/authStore';
import DataProposalCard, { fmtTime } from './DataProposalCard';

/** 类型筛选（对齐 Flutter _TimelineFilter：全部/反馈/提案） */
type TimelineFilter = 'all' | 'feedback' | 'proposal';

/** 统一时间线条目（可辨识联合，类型安全的混合渲染） */
type TimelineEntry =
  | { kind: 'feedback'; sortKey: string; item: FeedbackItem }
  | { kind: 'proposal'; sortKey: string; item: DataProposal };

/** 反馈状态 → 标签色（对齐 Flutter _FeedbackStatusTag 语义色） */
function feedbackStatusColor(status: FeedbackItem['status']): string {
  switch (status) {
    case 'pending':
    case 'pending_verification':
      return colors.warning;
    case 'in_progress':
      return colors.primary;
    default:
      return colors.textTertiary;
  }
}

/** 时间线中的反馈卡片（对齐 Flutter _FeedbackCard） */
function FeedbackCard({
  item,
  onConfirm,
  onReopen,
  t,
}: {
  item: FeedbackItem;
  onConfirm: (id: number) => void;
  onReopen: (id: number) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const statusColor = feedbackStatusColor(item.status);
  return (
    <div
      style={{
        background: colors.surface,
        borderRadius: borderRadius.xl,
        border: `1px solid ${colors.border}`,
        padding: 14,
        marginBottom: spacing.sm,
      }}
    >
      {/* 头部：#ID + 类型标签 + 状态标签 + 时间 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>#{item.id}</span>
        <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: borderRadius.round, background: colors.primarySoft, color: colors.primary }}>
          {t(FEEDBACK_TYPE_LABELS[item.feedback_type] ?? '') || item.feedback_type}
        </span>
        <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: borderRadius.round, background: colors.surfaceSecondaryStrong, color: statusColor }}>
          {t(FEEDBACK_STATUS_LABELS[item.status] ?? '') || item.status}
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: colors.textTertiary }}>
          {fmtTime(item.created_at)}
        </span>
      </div>
      {/* 描述 */}
      <p
        style={{
          ...typography.bodySmall,
          color: colors.textSecondary,
          margin: '8px 0 0',
          display: '-webkit-box',
          WebkitLineClamp: 3,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}
      >
        {item.description}
      </p>
      {/* 管理员备注 */}
      {item.admin_note && (
        <div
          style={{
            marginTop: spacing.sm,
            padding: '8px 10px',
            borderRadius: borderRadius.md,
            background: colors.surfaceSecondary,
            fontSize: 12,
            color: colors.textTertiary,
          }}
        >
          {t('feedback_admin_note', { note: item.admin_note })}
        </div>
      )}
      {/* 操作按钮（仅 pending_verification） */}
      {item.status === 'pending_verification' && (
        <div style={{ display: 'flex', gap: 8, marginTop: spacing.md }}>
          <button
            onClick={() => onConfirm(item.id)}
            style={{ flex: 1, padding: '8px 0', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('feedback_confirm_resolved')}
          </button>
          <button
            onClick={() => onReopen(item.id)}
            style={{ flex: 1, padding: '8px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: 'transparent', color: colors.textSecondary, fontSize: 12, cursor: 'pointer' }}
          >
            {t('feedback_unresolved')}
          </button>
        </div>
      )}
      {/* 可能重复标记 */}
      {item.possible_duplicate_of != null && (
        <div style={{ marginTop: 6, fontSize: 12, color: colors.warning }}>
          {t('feedback_possible_duplicate', { id: item.possible_duplicate_of })}
        </div>
      )}
    </div>
  );
}

/** 我的提交统一时间线视图（父级保证已登录）。 */
export default function SubmissionsTimeline({ refreshToken }: { refreshToken: number }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const account = useAuthStore((s) => s.account);
  const [filter, setFilter] = useState<TimelineFilter>('all');
  const [feedbacks, setFeedbacks] = useState<FeedbackItem[]>([]);
  const [proposals, setProposals] = useState<DataProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** 撤回确认弹窗（替代 window.confirm） */
  const [withdrawReq, setWithdrawReq] = useState<null | { id: number }>(null);

  const load = useCallback(async () => {
    if (!account) return;
    setLoading(true);
    setError(null);
    try {
      const [fb, pp] = await Promise.all([
        feedbackApi.getMyFeedbacks(1, 50).then((r) => r.feedbacks),
        dataProposalsApi.listMine(),
      ]);
      setFeedbacks(fb);
      setProposals(pp);
    } catch (e) {
      setError(t('feedback_load_list_failed', { message: (e as Error).message }));
    } finally {
      setLoading(false);
    }
  }, [account, t]);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  /** 确认反馈已解决。 */
  const confirmFeedback = async (id: number) => {
    try {
      await feedbackApi.confirmFeedback(id);
      void load();
    } catch {
      toast(t('feedback_operation_failed', { message: '' }), 'error');
    }
  };

  /** 反馈未解决（重新打开）。 */
  const reopenFeedback = async (id: number) => {
    try {
      await feedbackApi.reopenFeedback(id);
      void load();
    } catch {
      toast(t('feedback_operation_failed', { message: '' }), 'error');
    }
  };

  /** 撤回提案（ConfirmModal 二次确认，与 MyDataProposalsPage 同流程）。 */
  const withdrawProposal = (id: number) => {
    setWithdrawReq({ id });
  };

  const doWithdraw = async (id: number) => {
    try {
      await dataProposalsApi.withdraw(id);
      toast(t('data_proposal_withdraw_ok'), 'success');
      void load();
    } catch {
      toast(t('data_proposal_withdraw_failed'), 'error');
    }
  };

  // 合并 + 类型筛选 + 按创建时间倒序。
  const entries: TimelineEntry[] = [];
  if (filter === 'all' || filter === 'feedback') {
    entries.push(...feedbacks.map((item) => ({ kind: 'feedback' as const, sortKey: item.created_at, item })));
  }
  if (filter === 'all' || filter === 'proposal') {
    entries.push(...proposals.map((item) => ({ kind: 'proposal' as const, sortKey: item.created_at, item })));
  }
  entries.sort((a, b) => (a.sortKey < b.sortKey ? 1 : -1));

  const filters: TimelineFilter[] = ['all', 'feedback', 'proposal'];

  return (
    <div>
      {/* 类型筛选 chips + 刷新 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: spacing.md }}>
        {filters.map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            style={{
              padding: '6px 14px',
              borderRadius: borderRadius.round,
              border: 'none',
              fontSize: 12,
              background: filter === f ? colors.primary : colors.surfaceSecondaryStrong,
              color: filter === f ? '#FFFFFF' : colors.textSecondary,
              cursor: 'pointer',
            }}
          >
            {t(`timeline_filter_${f}`)}
          </button>
        ))}
        <button
          onClick={() => void load()}
          disabled={loading}
          style={{ marginLeft: 'auto', padding: '6px 14px', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 12, cursor: loading ? 'wait' : 'pointer' }}
        >
          {t('refresh')}
        </button>
      </div>

      {/* 时间线主体（loading / error / empty / data） */}
      {loading ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          {t('feedback_loading')}
        </div>
      ) : error ? (
        <div style={{ padding: spacing.xl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, fontSize: 13, marginBottom: spacing.md }}>{error}</div>
          <button
            onClick={() => void load()}
            style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 13, cursor: 'pointer' }}
          >
            {t('retry')}
          </button>
        </div>
      ) : entries.length === 0 ? (
        <div style={{ padding: '80px 0 0', textAlign: 'center' }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>📥</div>
          <div style={{ ...typography.body, fontWeight: 600, color: colors.textSecondary }}>
            {t('feedback_empty_title')}
          </div>
          <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 6, whiteSpace: 'pre-line' }}>
            {t('feedback_empty_hint')}
          </div>
        </div>
      ) : (
        entries.map((entry) =>
          entry.kind === 'feedback' ? (
            <FeedbackCard
              key={`fb-${entry.item.id}`}
              item={entry.item}
              onConfirm={confirmFeedback}
              onReopen={reopenFeedback}
              t={t}
            />
          ) : (
            <DataProposalCard
              key={`pp-${entry.item.id}`}
              p={entry.item}
              onWithdraw={withdrawProposal}
              t={t}
            />
          ),
        )
      )}

      {/* 撤回确认弹窗（对齐 confirm_dialog.dart 形态） */}
      <ConfirmModal
        open={withdrawReq !== null}
        title={t('data_proposal_withdraw')}
        message={t('data_proposal_withdraw_confirm')}
        confirmText={t('data_proposal_withdraw')}
        cancelText={t('cancel')}
        onConfirm={() => {
          if (withdrawReq) void doWithdraw(withdrawReq.id);
          setWithdrawReq(null);
        }}
        onClose={() => setWithdrawReq(null)}
      />
    </div>
  );
}
