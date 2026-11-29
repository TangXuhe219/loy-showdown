/**
 * 我的数据修正提案页（对齐 Flutter MyProposalsPage；P1-2 提案工作流 Web 侧）。
 *
 * 实际实现效果：
 * - 状态筛选 chips：全部 / pending / reviewing / approved / applied / rejected / withdrawn
 * - 提案卡片：#ID + 状态色标 + 目标类型/ID + 字段变更数 + 创建时间（共享 DataProposalCard）
 * - 展开详情：字段变更（字段/原值/新值）+ 理由 + 来源引用 + 审核信息（reviewer/comment）
 * - 撤回：仅 pending 显示「撤回」，二次确认后调用 dataProposalsApi.withdraw
 * - 空态 / 加载 / 错误兜底；未登录由父级路由守卫处理（页面内仍做引导）
 *
 * A4 时间线整合（2026-09-05）：卡片组件提取至 components/DataProposalCard.tsx，
 * 「反馈页 → 我的提交」Tab 的时间线复用同一卡片；本路由保留为直达入口。
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 dataProposalsApi 收口）、L1-007/008（shared-ui tokens）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, SectionTitle, useToast, ConfirmModal, borderRadius } from '@loyshowdown/shared-ui';
import { dataProposalsApi, type DataProposal } from '../api/dataProposals';
import { useAuthStore } from '../stores/authStore';
import DataProposalCard from '../components/DataProposalCard';

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 我的数据提案页。 */
export default function MyDataProposalsPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [proposals, setProposals] = useState<DataProposal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  /** 撤回确认弹窗（替代 window.confirm） */
  const [withdrawReq, setWithdrawReq] = useState<ConfirmRequest | null>(null);

  const load = () => {
    setError(null);
    dataProposalsApi
      .listMine()
      .then(setProposals)
      .catch(() => setError(t('data_proposal_load_failed')));
  };

  useEffect(load, []);

  /** 撤回（ConfirmModal 二次确认）。 */
  const handleWithdraw = (id: number) => {
    setWithdrawReq({
      title: t('data_proposal_withdraw'),
      message: t('data_proposal_withdraw_confirm'),
      confirmText: t('data_proposal_withdraw'),
      onConfirm: () => {
        void (async () => {
          try {
            await dataProposalsApi.withdraw(id);
            toast(t('data_proposal_withdraw_ok'), 'success');
            load();
          } catch {
            toast(t('data_proposal_withdraw_failed'), 'error');
          }
        })();
      },
    });
  };

  // 状态筛选 chips（对齐 Flutter 全部/待审核/已通过/已拒绝/已应用/已撤回）。
  const filters = ['all', 'pending', 'reviewing', 'approved', 'applied', 'rejected', 'withdrawn'];
  const filtered = statusFilter === 'all'
    ? (proposals ?? [])
    : (proposals ?? []).filter((p) => p.status === statusFilter);

  return (
    <div style={{ padding: spacing.xl, maxWidth: 960, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.md }}>
        <SectionTitle title={t('data_proposal_my_title')} />
        <div style={{ display: 'flex', gap: 8 }}>
          {/* 手动刷新（对齐 Flutter AppBar refresh IconButton：独立页面的辅助交互） */}
          <button
            data-testid="my_proposals_refresh"
            onClick={load}
            style={{ padding: '8px 16px', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
          >
            ↻ {t('refresh')}
          </button>
          <button
            onClick={() => navigate('/data-proposals/submit')}
            style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primary, color: colors.onPrimary, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
          >
            ＋ {t('data_proposal_submit_btn')}
          </button>
        </div>
      </div>

      {/* 状态筛选 */}
      <div style={{ display: 'flex', gap: 6, marginBottom: spacing.md, flexWrap: 'wrap' }}>
        {filters.map((f) => (
          <button
            key={f}
            onClick={() => setStatusFilter(f)}
            style={{
              padding: '6px 14px',
              borderRadius: borderRadius.round,
              border: 'none',
              fontSize: 12,
              background: statusFilter === f ? colors.primary : colors.surfaceSecondaryStrong,
              color: statusFilter === f ? '#FFFFFF' : colors.textSecondary,
              cursor: 'pointer',
            }}
          >
            {t(`data_proposal_filter_${f}`)}
          </button>
        ))}
      </div>

      {!account ? (
        <div style={{ padding: spacing.xl, textAlign: 'center' }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>🔒</div>
          <div style={{ color: colors.textSecondary, fontSize: 13, marginBottom: spacing.md }}>{t('proposal_list_login_confirm')}</div>
          <button onClick={() => navigate('/login')} style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 13, cursor: 'pointer' }}>
            {t('login')}
          </button>
        </div>
      ) : error ? (
        <div style={{ padding: spacing.xl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, fontSize: 13, marginBottom: spacing.md }}>{error}</div>
          <button onClick={load} style={{ padding: '8px 18px', borderRadius: borderRadius.round, border: 'none', background: colors.primarySoft, color: colors.primary, fontSize: 13, cursor: 'pointer' }}>
            {t('leaderboard_retry')}
          </button>
        </div>
      ) : proposals === null ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>
      ) : filtered.length === 0 ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>📋</div>
          {t('data_proposal_empty')}
        </div>
      ) : (
        <div>
          {filtered.map((p) => (
            <DataProposalCard key={p.id} p={p} onWithdraw={handleWithdraw} t={t} />
          ))}
        </div>
      )}

      {/* 撤回确认弹窗（对齐 confirm_dialog.dart 形态） */}
      <ConfirmModal
        open={withdrawReq !== null}
        title={withdrawReq?.title ?? ''}
        message={withdrawReq?.message ?? ''}
        confirmText={withdrawReq?.confirmText ?? t('confirm')}
        cancelText={t('cancel')}
        onConfirm={() => {
          withdrawReq?.onConfirm();
          setWithdrawReq(null);
        }}
        onClose={() => setWithdrawReq(null)}
      />
    </div>
  );
}
