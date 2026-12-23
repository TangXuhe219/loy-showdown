/**
 * 反馈页（对齐 Flutter FeedbackPage 双 Tab 结构；A4/BUG-5 时间线整合）
 *
 * 结构（对照 Flutter feedback_page.dart）：
 * - Tab1「提交反馈」：类型选择 + 描述 + 截图（≤5 张，单张 ≤2MB，base64 内联上传）
 * - Tab2「我的提交」：统一时间线（反馈 + 数据提案合并排序 + 类型筛选），
 *   组件化为 components/SubmissionsTimeline.tsx（替代原页内「我的反馈」列表）
 * - 登录门禁：未登录显示登录引导（对齐 Flutter _buildLoginRequired）
 * - 提交成功后 bump refreshToken，切到「我的提交」Tab 即见最新记录
 *
 * 契约对齐服务端 /feedback（2026-08-24）：feedback_type / description / env_info / screenshots[]
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens）、L1-014（状态在全局容器） */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Info } from 'lucide-react';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { useAuthStore } from '../stores/authStore';
// 细粒度撤回开关：反馈/截图上送（A6/A7）关闭后停止收集截图
import { useRevokeSettingsStore } from '../stores/revokeSettingsStore';
import {
  FEEDBACK_TYPE_LABELS,
  feedbackApi,
  type FeedbackType,
} from '../api/feedback';
import SubmissionsTimeline from '../components/SubmissionsTimeline';
import AppMessage, { appMessage } from '../components/AppMessage';
import { resolvePlatform } from '../data/eventQueueStore';
// ADR-365：一键日志包上传（桌面端打包→/log-uploads；浏览器端显式不支持）
import { LogUploadError, isDesktopRuntime, uploadLogBundle } from '../api/logUpload';

const MAX_SCREENSHOTS = 5;
const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;

/** Tauri 运行时探测（web 构建零依赖；同 damageCore 的 __TAURI_INTERNALS__ 口径）。 */
type TauriInternals = {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
};

/** 桌面端当前/最近一局 battle_ledger 状态；web/未捕获时返回 null。 */
async function currentLedgerInfo(): Promise<unknown | null> {
  if (typeof window === 'undefined') return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!internals?.invoke) return null;
  try {
    const raw = await internals.invoke('battle_ledger_info');
    if (typeof raw === 'string') return JSON.parse(raw);
    return raw ?? null;
  } catch {
    return null;
  }
}

type Tab = 'submit' | 'mine';

export default function FeedbackPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const account = useAuthStore((s) => s.account);
  // 细粒度撤回：反馈/截图上送关闭不收割不附带截图（A6/A7 停收集）
  const feedbackScreenshot = useRevokeSettingsStore((s) => s.feedbackScreenshot);
  // ADR-523：官方消息「查看对话」深链 → /feedback?tab=mine&feedback=<id>（切到我的提交并自动展开该反馈）。
  const tabParam = searchParams.get('tab');
  const feedbackParam = searchParams.get('feedback');
  const focusFeedbackId = feedbackParam && /^\d+$/.test(feedbackParam) ? Number(feedbackParam) : null;
  const [tab, setTab] = useState<Tab>(tabParam === 'mine' || focusFeedbackId != null ? 'mine' : 'submit');
  useEffect(() => {
    if (tabParam === 'mine' || focusFeedbackId != null) setTab('mine');
  }, [tabParam, focusFeedbackId]);
  // 默认数据错误（对齐 Flutter feedback_page.dart:149 FeedbackType.dataError）
  const [type, setType] = useState<FeedbackType>('data_error');
  const [description, setDescription] = useState('');
  const [screenshots, setScreenshots] = useState<{ name: string; data: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  // S20：提交/校验提示统一走全局 AppMessage（对齐 Flutter feedback_page 全部 AppMessage.show）
  // 提交/操作成功后 bump，「我的提交」时间线随之重拉
  const [refreshToken, setRefreshToken] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ADR-365：一键日志包（桌面端）。编号回显在卡片里，用户把编号发给开发者即可。
  const [logNote, setLogNote] = useState('');
  const [logIncludeLedger, setLogIncludeLedger] = useState(true);
  const [logIncludeSnapshot, setLogIncludeSnapshot] = useState(true);
  const [logUploading, setLogUploading] = useState(false);
  const [logUploadId, setLogUploadId] = useState<string | null>(null);

  const pickScreenshots = (files: FileList | null) => {
    if (!files) return;
    const accepted = Array.from(files).slice(0, MAX_SCREENSHOTS);
    if (accepted.length > MAX_SCREENSHOTS) {
      appMessage.show(t('feedback_screenshot_too_many'), { type: 'error' });
    }
    const next: { name: string; data: string }[] = [];
    accepted.forEach((file) => {
      if (file.size > MAX_SCREENSHOT_BYTES) {
        appMessage.show(t('feedback_screenshot_too_large', { name: file.name }), { type: 'error' });
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const base64 = String(reader.result).split(',')[1] ?? '';
        next.push({ name: file.name, data: base64 });
        setScreenshots((prev) => (prev.length + next.length > MAX_SCREENSHOTS ? prev : [...prev, ...next]));
        next.length = 0;
      };
      reader.readAsDataURL(file);
    });
  };

  const removeScreenshot = (index: number) =>
    setScreenshots((prev) => prev.filter((_, i) => i !== index));

  const submit = async () => {
    if (!account) {
      appMessage.show(t('feedback_login_required'), { type: 'error' });
      return;
    }
    if (!description.trim()) {
      appMessage.show(t('feedback_description_required'), { type: 'error' });
      return;
    }
    setSubmitting(true);
    try {
      // 2026-10-18 Beta：反馈必须能对应到本局账本（桌面端；web 返回 null）。
      const ledger = await currentLedgerInfo();
      const env: Record<string, unknown> = {
        platform: resolvePlatform(),
        user_agent: navigator.userAgent,
        url: window.location.href,
      };
      if (ledger) env.ledger = ledger;
      const envInfo = JSON.stringify(env);
      const result = await feedbackApi.submitFeedback({
        feedback_type: type,
        description: description.trim(),
        env_info: envInfo,
        screenshots: feedbackScreenshot && screenshots.length
          ? screenshots.map((s) => ({ data: s.data, filename: s.name }))
          : undefined,
      });
      // 成功提示（对齐 Flutter：可能重复反馈时以去重提示为准，AppMessage 新消息顶掉旧消息）
      if (result.possible_duplicate_of != null) {
        appMessage.show(t('feedback_possible_duplicate', { id: result.possible_duplicate_of }), { type: 'success' });
      } else {
        appMessage.show(result.message || t('feedback_submit_success'), { type: 'success' });
      }
      setDescription('');
      setScreenshots([]);
      setRefreshToken((v) => v + 1);
    } catch (e) {
      appMessage.show(t('feedback_submit_failed', { message: (e as Error).message }), { type: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * ADR-365：一键日志包上传。
   * 失败按错误码分文案（未登录 / 未开通内测 / 包过大 / 其它），不吞错误。
   */
  const uploadLogs = async () => {
    if (!account) {
      appMessage.show(t('feedback_login_required'), { type: 'error' });
      return;
    }
    setLogUploading(true);
    setLogUploadId(null);
    try {
      const result = await uploadLogBundle({
        note: logNote.trim(),
        source: 'feedback',
        includeLedger: logIncludeLedger,
        includeSnapshot: logIncludeSnapshot,
      });
      setLogUploadId(result.uploadId);
      appMessage.show(t('feedback_log_ok', { id: result.uploadId }), { type: 'success' });
    } catch (e) {
      if (e instanceof LogUploadError) {
        const key =
          e.code === 'unsupported'
            ? 'feedback_log_unsupported'
            : e.code === 'not_entitled'
              ? 'feedback_log_not_entitled'
              : e.code === 'too_large'
                ? 'feedback_log_too_large'
                : 'feedback_log_failed';
        appMessage.show(
          key === 'feedback_log_failed' ? t(key, { message: e.detail }) : t(key),
          { type: 'error' },
        );
      } else {
        appMessage.show(t('feedback_log_failed', { message: String(e) }), { type: 'error' });
      }
    } finally {
      setLogUploading(false);
    }
  };

  // 登录门禁（对齐 Flutter _buildLoginRequired）。
  if (!account) {
    return (
      <div style={{ padding: spacing.xl, maxWidth: 720, margin: '0 auto', textAlign: 'center' }}>
        <div style={{ fontSize: 38, marginBottom: spacing.md }}>🔒</div>
        <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
          {t('feedback_login_required_title')}
        </div>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: 6 }}>
          {t('feedback_login_required_desc')}
        </div>
        <button
          onClick={() => navigate('/login')}
          style={{
            marginTop: spacing.lg,
            padding: '10px 24px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: '#fff',
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {t('feedback_go_login')}
        </button>
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl, maxWidth: 720, margin: '0 auto' }}>
      <h1 style={{ ...typography.h2, color: colors.text, marginBottom: spacing.md }}>{t('feedback_title')}</h1>

      {/* ── 顶部 Tab（提交反馈 / 我的提交，对齐 Flutter HarmonyTabBar） ── */}
      <div
        style={{
          display: 'flex',
          gap: 6,
          marginBottom: spacing.lg,
          padding: 4,
          borderRadius: borderRadius.round,
          background: colors.surfaceSecondaryStrong,
          width: 'fit-content',
        }}
      >
        {(['submit', 'mine'] as Tab[]).map((key) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            style={{
              padding: '8px 20px',
              borderRadius: borderRadius.round,
              border: 'none',
              fontSize: 13,
              fontWeight: tab === key ? 600 : 400,
              background: tab === key ? colors.surface : 'transparent',
              color: tab === key ? colors.primary : colors.textSecondary,
              cursor: 'pointer',
            }}
          >
            {key === 'submit' ? t('feedback_tab_submit') : t('feedback_tab_mine')}
          </button>
        ))}
      </div>

      {/* ── Tab1：提交反馈 ── */}
      {tab === 'submit' && (
        <div>
          <div
            style={{
              background: colors.surface,
              borderRadius: borderRadius.xl,
              border: `1px solid ${colors.border}`,
              padding: spacing.lg,
              marginBottom: spacing.lg,
            }}
          >
            <div style={{ marginBottom: spacing.md }}>
              <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: 8 }}>{t('feedback_type')}</div>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as FeedbackType)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: borderRadius.lg,
                  border: `1px solid ${colors.border}`,
                  background: colors.background,
                  color: colors.text,
                  fontSize: 14,
                }}
              >
                {(Object.keys(FEEDBACK_TYPE_LABELS) as FeedbackType[]).map((k) => (
                  <option key={k} value={k}>
                    {t(FEEDBACK_TYPE_LABELS[k])}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ marginBottom: spacing.md }}>
              <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: 8 }}>{t('feedback_description')}</div>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={5}
                maxLength={2000}
                placeholder={t('feedback_description_placeholder')}
                style={{
                  width: '100%',
                  padding: 12,
                  borderRadius: borderRadius.lg,
                  border: `1px solid ${colors.border}`,
                  background: colors.background,
                  color: colors.text,
                  fontSize: 14,
                  resize: 'vertical',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            {feedbackScreenshot ? (
              <div style={{ marginBottom: spacing.md }}>
                <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: 8 }}>
                  {t('feedback_screenshot_count', { current: screenshots.length, max: MAX_SCREENSHOTS })}
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  hidden
                  onChange={(e) => {
                    pickScreenshots(e.target.files);
                    e.target.value = '';
                  }}
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={screenshots.length >= MAX_SCREENSHOTS}
                  style={{
                    padding: '8px 16px',
                    borderRadius: borderRadius.lg,
                    border: 'none',
                    background: colors.primary,
                    color: '#fff',
                    fontSize: 14,
                    cursor: screenshots.length >= MAX_SCREENSHOTS ? 'not-allowed' : 'pointer',
                    opacity: screenshots.length >= MAX_SCREENSHOTS ? 0.5 : 1,
                  }}
                >
                  + {t('feedback_add_screenshot')}
                </button>
                {screenshots.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                    {screenshots.map((s, i) => (
                      <span
                        key={`${s.name}-${i}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '4px 10px',
                          borderRadius: borderRadius.round,
                          background: colors.background,
                          border: `1px solid ${colors.border}`,
                          fontSize: 12,
                          color: colors.text,
                        }}
                      >
                        {s.name}
                        <button
                          onClick={() => removeScreenshot(i)}
                          style={{ border: 'none', background: 'none', cursor: 'pointer', color: colors.textSecondary }}
                        >
                          ✕
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ marginBottom: spacing.md, ...typography.caption, color: colors.textSecondary }}>
                {t('feedback_screenshot_closed')}
              </div>
            )}

            {/* 环境快照提示（对齐 Flutter feedback_page.dart _buildEnvInfoHint 灰底提示卡；
                文案按 web 实际附带项 platform/user_agent/url 而非 App 的设备型号/网络状态） */}
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: spacing.xs,
                padding: spacing.md,
                borderRadius: borderRadius.md,
                background: colors.surfaceSecondary,
                marginBottom: spacing.lg,
              }}
              data-testid="feedback_env_hint"
            >
              <Info size={18} style={{ color: colors.textTertiary, flexShrink: 0, marginTop: 1 }} />
              <span style={{ ...typography.caption, color: colors.textTertiary, lineHeight: 1.5 }}>
                {t('feedback_env_info_hint')}
              </span>
            </div>

            <button
              onClick={submit}
              disabled={submitting}
              style={{
                padding: '10px 20px',
                borderRadius: borderRadius.lg,
                border: 'none',
                background: colors.accent,
                color: '#fff',
                fontSize: 15,
                fontWeight: 600,
                cursor: submitting ? 'not-allowed' : 'pointer',
                opacity: submitting ? 0.6 : 1,
              }}
            >
              {submitting ? t('feedback_submitting') : t('feedback_submit_button')}
            </button>
          </div>

          {/* ── ADR-365：一键日志包（仅桌面端；浏览器读不到本地日志） ── */}
          {isDesktopRuntime() && (
            <div
              data-testid="feedback_log_upload"
              style={{
                background: colors.surface,
                borderRadius: borderRadius.xl,
                border: `1px solid ${colors.border}`,
                padding: spacing.lg,
                marginBottom: spacing.lg,
              }}
            >
              <div style={{ ...typography.body, fontWeight: 600, marginBottom: 6 }}>{t('feedback_log_title')}</div>
              <div style={{ ...typography.caption, color: colors.textSecondary, lineHeight: 1.6, marginBottom: spacing.md }}>
                {t('feedback_log_desc')}
              </div>
              <textarea
                value={logNote}
                onChange={(e) => setLogNote(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder={t('feedback_log_note_placeholder')}
                style={{
                  width: '100%',
                  padding: 10,
                  borderRadius: borderRadius.lg,
                  border: `1px solid ${colors.border}`,
                  background: colors.background,
                  color: colors.text,
                  fontSize: 13,
                  resize: 'vertical',
                  boxSizing: 'border-box',
                  marginBottom: spacing.sm,
                }}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, ...typography.caption, color: colors.textSecondary }}>
                <input
                  type="checkbox"
                  checked={logIncludeLedger}
                  onChange={(e) => setLogIncludeLedger(e.target.checked)}
                />
                {t('feedback_log_include_ledger')}
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, ...typography.caption, color: colors.textSecondary, marginBottom: spacing.md }}>
                <input
                  type="checkbox"
                  checked={logIncludeSnapshot}
                  onChange={(e) => setLogIncludeSnapshot(e.target.checked)}
                />
                {t('feedback_log_include_snapshot')}
              </label>
              <button
                onClick={uploadLogs}
                disabled={logUploading}
                style={{
                  padding: '10px 20px',
                  borderRadius: borderRadius.lg,
                  border: 'none',
                  background: colors.primary,
                  color: '#fff',
                  fontSize: 15,
                  fontWeight: 600,
                  cursor: logUploading ? 'not-allowed' : 'pointer',
                  opacity: logUploading ? 0.6 : 1,
                }}
              >
                {logUploading ? t('feedback_log_uploading') : t('feedback_log_button')}
              </button>
              {logUploadId && (
                <div
                  data-testid="feedback_log_upload_id"
                  style={{
                    marginTop: spacing.md,
                    padding: '8px 12px',
                    borderRadius: borderRadius.md,
                    background: colors.surfaceSecondary,
                    ...typography.caption,
                    color: colors.text,
                    fontFamily: 'monospace',
                    wordBreak: 'break-all',
                  }}
                >
                  {t('feedback_log_ok', { id: logUploadId })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── Tab2：我的提交（反馈 + 提案统一时间线） ── */}
      {tab === 'mine' && (
        <SubmissionsTimeline refreshToken={refreshToken} focusFeedbackId={focusFeedbackId} />
      )}

      {/* S20：全局底部临时消息宿主（提交成功/校验提示，对齐 Flutter AppMessage） */}
      <AppMessage />
    </div>
  );
}
