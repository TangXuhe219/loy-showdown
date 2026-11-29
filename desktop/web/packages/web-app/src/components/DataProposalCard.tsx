/**
 * 数据提案卡片（从 MyDataProposalsPage 提取的共享组件；A4 时间线整合复用）。
 *
 * 使用方：
 * - pages/MyDataProposalsPage.tsx：我的提案列表（状态筛选 + 撤回）
 * - components/SubmissionsTimeline.tsx：「我的提交」时间线（反馈+提案合并）
 *
 * 卡片结构（对齐 Flutter my_proposals_page.dart 卡片设计）：
 * - 头部：#ID + 状态色标 + 目标类型/ID + 创建时间（点击展开/收起详情）
 * - 摘要：数据包族/版本 + 字段变更数
 * - 展开详情：字段变更（原值→新值）+ 理由 + 来源引用 + 审核备注 + 撤回按钮（仅 pending）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（shared-ui tokens）
 */
import { useState } from 'react';
import { colors, spacing, typography, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';
import type { DataProposal } from '../api/dataProposals';
import { formatDateTime } from '../utils/datetime';

/** 状态色标（对齐服务端 status 取值；语义色：进行中=primary、通过/已应用=success、拒绝/撤回=error/灰）。 */
export function statusMeta(status: string, t: (key: string) => string): { label: string; color: string } {
  switch (status) {
    case 'pending':
    case 'reviewing':
      return { label: t(`data_proposal_status_${status}`), color: colors.primary };
    case 'approved':
    case 'applied':
      return { label: t(`data_proposal_status_${status}`), color: colors.success };
    case 'rejected':
      return { label: t('data_proposal_status_rejected'), color: colors.error };
    default:
      return { label: t('data_proposal_status_withdrawn'), color: colors.textTertiary };
  }
}

/** 目标类型中文标签。 */
export function targetLabel(type: string, t: (key: string) => string): string {
  switch (type) {
    case 'pet_form':
      return t('data_proposal_target_pet');
    case 'skill':
      return t('data_proposal_target_skill');
    case 'pet_form_skill':
      return t('data_proposal_target_pet_skill');
    default:
      return type;
  }
}

/** 时间格式化（统一 `YYYY年MM月DD日 HH:mm`；SubmissionsTimeline 复用同一实现）。 */
export function fmtTime(iso: string): string {
  return formatDateTime(iso);
}

/** 单条提案卡片（可展开详情）。 */
export default function DataProposalCard({
  p,
  onWithdraw,
  t,
}: {
  p: DataProposal;
  onWithdraw: (id: number) => void;
  t: (key: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const status = statusMeta(p.status, t);
  const changeCount = Array.isArray(p.field_changes) ? p.field_changes.length : 0;

  return (
    <HarmonyCard variant="standard" style={{ padding: '14px 16px', marginBottom: spacing.sm }}>
      <div style={{ cursor: 'pointer' }} onClick={() => setOpen((v) => !v)}>
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: 6, flexWrap: 'wrap' }}>
          <span style={{ ...typography.body, fontWeight: 600, color: colors.text }}>#{p.id}</span>
          <span style={{ fontSize: 11, color: status.color, background: colors.surfaceSecondaryStrong, borderRadius: borderRadius.round, padding: '2px 8px' }}>
            {status.label}
          </span>
          <span style={{ fontSize: 11, color: colors.textTertiary, background: colors.surfaceSecondaryStrong, borderRadius: borderRadius.round, padding: '2px 8px' }}>
            {targetLabel(p.target_type, t)} #{p.target_id}
          </span>
          <span style={{ flex: 1 }} />
          <span style={{ fontSize: 11, color: colors.textTertiary }}>{fmtTime(p.created_at)}</span>
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary }}>
          {t('data_proposal_pack')} {p.pack_family_id} v{p.pack_version} · {t('data_proposal_changes')} {changeCount}
        </div>
      </div>

      {open && (
        <div style={{ marginTop: spacing.sm, paddingTop: spacing.sm, borderTop: `1px solid ${colors.border}` }}>
          {/* 字段变更 */}
          {changeCount > 0 && (
            <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 6 }}>
              {t('data_proposal_field_changes')}
            </div>
          )}
          {Array.isArray(p.field_changes) &&
            p.field_changes.map((c, i) => (
              <div key={i} style={{ fontSize: 12, lineHeight: 1.7, color: colors.text }}>
                <span style={{ color: colors.textSecondary }}>{c.field}:</span>{' '}
                {c.oldValue != null ? (
                  <>
                    <span style={{ color: colors.error, textDecoration: 'line-through' }}>{String(c.oldValue)}</span> →{' '}
                  </>
                ) : (
                  ''
                )}
                <span style={{ color: colors.success }}>{c.newValue != null ? String(c.newValue) : '—'}</span>
              </div>
            ))}
          {/* 理由 / 来源 */}
          <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 6, lineHeight: 1.6 }}>
            {t('data_proposal_reason')}：{p.reason}
          </div>
          <div style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1.6 }}>
            {t('data_proposal_source')}：{p.source_reference}
          </div>
          {/* 审核信息（对齐 Flutter _buildReviewInfo：审核者/审核时间/审核备注） */}
          {(p.reviewer_account_id || p.reviewed_at || p.review_comment) && (
            <div data-testid="proposal_review_info" style={{ marginTop: 6 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>{t('data_proposal_review_info')}</div>
              {p.reviewer_account_id && (
                <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2, wordBreak: 'break-all' }}>
                  {t('data_proposal_reviewer')}：{p.reviewer_account_id}
                </div>
              )}
              {p.reviewed_at && (
                <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                  {t('data_proposal_review_time')}：{fmtTime(p.reviewed_at)}
                </div>
              )}
              {p.review_comment && (
                <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 2, lineHeight: 1.6 }}>
                  {t('data_proposal_review_comment')}：{p.review_comment}
                </div>
              )}
            </div>
          )}
          {/* 应用信息（对齐 Flutter _buildAppliedInfo：应用时间/发布 ID） */}
          {p.applied_at && (
            <div data-testid="proposal_applied_info" style={{ marginTop: 6 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: colors.text }}>{t('data_proposal_applied_info')}</div>
              <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                {t('data_proposal_applied_time')}：{fmtTime(p.applied_at)}
              </div>
              {p.applied_release_id != null && (
                <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                  {t('data_proposal_release_id')}：{p.applied_release_id}
                </div>
              )}
            </div>
          )}
          {/* 撤回（仅 pending） */}
          {p.status === 'pending' && (
            <button
              onClick={() => onWithdraw(p.id)}
              style={{ marginTop: spacing.sm, padding: '6px 16px', borderRadius: borderRadius.round, border: `1px solid ${colors.error}`, background: 'transparent', color: colors.error, fontSize: 12, cursor: 'pointer' }}
            >
              {t('data_proposal_withdraw')}
            </button>
          )}
        </div>
      )}
    </HarmonyCard>
  );
}
