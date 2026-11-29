/**
 * Bug 上报弹窗（对齐 Flutter BugReportDialog · 网页版）
 *
 * - 场景分类下拉（7 类，对齐 Flutter BugReportCategory 枚举与中文标签）+ 问题描述（必填）
 * - 提交禁用态（描述为空 / 提交中）
 * - 会话O 2026-09-08：接通服务端链路 POST /bug-reports（api/bugReport.ts，契约同 Flutter
 *   BugReportSubmitRequest；需登录态）——成功展示服务端 message；失败/未登录降级为
 *   「分类 + 描述 + 对局快照」复制到剪贴板（保留原降级路径，对齐检查表 互搏-40）
 * - 成功态（已提交 + 关闭）；失败态（可重试 / 降级剪贴板）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、UI 规范（Modal 弹窗/3 色约束）
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, Modal, borderRadius } from '@loyshowdown/shared-ui';
import { submitBugReport, type BugReportCategory } from '../../api/bugReport';
import { getAccessToken } from '../../stores/authStore';
import { copyToClipboard as copyToClipboardSafe } from '../../utils/clipboard';
import { payloadToText, type BattleFeedbackPayload } from '../../data/battleFeedbackPayload';

/** 场景分类（value 对齐服务端/Flutter 枚举存储值；labelKey 对齐 Flutter 中文显示名） */
const BUG_CATEGORIES: Array<{ value: BugReportCategory; labelKey: string }> = [
  { value: 'skill_effect', labelKey: 'bug_report_category_skill_effect' },
  { value: 'damage_calculation', labelKey: 'bug_report_category_damage_calculation' },
  { value: 'status_effect', labelKey: 'bug_report_category_status_effect' },
  { value: 'trait_trigger', labelKey: 'bug_report_category_trait_trigger' },
  { value: 'combo_transmission', labelKey: 'bug_report_category_combo_transmission' },
  { value: 'defense_response', labelKey: 'bug_report_category_defense_response' },
  { value: 'other', labelKey: 'bug_report_category_other' },
];

/** Bug 上报弹窗
 *
 * `payload`（ADR-337）：对战页构建的完整复现载荷（`loy-battle-feedback/v1`）。
 * 给了就随请求带走（服务端落 `feedback.env_info`，admin 已按 JSON 渲染）；
 * 不给则退回旧的 `snapshotText` 行为（互搏页现状）。
 */
export function BugReportDialog({
  snapshotText,
  payload,
  onClose,
}: {
  snapshotText: string;
  payload?: BattleFeedbackPayload | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [category, setCategory] = useState<BugReportCategory>(BUG_CATEGORIES[0].value);
  const [desc, setDesc] = useState('');
  const [submitting, setSubmitting] = useState(false);
  /** 提交结果态（title + detail；服务端成功 / 降级剪贴板共用） */
  const [done, setDone] = useState<{ title: string; detail: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = desc.trim().length > 0 && !submitting;

  /** 降级路径：复制「分类 + 描述 + 复现载荷」到剪贴板（未登录/服务端提交失败时）。
   *  ADR-337：剪贴板统一走 utils/clipboard.ts（三层降级），不再直接调 navigator（无降级会静默失败）。 */
  const copyToClipboard = async () => {
    const categoryLabel = t(BUG_CATEGORIES.find((c) => c.value === category)?.labelKey ?? 'bug_report_category_other');
    const bodyText = payload ? payloadToText(payload) : snapshotText;
    const text = `${t('bug_report_clip_header')}\n${t('bug_report_clip_category')}${categoryLabel}\n${t('bug_report_clip_desc')}${desc.trim()}\n\n${t('bug_report_clip_snapshot')}\n${bodyText}`;
    const ok = await copyToClipboardSafe(text);
    if (!ok) throw new Error('clipboard unavailable');
  };

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      // 已登录：走服务端链路（对齐 Flutter POST /bug-reports）；对局快照随 turn_logs_json 透传
      if (getAccessToken()) {
        try {
          const res = await submitBugReport({
            category,
            description: desc.trim(),
            turnLogsJson: payload ? JSON.stringify(payload.turns) : snapshotText,
            // ADR-337：完整复现载荷（构建身份 + 引擎指纹 + 回合事件 + 最终快照）
            envInfo: payload ? payloadToText(payload) : null,
          });
          setDone({ title: t('bug_report_submitted_title'), detail: res.message || t('bug_report_success') });
          setSubmitting(false);
          return;
        } catch {
          // 服务端提交失败 → 落降级剪贴板（提示中说明，用户仍可粘贴反馈）
          try {
            await copyToClipboard();
            setDone({ title: t('bug_report_copied_title'), detail: t('bug_report_copied_server_fail') });
          } catch {
            setError(t('bug_report_clipboard_unavailable'));
          }
          setSubmitting(false);
          return;
        }
      }
      // 未登录：剪贴板降级（服务端需登录态，与 Flutter requireAuth 一致）
      await copyToClipboard();
      setDone({ title: t('bug_report_copied_title'), detail: t('bug_report_copied_not_logged_in') });
    } catch {
      setError(t('bug_report_copy_failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={t('bug_report_title')} maxWidth={460}>
      {done ? (
        <div style={{ textAlign: 'center', padding: spacing.lg }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>✅</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: colors.text, marginBottom: 4 }}>{done.title}</div>
          <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: spacing.md }}>{done.detail}</div>
          <button onClick={onClose} style={btnPrimary()}>
            {t('close')}
          </button>
        </div>
      ) : (
        <>
          {/* 场景分类（对齐 Flutter HarmonySelect） */}
          <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('bug_report_category_label')}</div>
          <select
            data-testid="bug_category"
            value={category}
            onChange={(e) => setCategory(e.target.value as BugReportCategory)}
            style={{
              width: '100%',
              padding: '8px 12px',
              borderRadius: borderRadius.r10,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              fontSize: 13,
              color: colors.text,
              outline: 'none',
              marginBottom: spacing.md,
              boxSizing: 'border-box',
            }}
          >
            {BUG_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {t(c.labelKey)}
              </option>
            ))}
          </select>

          {/* 问题描述（必填） */}
          <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{t('bug_report_description')}</div>
          <textarea
            data-testid="bug_desc"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder={t('bug_report_placeholder')}
            rows={4}
            style={{
              width: '100%',
              padding: '8px 12px',
              borderRadius: borderRadius.r10,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              fontSize: 13,
              color: colors.text,
              outline: 'none',
              resize: 'vertical',
              boxSizing: 'border-box',
              marginBottom: spacing.md,
            }}
          />

          {/* 失败可重试 */}
          {error && (
            <div data-testid="bug_error" style={{ fontSize: 12, color: colors.error, background: tint(colors.error, 8), borderRadius: borderRadius.md, padding: '6px 10px', marginBottom: spacing.md }}>
              {error}
            </div>
          )}

          <div style={{ display: 'flex', gap: spacing.sm }}>
            <button data-testid="bug_cancel" onClick={onClose} disabled={submitting} style={btnSecondary()}>
              {t('cancel')}
            </button>
            <button data-testid="bug_submit" onClick={submit} disabled={!canSubmit} style={btnPrimary()}>
              {submitting ? t('bug_report_submitting') : t('bug_report_submit')}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

function btnPrimary(): React.CSSProperties {
  return {
    flex: 1,
    padding: '10px 0',
    borderRadius: borderRadius.r10,
    border: 'none',
    background: colors.primary,
    color: '#fff',
    fontSize: 14,
    fontWeight: 600,
    cursor: 'pointer',
  };
}

function btnSecondary(): React.CSSProperties {
  return {
    flex: 1,
    padding: '10px 0',
    borderRadius: borderRadius.r10,
    border: `1px solid ${colors.borderStrong}`,
    background: colors.surface,
    color: colors.textSecondary,
    fontSize: 14,
    fontWeight: 600,
    cursor: 'pointer',
  };
}
