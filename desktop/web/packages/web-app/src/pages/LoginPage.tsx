/**
 * 登录/注册页（对齐 Flutter login_register_page）
 * 结构（对齐 Flutter）：
 * - TabBar 切换「登录」「注册」两个表单（默认登录，对齐 AuthMode.login）
 * - 登录表单：邮箱/用户名 + 密码 + 记住密码勾选框 + 忘记密码？去注册
 * - 注册表单：用户名 + 密码 + 邮箱 + 邮箱验证码（获取验证码 60s 倒计时）+ 同意协议勾选框 + 去登录
 * 功能：
 * - 提交后调用服务端 authApi（JWT token），写入 authStore
 * - 登录成功跳转来源页或 /profile
 * - 注册走「先发送验证码后注册」流程（对齐后端 /auth/email/send-register-code + /auth/register-code）
 * - 记住密码：Web 端用 localStorage 持久化（Flutter 用平台安全存储，Web 特化）
 * ✅ 符合 L1-003（UI 仅渲染，调用 authApi 收口）、L1-005（UI 不直接调 API）、L1-014（状态在全局 authStore）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { colors, spacing, typography, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { authApi } from '../api/auth';
// 每日登录领币（对齐 Flutter daily_login_provider：显式登录/注册成功即 claim）
import { claimDailyLoginCoins } from '../api/dailyLogin';
import { useAuthStore } from '../stores/authStore';
import { usePrivacyConsentStore, PRIVACY_POLICY_VERSION } from '../stores/privacyConsentStore';
// 细粒度撤回开关：记住密码 key 单一来源（撤销时由设置页清除）
import { REMEMBERED_CREDENTIALS_KEY } from '../stores/revokeSettingsStore';
import { safeStorage } from '../utils/safeStorage';
// ADR-027：登录后触发积压上传队列消费（登录后 + 同意态就绪后补传）
import { processUploadQueue } from '../core/battleUploader';
import { flushClientRecordSync } from '../core/clientRecordSync';
import { CodeInput } from '../components/CodeInput';

type Mode = 'login' | 'register';

/** ADR-027：认证成功后刷新隐私同意状态并尝试消费上传队列（失败静默，不影响跳转）：*/
function afterAuth(): void {
  // 先拉取服务端同意状态（异步），再触发队列消费——避免同意未加载即被跳过
  void usePrivacyConsentStore
    .getState()
    .fetchConsent()
    .then(() => processUploadQueue())
    .catch(() => {});
  // ADR-296：登录/注册成功后补传离线期间积压的全模式对局记录（无同意闸）
  void flushClientRecordSync();
}

/** 记住密码存储 key（Web localStorage 仅存用户名，明文密码不落盘；单一来源 revokeSettingsStore） */
const REMEMBER_KEY = REMEMBERED_CREDENTIALS_KEY;

/** 输入框统一样式 */
const inputStyle: React.CSSProperties = {
  padding: '12px 16px',
  borderRadius: borderRadius.lg,
  border: `1px solid ${colors.border}`,
  background: colors.surface,
  fontSize: 15,
  color: colors.text,
  outline: 'none',
  width: '100%',
  boxSizing: 'border-box',
};

/** 表单标签 */
const labelStyle: React.CSSProperties = {
  fontSize: 13,
  color: colors.textSecondary,
  marginBottom: 6,
};

/** 勾选框 */
function CheckRow({
  checked,
  onChange,
  label,
  testId,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: React.ReactNode;
  testId: string;
}) {
  return (
    <label
      data-testid={testId}
      style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}
    >
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ width: 16, height: 16 }} />
      <span style={{ fontSize: 13, color: colors.text }}>{label}</span>
    </label>
  );
}

/** 登录/注册*/
export default function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [mode, setMode] = useState<Mode>('login');

  // ── 登录表单字段 ──
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rememberPassword, setRememberPassword] = useState(false);

  // ── 注册表单字段 ──
  const [regUsername, setRegUsername] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regCode, setRegCode] = useState('');
  // 合规单独同意（PIPL 15）：用户协议与隐私政策分别勾选、分别同意
  const [agreedUserAgreement, setAgreedUserAgreement] = useState(false);
  const [agreedPrivacyPolicy, setAgreedPrivacyPolicy] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [codeCountdown, setCodeCountdown] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const setSession = useAuthStore((s) => s.setSession);
  const { toast } = useToast();

  /** 每日登录领币（登录/注册成功后调用）：仅 awarded 弹提示，已领/失败静默（api 层会话级幂等） */
  const claimDailyCoins = () => {
    void claimDailyLoginCoins().then((awarded) => {
      if (awarded) toast(t('win_daily_coins_toast', { amount: awarded.amount }), 'success');
    });
  };

  /** 来源页（登录后跳回） */
  const from = (location.state as { from?: string } | null)?.from ?? '/profile';

  /** 进入页面时从本地存储预填「记住密码」凭据 */
  useEffect(() => {
    try {
      const raw = localStorage.getItem(REMEMBER_KEY);
      if (!raw) return;
      const c = JSON.parse(raw) as { username?: string; password?: string };
      if (c.username) {
        setUsername(c.username);
        // 安全（2026-08-24）：Web 端仅记住用户名，密码不落盘、不回填（需手动输入）
        // 若读到旧版本遗留的明文密码字段，立即重写存储清除，避免明文密码留在本地
        if (c.password) {
          safeStorage.setItem(REMEMBER_KEY, JSON.stringify({ username: c.username }));
        }
        setRememberPassword(true);
      }
    } catch {
      // 忽略损坏的本地存储
    }
  }, []);

  /** 验证码 60s 倒计时 */
  useEffect(() => {
    if (codeCountdown <= 0) return;
    const timer = setInterval(() => setCodeCountdown((c) => c - 1), 1000);
    return () => clearInterval(timer);
  }, [codeCountdown]);

  const switchMode = (m: Mode) => {
    setMode(m);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'login') {
      await handleLogin();
    } else {
      await handleRegister();
    }
  };

  /** 登录：逐字段非空校验（对齐 Flutter :177-194 validator 文案）+ 调用 authApi.login + 按「记住密码」勾选持久化/擦除凭据 */
  const handleLogin = async () => {
    if (!username.trim()) {
      setError(t('login_err_username_required'));
      return;
    }
    if (!password) {
      setError(t('login_err_password_required'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const session = await authApi.login(username.trim(), password);
      if (rememberPassword) {
        // 安全（2026-08-24）：Web 端仅持久化用户名，明文密码禁止写入本地
        safeStorage.setItem(REMEMBER_KEY, JSON.stringify({ username: username.trim() }));
      } else {
        safeStorage.removeItem(REMEMBER_KEY);
      }
      setSession(session);
      afterAuth();
      claimDailyCoins();
      navigate(from, { replace: true });
    } catch (err) {
      setError(msgOf(err));
    } finally {
      setSubmitting(false);
    }
  };

  /** 注册：先验证码后注册（需同意协议 + 6 位验证码）；校验文案对齐 Flutter :283-318 逐字段 validator + :438-448 协议/验证码提示 */
  const handleRegister = async () => {
    if (!regUsername.trim()) {
      setError(t('register_err_username_required'));
      return;
    }
    if (!regPassword) {
      setError(t('register_err_password_required'));
      return;
    }
    if (regUsername.trim().length < 3 || regUsername.trim().length > 20) {
      setError(t('register_err_username_length'));
      return;
    }
    if (regPassword.length < 6) {
      setError(t('register_err_password_length'));
      return;
    }
    if (!regEmail.trim()) {
      setError(t('register_err_email_required'));
      return;
    }
    if (!agreedUserAgreement) {
      setError(t('register_err_agree_agreement'));
      return;
    }
    if (!agreedPrivacyPolicy) {
      setError(t('register_err_agree_privacy'));
      return;
    }
    if (regCode.length !== 6) {
      setError(t('register_err_code_length'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const session = await authApi.register(
        regUsername.trim(),
        regPassword,
        regEmail.trim(),
        regCode,
        agreedPrivacyPolicy,
        agreedUserAgreement,
        // ADR-568：注册勾选即把当前版本落账号级（换端不再弹重同意门）
        agreedPrivacyPolicy ? PRIVACY_POLICY_VERSION : undefined,
      );
      // 2026-12-25 政策 v2：注册页已勾选同意当前版本，本地记版本避免登录后被误判为旧版本重同意
      // （ADR-568 后服务端已记版本，此本地记录仅作离线兜底）
      usePrivacyConsentStore.getState().recordLocalPolicyAcceptance();
      setSession(session);
      afterAuth();
      claimDailyCoins();
      navigate(from, { replace: true });
    } catch (err) {
      setError(msgOf(err));
    } finally {
      setSubmitting(false);
    }
  };

  /** 发送注册邮箱验证码（成功 toast + 启动 60s 倒计时，对齐 Flutter :473-488「验证码已发送至邮箱，5 分钟内有效」） */
  const handleSendCode = async () => {
    if (!regEmail.trim()) {
      setError(t('register_email_required'));
      return;
    }
    setSendingCode(true);
    setError(null);
    try {
      await authApi.sendRegisterCode(regEmail.trim());
      toast(t('register_code_sent'), 'success');
      setCodeCountdown(60);
    } catch (err) {
      setError(msgOf(err));
    } finally {
      setSendingCode(false);
    }
  };

  const msgOf = (err: unknown) => {
    const data = (err as { response?: { data?: { message?: string; error?: string } } })?.response?.data;
    if (data?.message) return data.message;
    // M7：服务端验证码端点返回 {error} 错误码，映射为用户文案（映射键=服务端 code，勿改）
    switch (data?.error) {
      case 'email_taken':
        return t('login_err_email_taken');
      case 'rate_limited':
        return t('login_err_rate_limited');
      case 'daily_limit_exceeded':
        return t('login_err_daily_limit');
      case 'mail_send_failed':
        return t('login_err_mail_send_failed');
      case 'invalid_email':
        return t('login_err_invalid_email');
      default:
        return t('login_err_operation_failed');
    }
  };

  return (
    <div style={{ padding: spacing.xl, display: 'flex', justifyContent: 'center' }}>
      <div data-testid="login_card" style={{ width: '100%', maxWidth: 420 }}>
        <Link to="/" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
          {t('back')}
        </Link>

        <div
          style={{
            marginTop: spacing.lg,
            background: colors.surface,
            borderRadius: borderRadius.r18,
            border: `1px solid ${colors.border}`,
            padding: spacing.xl,
          }}
        >
          <h1 style={{ ...typography.h2, color: colors.text, textAlign: 'center', marginBottom: spacing.lg }}>
            {t('login_title_app')}
          </h1>

          {/* 登录/注册 Tab */}
          <div data-testid="auth_tabs" style={{ display: 'flex', gap: 4, borderBottom: `1px solid ${colors.border}`, marginBottom: spacing.lg }}>
            {(['login', 'register'] as Mode[]).map((m) => (
              <button
                key={m}
                onClick={() => switchMode(m)}
                style={{
                  flex: 1,
                  padding: '12px 0',
                  border: 'none',
                  borderBottom: `2px solid ${mode === m ? colors.primary : 'transparent'}`,
                  background: 'transparent',
                  color: mode === m ? colors.primary : colors.textSecondary,
                  fontWeight: mode === m ? 600 : 400,
                  fontSize: 15,
                  cursor: 'pointer',
                }}
              >
                {m === 'login' ? t('login_tab_login') : t('login_tab_register')}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
            {/* ── 登录表单 ── */}
            {mode === 'login' ? (
              <>
                <div data-testid="login_heading" style={{ fontSize: 20, fontWeight: 600, color: colors.text, textAlign: 'center', marginBottom: 8 }}>
                  {t('login_welcome_back')}
                </div>
                <div>
                  <div style={labelStyle}>{t('login_email_username_label')}</div>
                  <input
                    data-testid="login_username"
                    type="text"
                    placeholder={t('login_email_username_placeholder')}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoFocus
                    style={inputStyle}
                  />
                </div>
                <div>
                  <div style={labelStyle}>{t('login_password_label')}</div>
                  <input
                    data-testid="login_password"
                    type="password"
                    placeholder={t('login_password_placeholder')}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    style={inputStyle}
                  />
                </div>
                {/* 忘记密码入口 */}
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: -4 }}>
                  <button
                    data-testid="forgot_password"
                    type="button"
                    onClick={() => navigate('/forgot-password')}
                    style={{ border: 'none', background: 'transparent', color: colors.primary, fontSize: 13, cursor: 'pointer' }}
                  >
                    {t('login_forgot_password')}
                  </button>
                </div>
                <CheckRow
                  testId="remember_password"
                  checked={rememberPassword}
                  onChange={setRememberPassword}
                  label={t('login_remember_password')}
                />
                <button
                  data-testid="login_submit"
                  type="submit"
                  disabled={submitting}
                  style={submitStyle(submitting)}
                >
                  {submitting ? t('login_submit_loading') : t('login_button')}
                </button>
                <div style={{ textAlign: 'center', marginTop: 4 }}>
                  <button type="button" data-testid="go_register" onClick={() => switchMode('register')} style={switchStyle}>
                    {t('login_go_register')}
                  </button>
                </div>
              </>
            ) : (
              /* ── 注册表单 ── */
              <>
                <div data-testid="register_heading" style={{ fontSize: 20, fontWeight: 600, color: colors.text, textAlign: 'center', marginBottom: 8 }}>
                  {t('register_heading')}
                </div>
                <div>
                  <div style={labelStyle}>{t('register_username_label')}</div>
                  <input
                    data-testid="reg_username"
                    type="text"
                    placeholder={t('register_username_placeholder')}
                    value={regUsername}
                    onChange={(e) => setRegUsername(e.target.value)}
                    autoFocus
                    style={inputStyle}
                  />
                </div>
                <div>
                  <div style={labelStyle}>{t('register_password_label')}</div>
                  <input
                    data-testid="reg_password"
                    type="password"
                    placeholder={t('register_password_placeholder')}
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    style={inputStyle}
                  />
                </div>
                <div>
                  <div style={labelStyle}>{t('register_email_label')}</div>
                  <input
                    data-testid="reg_email"
                    type="email"
                    placeholder={t('register_email_placeholder')}
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    style={inputStyle}
                  />
                </div>
                {/* 邮箱验证码行：6 位验证码框（左）+ 获取验证码按钮（右，60s 倒计时） */}
                <div data-testid="reg_code_row" style={{ display: 'flex', gap: 10 }}>
                  <CodeInput testId="reg_code" ariaLabel={t('register_email_code_placeholder')} value={regCode} onChange={setRegCode} />
                  <button
                    data-testid="send_code"
                    type="button"
                    disabled={sendingCode || codeCountdown > 0}
                    onClick={handleSendCode}
                    style={{
                      padding: '0 14px',
                      borderRadius: borderRadius.lg,
                      border: `1px solid ${colors.border}`,
                      background: colors.primarySoft,
                      color: codeCountdown > 0 ? colors.textSecondary : colors.primary,
                      fontSize: 13,
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                      cursor: codeCountdown > 0 ? 'default' : 'pointer',
                    }}
                  >
                    {codeCountdown > 0 ? `${codeCountdown}s` : sendingCode ? t('settings_sending') : t('register_get_code')}
                  </button>
                </div>
                <CheckRow
                  testId="agree_user_agreement"
                  checked={agreedUserAgreement}
                  onChange={setAgreedUserAgreement}
                  label={
                    <>
                      {t('register_consent_prefix')}
                      <Link
                        to="/user-agreement"
                        target="_blank"
                        style={{ color: colors.primary }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {t('register_agreement')}
                      </Link>
                    </>
                  }
                />
                <CheckRow
                  testId="agree_privacy_policy"
                  checked={agreedPrivacyPolicy}
                  onChange={setAgreedPrivacyPolicy}
                  label={
                    <>
                      {t('register_consent_prefix')}
                      <Link
                        to="/privacy"
                        target="_blank"
                        style={{ color: colors.primary }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {t('register_privacy_policy')}
                      </Link>
                    </>
                  }
                />
                <button
                  data-testid="register_submit"
                  type="submit"
                  disabled={submitting}
                  style={submitStyle(submitting)}
                >
                  {submitting ? t('login_submit_loading') : t('register_button')}
                </button>
                <div style={{ textAlign: 'center', marginTop: 4 }}>
                  <button type="button" data-testid="go_login" onClick={() => switchMode('login')} style={switchStyle}>
                    {t('register_go_login')}
                  </button>
                </div>
              </>
            )}
          </form>
        </div>

        {error && (
          <div data-testid="form_error" style={{ marginTop: spacing.md, fontSize: 13, color: colors.error, textAlign: 'center' }}>
            {error}
          </div>
        )}
      </div>
    </div>
  );
}

/** 提交按钮样式（胶囊，对齐 Flutter FilledButton StadiumBorder)*/
function submitStyle(submitting: boolean): React.CSSProperties {
  return {
    marginTop: spacing.sm,
    padding: '14px 0',
    borderRadius: borderRadius.round,
    border: 'none',
    background: colors.primary,
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: 600,
    cursor: submitting ? 'not-allowed' : 'pointer',
    opacity: submitting ? 0.6 : 1,
  };
}

/** Tab 底部切换按钮样式 */
const switchStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: colors.primary,
  fontSize: 14,
  cursor: 'pointer',
};
