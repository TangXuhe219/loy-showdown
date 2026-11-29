/**
 * 忘记密码页（对齐 Flutter ForgotPasswordPage）
 * - 顶部说明卡片：通过绑定邮箱验证码重置密码（验证码 5 分钟有效，单次使用）
 * - 邮箱输入 + 发送验证码（服务端真实邮件投递；限流 60s×1 / 每日 10 次）
 * - 验证码 + 新密码 + 确认密码
 * - 提交『重置密码』：POST /auth/reset-password；成功后旧会话全部失效，需重新登录
 *
 * 端点（M6/M7）：POST /auth/email/send-reset-code（M7 真实投递）+ /auth/reset-password
 * 错误映射：mail_send_failed 服务不可用 / rate_limited 60 秒限 / daily_limit_exceeded 每日上限
 * ✅ 符合 L1-003（UI 仅渲染，数据存储 authApi 收口） */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, HarmonyCard, CountdownButton, borderRadius } from '@loyshowdown/shared-ui';
import { authApi } from '../api/auth';
import { CodeInput } from '../components/CodeInput';

/** 忘记密码？*/
export default function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  /** 发送验证码错误映射（服务端 {error} 错误码 → 用户文案，对齐 Flutter 契约） */
  function mapSendCodeError(e: unknown): string {
    const data = (e as { response?: { data?: { error?: string } } }).response?.data;
    switch (data?.error) {
      case 'rate_limited':
        return t('settings_rate_limited');
      case 'daily_limit_exceeded':
        return t('settings_daily_limit');
      case 'mail_send_failed':
        return t('settings_mail_unavailable');
      case 'invalid_email':
        return t('settings_invalid_email');
      default:
        return t('settings_code_send_failed');
    }
  }

  /** 发送验证码（服务端真实投递；返回 true 通知 CountdownButton 启动 60s 冷却，限流失败按错误码提示） */
  const sendCode = async (): Promise<boolean> => {
    const target = email.trim();
    if (!target) {
      setError(t('forgot_email_placeholder'));
      return false;
    }
    setError(null);
    try {
      await authApi.sendResetCode(target);
      return true;
    } catch (e) {
      setError(mapSendCodeError(e));
      return false;
    }
  };

  /** 提交重置（服务端校验验证码；成功后旧会话失效*/
  const handleSubmit = async () => {
    const target = email.trim();
    if (!target || !code.trim() || !newPassword || !confirmPassword) {
      setError(t('forgot_err_fields_required'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('forgot_err_password_mismatch'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await authApi.resetPassword(target, code.trim(), newPassword);
      setSuccess(true);
    } catch (e) {
      // 400 = 验证码无效或已过期（服务端统一不区分，防枚举）
      if (e && typeof e === 'object' && 'response' in e && (e as { response?: { status?: number } }).response?.status === 400) {
        setError(t('forgot_err_code_invalid'));
      } else {
        setError(t('forgot_err_reset_failed'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '10px 12px',
    borderRadius: borderRadius.md,
    border: `1px solid ${colors.border}`,
    background: colors.surface,
    color: colors.text,
    fontSize: 14,
    boxSizing: 'border-box',
  };

  if (success) {
    return (
      <div style={{ padding: spacing.xl }}>
        <h1 data-testid="forgot_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
          {t('forgot_title')}
        </h1>
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div data-testid="forgot_success" style={{ ...typography.body, color: colors.success }}>
            {t('forgot_reset_success')}
          </div>
        </HarmonyCard>
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl, maxWidth: 480, margin: '0 auto' }}>
      <h1 data-testid="forgot_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('forgot_title')}
      </h1>

      {/* 顶部说明卡片（对齐 Flutter _IntroCard） */}
      <HarmonyCard style={{ marginBottom: spacing.lg, background: colors.primarySoft }}>
        <div data-testid="forgot_intro" style={{ display: 'flex', gap: spacing.sm, alignItems: 'flex-start' }}>
          <span style={{ fontSize: 18, flexShrink: 0 }}>ℹ️</span>
          <div>
            <div style={{ ...typography.body, fontWeight: 600, color: colors.text, fontSize: 15 }}>
              {t('forgot_intro_title')}
            </div>
            <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: 4 }}>
              {t('forgot_intro_body')}
            </div>
          </div>
        </div>
      </HarmonyCard>

      {/* 邮箱输入 */}
      <label style={{ display: 'block', ...typography.bodySmall, color: colors.textSecondary, marginBottom: 6 }}>{t('forgot_email_label')}</label>
      <input
        data-testid="email_input"
        type="email"
        placeholder={t('forgot_email_placeholder')}
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        style={inputStyle}
      />
      <div style={{ height: spacing.lg }} />

      {/* 验证码输入 + 发送按钮（CountdownButton 统一 60s 冷却，对齐 harmony_countdown_button） */}
      <label style={{ display: 'block', ...typography.bodySmall, color: colors.textSecondary, marginBottom: 6 }}>{t('forgot_code_label')}</label>
      <div style={{ display: 'flex', gap: spacing.sm }}>
        <CodeInput testId="code_input" ariaLabel={t('forgot_code_label')} value={code} onChange={setCode} />
        <CountdownButton
          testId="send_code"
          onPressed={sendCode}
          idleLabel={t('forgot_send_code')}
          resendLabel={t('common_resend_code')}
        />
      </div>
      <div style={{ height: spacing.lg }} />

      {/* 新密码+ 确认密码 */}
      <label style={{ display: 'block', ...typography.bodySmall, color: colors.textSecondary, marginBottom: 6 }}>{t('forgot_new_password_label')}</label>
      <input
        data-testid="new_password_input"
        type="password"
        placeholder={t('forgot_new_password_placeholder')}
        value={newPassword}
        onChange={(e) => setNewPassword(e.target.value)}
        style={inputStyle}
      />
      <div style={{ height: spacing.lg }} />
      <label style={{ display: 'block', ...typography.bodySmall, color: colors.textSecondary, marginBottom: 6 }}>{t('forgot_confirm_password_label')}</label>
      <input
        data-testid="confirm_password_input"
        type="password"
        placeholder={t('forgot_confirm_password_placeholder')}
        value={confirmPassword}
        onChange={(e) => setConfirmPassword(e.target.value)}
        style={inputStyle}
      />
      <div style={{ height: spacing.xl }} />

      {/* 提交按钮 */}
      <button
        data-testid="submit_reset"
        onClick={handleSubmit}
        disabled={submitting}
        style={{
          width: '100%',
          padding: '14px 0',
          borderRadius: borderRadius.round,
          border: 'none',
          background: colors.primary,
          color: '#fff',
          fontSize: 16,
          fontWeight: 600,
          cursor: submitting ? 'default' : 'pointer',
          opacity: submitting ? 0.6 : 1,
        }}
      >
        {submitting ? t('loading') : t('forgot_reset_button')}
      </button>

      {/* 错误提示 */}
      {error && (
        <div data-testid="forgot_error" style={{ ...typography.bodySmall, color: colors.error, marginTop: spacing.sm }}>
          {error}
        </div>
      )}
    </div>
  );
}
