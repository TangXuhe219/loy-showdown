/**
 * ConfirmModal — 统一确认对话框（对齐 Flutter lib/widgets/confirm_dialog.dart confirmDelete）。
 *
 * Flutter 端以 confirmDelete(title, message) 收口各页 showDialog + AlertDialog 删除确认
 * （取消 + 危险色确认钮）；Web 端对应收口各页 window.confirm（原生弹窗无法样式化/无 i18n）。
 *
 * 形态（对齐 AlertDialog）：
 * - 标题 + 正文 + 底部动作区（右对齐：取消 + 危险主钮）
 * - 复用 Modal（焦点陷阱 / Esc 关闭 / 遮罩点击关闭）
 * - 确认钮 danger 填充色（colors.error），语义对齐 confirmDelete 的 error foregroundColor
 *
 * 消费方（session AS 2026-09-09）：DexCommentSection / ArticleDetailPage / CommentThreadPage /
 * MyDataProposalsPage / SubmissionsTimeline / selfCombat.BattlePhase；
 * PetBuildEditPage 等其余 window.confirm 残点由后续会话按同形态替换。
 */

import React, { type ReactNode } from 'react';
import { colors, spacing, typography } from '../theme/tokens';
import { Modal } from './Modal';

export interface ConfirmModalProps {
  /** Whether the dialog is visible */
  open: boolean;
  /** 对话框标题（如"删除队伍"） */
  title: string;
  /** 确认信息（如 '确定删除"xxx"吗？'） */
  message: ReactNode;
  /** 确认按钮文案（语义随场景：删除 / 拉黑 / 前往登录 / 确定） */
  confirmText: string;
  /** 取消按钮文案（默认「取消」） */
  cancelText?: string;
  /** 确认进行中（禁用双钮，防重复提交） */
  loading?: boolean;
  /** 确认回调 */
  onConfirm: () => void;
  /** 取消/关闭回调（Esc、遮罩、取消钮） */
  onClose: () => void;
  /** 传给底层 Modal 的最大宽度 */
  maxWidth?: number;
}

/** 统一确认对话框：标题 + 正文 + 取消 + 危险主钮（对齐 confirmDelete 统一形态）。 */
export function ConfirmModal({
  open,
  title,
  message,
  confirmText,
  cancelText = '取消',
  loading = false,
  onConfirm,
  onClose,
  maxWidth = 360,
}: ConfirmModalProps): React.ReactElement | null {
  return (
    <Modal open={open} onClose={loading ? () => {} : onClose} title={title} maxWidth={maxWidth}>
      <div style={{ ...typography.body, color: colors.text, lineHeight: 1.7, whiteSpace: 'pre-line' }}>
        {message}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.lg }}>
        <button
          type="button"
          onClick={onClose}
          disabled={loading}
          style={{
            padding: '8px 18px',
            borderRadius: 999,
            border: `1px solid ${colors.border}`,
            background: 'transparent',
            color: colors.textSecondary,
            fontSize: 13,
            fontWeight: 600,
            cursor: loading ? 'default' : 'pointer',
          }}
        >
          {cancelText}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={loading}
          style={{
            padding: '8px 18px',
            borderRadius: 999,
            border: 'none',
            background: colors.error,
            color: '#FFFFFF', /* @theme-fixed: 错误底上的固定白字（error 双模式均为高饱和红） */
            fontSize: 13,
            fontWeight: 600,
            cursor: loading ? 'default' : 'pointer',
            opacity: loading ? 0.6 : 1,
          }}
        >
          {confirmText}
        </button>
      </div>
    </Modal>
  );
}
