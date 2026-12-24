/**
 * 设置页（对齐 Flutter SettingsPage，Web 平台适配版）
 *
 * 结构（对齐 Flutter Section 分组）：
 * - 社区提案：提案中心（服务端 /proposals）
 * - 账号安全：邮箱绑定（M6/M7）
 * - 战斗设置：允许匹配 AI 对手 / 接收对战挑战（本地持久化，battleSettingsProvider）
 * - 隐私设置：隐藏排行榜信息 + 细粒度撤回开关（合规清单 §3.2 / ADR-028；需登录）
 *   注：Web 无原生样本管线，「样本贡献/推送标识」开关仅 Android 设置页提供
 * - 存储：清理本地缓存（localStorage；Tauri 文件存储命令已就绪，见 ADR-005 §3.4）
 * - 通用：外观 / 沉浸模式 / 技能选择分类 / 语言
 * 2026-11-22 去重（用户口径）：「检查更新 / 反馈 / 支持作者 / 关于」不再出现在设置页，
 * 唯一入口 = 「我的 → 关于与支持」（关于页持有功能介绍 / 检查更新 / 支持作者 / 法律条款）。
 * Web 平台不适用项（悬浮战斗助手/目标应用配置/分享背景裁剪）不展示；
 * 对齐红线：Web 无这些原生能力，界面语言对齐 Flutter Web 分支特化。
 * 图标体系（2026-09-10 校正）：行图标全部为 **lucide 单色组件**（行图标 18px 主色、
 *   AI 说明区 14px textSecondary），此前为彩色 emoji 字形（🔄📊📋🤖…），与「我的」页
 *   与工具页的 lucide 体系分叉；同时对齐参考端 settings_page.dart 的 Material 单色图标。
 * - 符合 L1-003（UI 仅渲染）、L1-007/008（样式取自 shared-ui tokens）、L1-014（状态在全局容器）
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, SectionTitle, CountdownButton, useToast, ConfirmModal, borderRadius } from '@loyshowdown/shared-ui';
// 2026-09-10：行图标由 emoji 字形改为 lucide 单色图标组件（对齐「我的」页 ProfilePage.SettingsRow
// 与工具页的图标体系，亦即对齐参考端 settings_page.dart 的 Material 单色图标 Icon(Icons.*, size: 20)，
// 见该文件:115）。此前 16 处 emoji 为彩色字形，不随主题色/暗色模式变化，与莫兰迪低饱和界面冲突。
import {
  ArrowUpDown,
  Bell,
  BellOff,
  Bot,
  Brain,
  ClipboardList,
  Eraser,
  FileText,
  ImageIcon,
  KeyRound,
  Languages,
  LogOut,
  Palette,
  PanelBottom,
  RefreshCw,
  Shield,
  Sparkles,
  Swords,
  Timer,
  Zap,
} from 'lucide-react';
import { useAuthStore } from '../stores/authStore';
import { useThemeStore, type ThemePreference } from '../stores/themeStore';
import { ThemePickerModal } from './ProfilePage';
// ADR-426 D3.5：第二屏（盒子）推送配置（Host Bridge 能力协商，纯 Web/无壳时不渲染）
import { BoxSecondScreenSection } from '../components/settings/BoxSecondScreenSection';
import { useLanguage } from '../i18n/useLanguage';
import { usePrivacyConsentStore } from '../stores/privacyConsentStore';
import { settingsApi } from '../api/settings';
import { authApi } from '../api/auth';
// ADR-082：AI 军师模式三档（canonical 键 assistant_advisor_mode，Web/Windows 单源共享）
import { readAdvisorMode, writeAdvisorMode, type AdvisorMode } from '../core/advisorMode';
import { CodeInput } from '../components/CodeInput';
import { safeStorage } from '../utils/safeStorage';
import { cleanRenewableCache, estimateUsage, formatBytes } from '../core/settingsStorage';
// 细粒度撤回开关（合规清单 §3.2 / ADR-028）：记住密码/样本贡献/反馈截图/推送标识
import { useRevokeSettingsStore, REMEMBERED_CREDENTIALS_KEY } from '../stores/revokeSettingsStore';
// ADR-051：底栏沉浸模式开关（用户设置，与瞬时隐藏态同 store 分离存放）
import { useUiPreferencesStore } from '../stores/uiPreferencesStore';
// 每日特性快评「不再弹出」账号级开关（2026-11-26，/settings/ui-hints 键 daily_quiz_opt_out）
import { getDailyQuizOptOut, setDailyQuizOptOut } from '../core/dailyQuizPreference';
// 战斗设置全局 Store（对齐 Android SettingsDataStore，替换旧内联 localStorage 实现）
import { useBattleSettingsStore, EVENT_DISPLAY_SPEED_MILLIS, type EventDisplaySpeed } from '../stores/battleSettingsStore';

/** 设置行（图标 + 标题 + 副标签 + 箭头）
 * 图标为 lucide 组件 + 主色（对齐 ProfilePage.SettingsRow 的 `<Icon size={18}>`）。
 * 保留 24px 图标槽位居中：使行内文字起点（16 + 24 + 16 = 56）与既有子区缩进
 * （事件展示速度 chips `paddingLeft: 40`、AI 说明区 `marginLeft: 40`）保持不变，
 * 避免图标换型牵动多处布局。 */
function SettingsRow({
  Icon,
  title,
  subtitle,
  onClick,
}: {
  Icon: import('react').ElementType;
  title: string;
  subtitle: string;
  onClick?: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick?.();
        }
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: '14px 16px',
        background: colors.surface,
        cursor: onClick ? 'pointer' : 'default',
      }}
    >
      <span style={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
        <Icon size={18} style={{ color: colors.primary }} />
      </span>
      <span style={{ flex: 1 }}>
        <span style={{ display: 'block', ...typography.body, fontWeight: 500, color: colors.text }}>{title}</span>
        <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
          {subtitle}
        </span>
      </span>
      <span style={{ color: colors.textTertiary }}></span>
    </div>
  );
}

/** 开关行（对齐 Flutter SwitchListTile；图标与 SettingsRow 同体系：lucide 单色 + 24px 槽位） */
function SwitchRow({
  Icon,
  title,
  subtitle,
  checked,
  onChange,
  disabled,
}: {
  Icon: import('react').ElementType;
  title: string;
  subtitle: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  /** 会话AW：禁用态（加载未完成/更新中，对齐 Flutter 开关 disabled 门控） */
  disabled?: boolean;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: '14px 16px',
        background: colors.surface,
      }}
    >
      <span style={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
        <Icon size={18} style={{ color: colors.primary }} />
      </span>
      <span style={{ flex: 1 }}>
        <span style={{ display: 'block', ...typography.body, fontWeight: 500, color: colors.text }}>{title}</span>
        <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
          {subtitle}
        </span>
      </span>
      <span
        role="switch"
        aria-checked={checked}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : 0}
        onClick={() => {
          if (!disabled) onChange(!checked);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onChange(!checked);
          }
        }}
        style={{
          width: 46,
          height: 26,
          borderRadius: borderRadius.round,
          background: checked ? colors.primary : colors.borderStrong,
          position: 'relative',
          cursor: disabled ? 'default' : 'pointer',
          opacity: disabled ? 0.5 : 1,
          flexShrink: 0,
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 3,
            left: checked ? 23 : 3,
            width: 20,
            height: 20,
            borderRadius: '50%',
            background: colors.surface,
            transition: 'left 0.15s ease',
          }}
        />
      </span>
    </div>
  );
}

/** 发送验证码错误映射（服务端 {error} 错误；email_taken 优先） */
function sendCodeErrorMessage(e: unknown, t: (key: string) => string): string {
  const resp = (e as { response?: { data?: { error?: string }; status?: number } }).response;
  if (resp?.status === 409 || resp?.data?.error === 'email_taken') {
    return t('settings_email_taken_error');
  }
  switch (resp?.data?.error) {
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

/** 账号安全卡（邮箱绑定/换绑双模式：显示当前邮箱 + 表单 + 退出登录；仅登录显示）
 * 双模式语义（对齐参考端 auth_api_client.dart bindEmail/changeEmail 前置条件）：
 * - 未绑定（account.email 为空）→ 绑定流程：POST /auth/email/send-bind-code + /auth/email/bind
 * - 已绑定 → 换绑流程：POST /auth/email/send-code{purpose:"change"} + /auth/email/change（需当前密码确认）
 * 换绑错误 400 不区分密码错/验证码无效（服务端同为裸 400），提示合并口径
 * 2026-09-30 方案C收纳：退出登录自「我的」页移入本区（D3 拍板），确认弹窗由页面层持有 */
function EmailBindingCard({ onLogout }: { onLogout: () => void }) {
  const { t } = useTranslation();
  const account = useAuthStore((s) => s.account);
  const setAccount = useAuthStore((s) => s.setAccount);
  // 已绑定邮箱 → 换绑模式（需当前密码 + 发往新邮箱的 change 验证码）
  const isChangeMode = !!account?.email;
  const [email, setEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [code, setCode] = useState('');
  const [binding, setBinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  /** 发送验证码（返回 true 通知 CountdownButton 启动 60s 冷却；限流失败按错误码提示） */
  const sendCode = async (): Promise<boolean> => {
    const target = email.trim();
    if (!target || !target.includes('@')) {
      setError(t('settings_email_invalid'));
      return false;
    }
    setError(null);
    setInfo(null);
    try {
      if (isChangeMode) {
        await authApi.sendChangeCode(target);
      } else {
        await authApi.sendBindCode(target);
      }
      setInfo(t('settings_code_sent'));
      return true;
    } catch (e) {
      setError(sendCodeErrorMessage(e, t));
      return false;
    }
  };

  const bind = async () => {
    const target = email.trim();
    if (!target || !code.trim()) {
      setError(t('settings_fill_email_and_code'));
      return;
    }
    if (isChangeMode && !currentPassword) {
      setError(t('settings_fill_current_password'));
      return;
    }
    setBinding(true);
    setError(null);
    try {
      if (isChangeMode) {
        // 换绑成功响应仅 {changed:true}，重新拉账号信息同步 authStore（邮箱变更后「仅作者」判定等依赖它）
        await authApi.changeEmail(currentPassword, target, code.trim());
        const updated = await authApi.fetchMe();
        setAccount(updated);
        setCurrentPassword('');
      } else {
        const updated = await authApi.bindEmail(target, code.trim());
        setAccount(updated);
      }
      setEmail('');
      setCode('');
      setInfo(isChangeMode ? t('settings_change_success') : t('settings_bind_success'));
    } catch (e) {
      const status = (e as { response?: { status?: number } }).response?.status;
      if (isChangeMode) {
        // 换绑 400 不区分密码错/验证码无效（服务端裸 400）；409 新邮箱被占用
        setError(status === 400 ? t('settings_change_invalid') : status === 409 ? t('settings_email_taken') : t('settings_change_failed'));
      } else {
        setError(status === 400 ? t('settings_code_invalid') : status === 409 ? t('settings_email_taken') : t('settings_bind_failed'));
      }
    } finally {
      setBinding(false);
    }
  };

  if (!account) {
    return null; // 未登录不展示（绑定需登录态）
  }

  return (
    <div>
      <SectionTitle title={t('settings_account_security')} />
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          padding: '14px 16px',
          marginBottom: spacing.lg,
        }}
      >
        <div style={{ ...typography.body, fontWeight: 500, color: colors.text, marginBottom: 4 }}>
          {t('settings_current_email', { email: account.email || t('settings_email_not_set') })}
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 10 }}>
          {isChangeMode ? t('settings_email_change_hint') : t('settings_email_bind_hint')}        </div>
        {isChangeMode && (
          <div style={{ display: 'flex', gap: spacing.sm, marginBottom: 6 }}>
            <input
              data-testid="change_current_password_input"
              type="password"
              placeholder={t('settings_current_password_placeholder')}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              style={{ flex: 1, padding: '10px 12px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text, fontSize: 13, outline: 'none' }}
            />
          </div>
        )}
        <div style={{ display: 'flex', gap: spacing.sm, marginBottom: 6 }}>
          <input
            data-testid="bind_email_input"
            type="email"
            placeholder={t('settings_email_placeholder')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{ flex: 1, padding: '10px 12px', borderRadius: borderRadius.md, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.text, fontSize: 13, outline: 'none' }}
          />
          <CountdownButton
            testId="send_bind_code"
            onPressed={sendCode}
            idleLabel={t('settings_send_code')}
            resendLabel={t('common_resend_code')}
          />
        </div>
        <div style={{ display: 'flex', gap: spacing.sm }}>
          <CodeInput testId="bind_code_input" ariaLabel={t('settings_code_placeholder')} value={code} onChange={setCode} />
          <button
            data-testid="bind_email_submit"
            onClick={bind}
            disabled={binding}
            style={{
              padding: '10px 20px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              cursor: binding ? 'default' : 'pointer',
              opacity: binding ? 0.6 : 1,
              flexShrink: 0,
            }}
          >
            {binding ? (isChangeMode ? t('settings_changing') : t('settings_binding')) : isChangeMode ? t('settings_change') : t('settings_bind')}
          </button>
        </div>
        {info && (
          <div data-testid="bind_info" style={{ ...typography.bodySmall, color: colors.success, marginTop: 6 }}>
            {info}
          </div>
        )}
        {error && (
          <div data-testid="bind_error" style={{ ...typography.bodySmall, color: colors.error, marginTop: 6 }}>
            {error}
          </div>
        )}
      </div>

      {/* 退出登录（2026-09-30 方案C收纳：自「我的」页移入；二次确认弹窗由 SettingsPage 持有） */}
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
          marginBottom: spacing.lg,
        }}
      >
        <SettingsRow Icon={LogOut} title={t('profile_logout')} subtitle={t('profile_logout_desc')} onClick={onLogout} />
      </div>
    </div>
  );
}

// ── A15：清缓存白名单与估算/执行已收敛至 core/settingsStorage（单源，desktop 经
// @web 别名消费同一实现；本页为 Web 基线白名单，无平台增量键）。 ──

export default function SettingsPage() {
  const navigate = useNavigate();
  const [notice, setNotice] = useState<string | null>(null);
  const { toast } = useToast();
  const account = useAuthStore((s) => s.account);
  const clearSession = useAuthStore((s) => s.clearSession);
  // 退出登录二次确认弹窗（2026-09-30 方案C收纳：入口自「我的」页移入账号安全区）
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  // A13：preference 三态（light/dark/system）
  const themePreference = useThemeStore((s) => s.preference);
  const setThemePreference = useThemeStore((s) => s.setPreference);
  const [showThemePicker, setShowThemePicker] = useState(false);
  // A15：源占用估算（null = 未知，如 estimate API 不可用）
  const [cacheUsage, setCacheUsage] = useState<number | null>(null);
  // i18n 语言切换（ADR-010 Web 端；useLanguage 已提供 t）
  const { t, language, setLanguage } = useLanguage();

  // 战斗设置：全局 Zustand store（对齐 Android SettingsDataStore，替换旧内联 localStorage）
  const battle = useBattleSettingsStore();
  // ADR-082：军师模式三档（canonical 键读写；切档后战斗页军师区经 storage 事件+轮询联动）
  const [advisorMode, setAdvisorMode] = useState<AdvisorMode>(() => readAdvisorMode());
  const [hideLeaderboard, setHideLeaderboard] = useState(false);
  const [privacyLoaded, setPrivacyLoaded] = useState(false);
  // 会话AW：隐私开关更新中（对齐 Flutter PrivacySettingsLoaded isUpdating：更新中禁用开关防并发写）
  const [privacyUpdating, setPrivacyUpdating] = useState(false);
  // ADR-089：云同步阵容训练贡献开关（opt-out；UI 展示「允许」，服务端存 opt_out 取反）
  const [trainingAllowed, setTrainingAllowed] = useState(true);
  const [trainingLoaded, setTrainingLoaded] = useState(false);
  const [trainingUpdating, setTrainingUpdating] = useState(false);
  // ADR-493 D6：「上传对局总结帮助改进 AI」（opt-in，默认关）
  const [summaryUploadOptIn, setSummaryUploadOptIn] = useState(false);
  const [summaryUploadLoaded, setSummaryUploadLoaded] = useState(false);
  const [summaryUploadUpdating, setSummaryUploadUpdating] = useState(false);
  const [cleaningCache, setCleaningCache] = useState(false);
  // ADR-027：隐私政策同意状态（入口跳转 /privacy 文档页，同意/撤回动作随文档）
  const { consented } = usePrivacyConsentStore();
  // 细粒度撤回开关（合规清单 §3.2 / ADR-028）：本地持久化偏好，读取随首启同意默认
  const revoke = useRevokeSettingsStore();
  // ADR-051：底栏沉浸模式（自动隐藏）开关——仅移动端有意义，桌面端底栏为顶栏故开关无效果，
  // 但保留可见（同一份设置在两端/多设备共享，隐藏开关会让用户以为设置丢失）
  const immersiveBottomNav = useUiPreferencesStore((s) => s.immersiveBottomNav);
  const setImmersiveBottomNav = useUiPreferencesStore((s) => s.setImmersiveBottomNav);
  // 技能选择分类方式（2026-10-04）：learn_method 按习得方式 / category 按技能类型（血脉单列）
  const skillGroupMode = useUiPreferencesStore((s) => s.skillGroupMode);
  const setSkillGroupMode = useUiPreferencesStore((s) => s.setSkillGroupMode);
  // 涨跌配色（ADR-395）：影响羁绊排行的 ↑↓ 与涨跌数字；设备级（与主题同口径）
  const deltaColorMode = useUiPreferencesStore((s) => s.deltaColorMode);
  const setDeltaColorMode = useUiPreferencesStore((s) => s.setDeltaColorMode);
  // 每日特性快评「不再弹出」（2026-11-26 用户口径）：账号级（/settings/ui-hints）+ 本地镜像；
  // 关闭后整个每日弹窗都不出现（技能校准题已撤出每日通道），工具页仍可主动评价。
  const [dailyQuizOptOut, setDailyQuizOptOutChecked] = useState(getDailyQuizOptOut);
  const toggleDailyQuizOptOut = (checked: boolean) => {
    setDailyQuizOptOutChecked(checked);
    setDailyQuizOptOut(checked);
  };
  useEffect(() => {
    revoke.init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 2500);
  };

  // 战斗设置 store 初始化（读取 localStorage，含兼容迁移）
  useEffect(() => { battle.init(); /* eslint-disable-line react-hooks/exhaustive-deps */ }, []);

  // A15：进入页面估算缓存占用（navigator.storage.estimate，对齐 Flutter cacheSizeProvider）
  useEffect(() => {
    let alive = true;
    estimateUsage().then(({ usage }) => {
      if (alive) setCacheUsage(usage);
    });
    return () => {
      alive = false;
    };
  }, []);

  /** 加载隐私设置（仅登录时） */
  useEffect(() => {
    if (!account) {
      setPrivacyLoaded(false);
      setTrainingLoaded(false);
      setSummaryUploadLoaded(false);
      return;
    }
    let cancelled = false;
    // ADR-027：同步服务端隐私政策同意状态（对局数据上传闸门）
    void usePrivacyConsentStore.getState().fetchConsent();
    settingsApi
      .getPrivacy()
      .then((res) => {
        if (cancelled) return;
        setHideLeaderboard(res.hide_leaderboard);
        setPrivacyLoaded(true);
      })
      .catch(() => {
        // 隐私设置加载失败保持默认 false
        if (!cancelled) setPrivacyLoaded(true);
      });
    // ADR-089：训练贡献开关（失败保持默认「允许」= opt-out 政策的默认展示）
    settingsApi
      .getDataTraining()
      .then((res) => {
        if (cancelled) return;
        setTrainingAllowed(!res.opt_out);
        setTrainingLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setTrainingLoaded(true);
      });
    // ADR-493 D6：对局总结上传开关（opt-in；失败保持默认关）
    settingsApi
      .getBattleSummaryUpload()
      .then((res) => {
        if (cancelled) return;
        setSummaryUploadOptIn(res.opt_in === true);
        setSummaryUploadLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setSummaryUploadLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [account]);

  /** 切换隐私设置（乐观更新 + 保存到服务端；成功/失败 toast 反馈，对齐 Flutter settings_page.dart:463-469 AppMessage） */
  const handlePrivacyChange = async (v: boolean) => {
    if (privacyUpdating) return;
    setHideLeaderboard(v);
    setPrivacyUpdating(true);
    try {
      await settingsApi.updatePrivacy(v);
      toast(t('settings_privacy_updated'), 'success');
    } catch {
      toast(t('settings_privacy_save_failed'), 'error');
      setHideLeaderboard(!v); // 回滚
    } finally {
      setPrivacyUpdating(false);
    }
  };

  /**
   * ADR-089：切换云同步阵容训练贡献（乐观更新 + 回滚，语义与 handlePrivacyChange 同构）。
   * UI 的 v=true（允许）↔ 服务端 opt_out=false。
   */
  const handleDataTrainingChange = async (v: boolean) => {
    if (trainingUpdating) return;
    setTrainingAllowed(v);
    setTrainingUpdating(true);
    try {
      await settingsApi.updateDataTraining(!v);
      toast(t('settings_training_consent_updated'), 'success');
    } catch {
      toast(t('settings_training_consent_save_failed'), 'error');
      setTrainingAllowed(!v); // 回滚
    } finally {
      setTrainingUpdating(false);
    }
  };

  /** ADR-493 D6：切换「上传对局总结帮助改进 AI」（乐观更新 + 回滚）。 */
  const handleSummaryUploadChange = async (v: boolean) => {
    if (summaryUploadUpdating) return;
    setSummaryUploadOptIn(v);
    setSummaryUploadUpdating(true);
    try {
      await settingsApi.updateBattleSummaryUpload(v);
      toast(t('settings_training_consent_updated'), 'success');
    } catch {
      toast(t('settings_training_consent_save_failed'), 'error');
      setSummaryUploadOptIn(!v);
    } finally {
      setSummaryUploadUpdating(false);
    }
  };

  /** 细粒度撤回：记住密码关闭时清除本地记住的用户名（A4，Web 仅存用户名，密码从不落盘） */
  const handleRememberPasswordChange = (v: boolean) => {
    revoke.setRememberPassword(v);
    if (!v) safeStorage.removeItem(REMEMBERED_CREDENTIALS_KEY);
  };

  /** A15：清理缓存（白名单保留持久化数据，仅清除白名单外的可再生缓存键）+ 占用估算与释放字节反馈
   *  对齐 Flutter settings_page.dart _cleanCache → CacheCleanerService.cleanCache：只清缓存目录，
   *  不清持久化数据（队伍/草稿/精灵配置/消息/对局记录等 localStorage 持久层全部保留）；
   *  清理后提示释放的空间大小，0 视为「缓存已是最新」。 */
  const handleCleanCache = async () => {
    setCleaningCache(true);
    try {
      // 清理执行体单源在 core/settingsStorage（白名单基线 = Web 平台无增量键）
      const { afterUsage, freed } = await cleanRenewableCache();
      setCacheUsage(afterUsage);
      // 释放字节：优先 estimate 差值（含 IndexedDB/Cache 等源占用），
      // estimate 粒度不足（差值 0）时回退 localStorage 实际清除字节，保证反馈不为空。
      showNotice(freed > 0 ? t('settings_cache_freed_format', { size: formatBytes(freed) }) : t('settings_cache_up_to_date'));
    } catch (e) {
      showNotice(t('settings_cache_clean_failed', { message: (e as Error).message }));
    } finally {
      setCleaningCache(false);
    }
  };

  /** A15：缓存占用副标题（对齐 Flutter _cacheSizeText：占用/为空/未知） */
  const cacheSizeText =
    cacheUsage == null
      ? t('settings_cache_unknown')
      : cacheUsage <= 0
        ? t('settings_cache_empty')
        : t('settings_cache_usage_format', { size: formatBytes(cacheUsage) });

  return (
    <div style={{ padding: spacing.xl }}>
      <h1 data-testid="settings_title" style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('settings')}
      </h1>

      {/* 2026-11-22 用户口径：设置页去重。「检查更新 / 反馈 / 支持作者 / 关于」的唯一入口
          归「我的 → 关于与支持」链路（关于页保留功能介绍 / 检查更新 / 支持作者 / 法律条款），
          设置页只保留设置项本身，不再重复挂入口。 */}

      {/* ── 社区提案（服务端 /proposals 端点已就绪；需登录后浏览）── */}
      <SectionTitle title={t('settings_community_proposals')} />
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
          marginBottom: spacing.lg,
        }}
      >
        <SettingsRow
          Icon={ClipboardList}
          title={t('settings_proposal_center')}
          subtitle={account ? t('settings_proposal_desc_login') : t('settings_proposal_desc_no_login')}
          onClick={account ? () => navigate('/proposals') : undefined}
        />
      </div>

      {/* ── 账号安全（邮箱绑定 + 退出登录；登录后显示）── */}
      <EmailBindingCard onLogout={() => setLogoutConfirmOpen(true)} />

      {/* ── 战斗设置 ── */}
      <SectionTitle title={t('settings_battle')} />
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
          marginBottom: spacing.lg,
        }}
      >
        <SwitchRow
          Icon={Bot}
          title={t('settings_allow_ai')}
          subtitle={battle.allowAiOpponent ? t('settings_allow_ai_on') : t('settings_allow_ai_off')}
          checked={battle.allowAiOpponent}
          onChange={battle.setAllowAiOpponent}
        />
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        <SwitchRow
          Icon={Bell}
          title={t('settings_accept_challenge')}
          subtitle={battle.acceptChallengeEnabled ? t('settings_challenge_on') : t('settings_challenge_off')}
          checked={battle.acceptChallengeEnabled}
          onChange={battle.setAcceptChallengeEnabled}
        />
        {/* ── ADR-493 D3：对局结束自动生成对局总结（默认关；标签逐字按用户拍板文案）── */}
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        <SwitchRow
          Icon={FileText}
          title={t('settings_auto_battle_summary')}
          subtitle={t('settings_auto_battle_summary_desc')}
          checked={battle.autoBattleSummary}
          onChange={battle.setAutoBattleSummary}
        />
        {/* ── 事件展示速度（B7 · 对齐 Flutter battle_settings_page._EventSpeedTile：
            控制回合事件浮层 TurnEventBanner 逐条展示间隔，三档 ChoiceChip）── */}
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        <div style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            <span style={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
              <Zap size={18} style={{ color: colors.primary }} />
            </span>
            <span style={{ flex: 1 }}>
              <span style={{ display: 'block', ...typography.body, fontWeight: 500, color: colors.text }}>{t('settings_event_speed')}</span>
              <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
                {t('settings_event_speed_desc', { label: t(`settings_event_speed_${battle.eventDisplaySpeed}`) })}
              </span>
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, paddingLeft: 40 }}>
            {(Object.keys(EVENT_DISPLAY_SPEED_MILLIS) as Array<EventDisplaySpeed>).map((sp) => (
              <button
                key={sp}
                data-testid={`settings_event_speed_${sp}`}
                onClick={() => battle.setEventDisplaySpeed(sp)}
                style={{
                  padding: '6px 14px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${battle.eventDisplaySpeed === sp ? colors.primary : colors.borderStrong}`,
                  background: battle.eventDisplaySpeed === sp ? colors.primarySoft : colors.surface,
                  color: battle.eventDisplaySpeed === sp ? colors.primary : colors.text,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {t(`settings_event_speed_${sp}`)}
              </button>
            ))}
          </div>
        </div>
        {/* ── 关于 AI 对手（会话AV P3 · 对齐 Flutter battle_settings_page:61-94 说明区四行）── */}
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        <div style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, marginBottom: 10 }}>
            <span style={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
              <Bot size={18} style={{ color: colors.primary }} />
            </span>
            <span style={{ ...typography.body, fontWeight: 500, color: colors.text }}>{t('settings_about_ai_opponent')}</span>
          </div>
          <div
            data-testid="settings_ai_info"
            style={{ marginLeft: 40, padding: 12, borderRadius: borderRadius.md, background: colors.surfaceSecondary, display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            {/* 说明区四行：小号 lucide 单色图标（次级内容，取 textSecondary 不抢主色） */}
            {([
              [Brain, 'settings_ai_info_mcts'],
              [Swords, 'settings_ai_info_experience'],
              [Timer, 'settings_ai_info_speed'],
              [RefreshCw, 'settings_ai_info_offline'],
            ] as Array<[import('react').ElementType, string]>).map(([RowIcon, key]) => (
              <div key={key} style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                <RowIcon size={14} style={{ color: colors.textSecondary, flexShrink: 0, marginTop: 2 }} />
                <span style={{ ...typography.caption, color: colors.textSecondary, lineHeight: 1.5 }}>{t(key)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── 通用 AI 助手（BYOK 模型档案管理入口；会话处「模型选择弹层」底部为另一入口）── */}
      <SectionTitle title={t('ai_assistant_title')} />
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
          marginBottom: spacing.lg,
        }}
      >
        <SettingsRow
          Icon={Sparkles}
          title={t('ai_model_manage_title')}
          subtitle={t('settings_model_manage_desc')}
          onClick={() => navigate('/ai-assistant/models')}
        />
      </div>

      {/* ── AI 军师模式三档（ADR-082 · 2026-10-04 Web 化；用户 2026-09-29 口径：设置页
              显式切换，战斗页军师区实时联动；canonical 键 assistant_advisor_mode 与
              Windows 浮窗同源同键；i18n 键复用 web-app locales 已有 win_settings_advisor_mode_*）── */}
      <SectionTitle title={t('win_settings_advisor_mode_title')} />
      <div
        data-testid="settings_advisor_mode_group"
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          padding: spacing.md,
          marginBottom: spacing.lg,
        }}
      >
        <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: spacing.sm }}>
          {t('win_settings_advisor_mode_desc')}
        </div>
        {(['local', 'explain', 'deep'] as const).map((m) => (
          <label
            key={m}
            data-testid={`settings_advisor_mode_${m}`}
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              padding: '10px 0',
              borderBottom: m === 'deep' ? 'none' : `1px solid ${colors.border}`,
              cursor: 'pointer',
            }}
          >
            <input
              type="radio"
              name="advisor_mode"
              checked={advisorMode === m}
              onChange={() => {
                writeAdvisorMode(m);
                setAdvisorMode(m);
              }}
              style={{ marginTop: 3 }}
            />
            <span>
              <span style={{ display: 'block', ...typography.body, fontWeight: 600 }}>{t(`win_settings_advisor_mode_${m}`)}</span>
              <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
                {t(`win_settings_advisor_mode_${m}_desc`)}
              </span>
            </span>
          </label>
        ))}
      </div>

      {/* ── 第二屏（盒子，ADR-426）：原生推送配置；无宿主能力时整块不渲染 ── */}
      <BoxSecondScreenSection />

      {/* ── 隐私设置（仅登录时显示；对齐 Flutter 仅在登录后的 section 展示）── */}
      {account && (
        <>
          <SectionTitle title={t('settings_privacy')} />
          <div
            style={{
              background: colors.surface,
              borderRadius: borderRadius.xl,
              border: `1px solid ${colors.border}`,
              overflow: 'hidden',
              marginBottom: spacing.lg,
            }}
          >
            <SwitchRow
              Icon={Shield}
              title={t('settings_hide_leaderboard')}
              subtitle={hideLeaderboard ? t('settings_hide_leaderboard_desc') : t('settings_hide_leaderboard_off')}
              checked={privacyLoaded && hideLeaderboard}
              onChange={handlePrivacyChange}
              disabled={!privacyLoaded || privacyUpdating}
            />
            <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
            {/* ADR-089：云同步阵容训练贡献（opt-out；默认允许，关闭后训练导出排除你的云同步队伍） */}
            <SwitchRow
              Icon={Brain}
              title={t('settings_training_consent')}
              subtitle={t('settings_training_consent_desc')}
              checked={trainingLoaded && trainingAllowed}
              onChange={handleDataTrainingChange}
              disabled={!trainingLoaded || trainingUpdating}
            />
            <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
            {/* 2026-12-25：上传对局记录总项（合并原「上传对局总结」；生成与上传分开） */}
            <SwitchRow
              Icon={FileText}
              title={t('settings_summary_upload_consent')}
              subtitle={t('settings_summary_upload_consent_desc')}
              checked={summaryUploadLoaded && summaryUploadOptIn}
              onChange={handleSummaryUploadChange}
              disabled={!summaryUploadLoaded || summaryUploadUpdating}
            />
            <div
              data-testid="settings_upload_battle_records_detail"
              style={{
                padding: `0 ${spacing.lg}px ${spacing.md}px 48px`,
                ...typography.caption,
                color: colors.textSecondary,
                lineHeight: 1.55,
              }}
            >
              {t('settings_summary_upload_consent_desc_detail')}
            </div>
            <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
            {/* 2026-12-25：赛后补全 AI 建议（实验性；默认关；单独开关） */}
            <SwitchRow
              Icon={Bot}
              title={t('settings_after_battle_backfill')}
              subtitle={t('settings_after_battle_backfill_desc')}
              checked={battle.backfillAiAdvice}
              onChange={battle.setBackfillAiAdvice}
            />
            {/* ── 细粒度撤回开关（合规清单 §3.2 / ADR-028，与注销入口分开）──
                Web 特化：仅「记住密码」「反馈/截图」两个有实际撤回行为；
                「样本贡献/推送标识」无 Web 样本管线，开关仅 Android 设置页提供 */}
            <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
            <SwitchRow
              Icon={KeyRound}
              title={t('settings_remember_password')}
              subtitle={t('settings_remember_password_desc')}
              checked={revoke.rememberPassword}
              onChange={handleRememberPasswordChange}
            />
            <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
            <SwitchRow
              Icon={ImageIcon}
              title={t('settings_feedback_screenshot')}
              subtitle={t('settings_feedback_screenshot_desc')}
              checked={revoke.feedbackScreenshot}
              onChange={(v) => revoke.setFeedbackScreenshot(v)}
            />
            <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
            {/* ADR-027：隐私政策入口（跳转文档页；同意/撤回动作随文档，无显式开关） */}
            <SettingsRow
              Icon={FileText}
              title={t('settings_privacy_policy')}
              subtitle={consented ? t('privacy_consented') : t('privacy_not_consented')}
              onClick={() => navigate('/privacy')}
            />
          </div>
        </>
      )}

      {/* ── 存储 ── */}
      <SectionTitle title={t('settings_storage')} />
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
          marginBottom: spacing.lg,
        }}
      >
        <SettingsRow
          Icon={Eraser}
          title={t('settings_clear_cache')}
          subtitle={cleaningCache ? t('settings_cleaning') : cacheSizeText}
          onClick={cleaningCache ? undefined : handleCleanCache}
        />
      </div>

      {/* ── 通用（外观 / 沉浸模式 / 技能分组 / 语言；2026-11-22 去重后不再承载关于类入口）── */}
      <SectionTitle title={t('settings_general_section')} />
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          overflow: 'hidden',
          marginBottom: spacing.lg,
        }}
      >
        <SettingsRow
          Icon={Palette}
          title={t('profile_appearance')}
          subtitle={
            themePreference === 'system'
              ? t('profile_theme_system')
              : themePreference === 'dark'
                ? t('settings_dark_mode')
                : t('settings_light_mode')
          }
          onClick={() => setShowThemePicker(true)}
        />
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        {/* ADR-051：底栏沉浸模式（自动隐藏）。移动端滚向下浏览时收起底部导航、回看时恢复；
            关闭后底栏恒显示。默认开启。 */}
        <SwitchRow
          Icon={PanelBottom}
          title={t('settings_immersive_nav')}
          subtitle={t('settings_immersive_nav_desc')}
          checked={immersiveBottomNav}
          onChange={setImmersiveBottomNav}
        />
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        {/* 每日特性快评「不再弹出」（2026-11-26 用户口径）：账号级开关，关掉后连
            GET today 都不发；工具页「特性评级」仍可主动进入评价。 */}
        <SwitchRow
          Icon={BellOff}
          title={t('settings_daily_quiz_opt_out')}
          subtitle={t('settings_daily_quiz_opt_out_desc')}
          checked={dailyQuizOptOut}
          onChange={toggleDailyQuizOptOut}
        />
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        {/* 技能选择分类方式（2026-10-04）：技能选择浮层的分组维度，两档 chips（模式同事件展示速度行）；
            选项文案带分组示例，用户选择前即知道会怎么分（用户拍板「两处都要」） */}
        <div style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            <span style={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
              <Swords size={18} style={{ color: colors.primary }} />
            </span>
            <span style={{ flex: 1 }}>
              <span style={{ display: 'block', ...typography.body, fontWeight: 500, color: colors.text }}>{t('settings_skill_group_mode')}</span>
              <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
                {t('settings_skill_group_mode_desc', { label: t(`settings_skill_group_mode_${skillGroupMode}`) })}
              </span>
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, paddingLeft: 40 }}>
            {(['learn_method', 'category'] as const).map((mode) => (
              <button
                key={mode}
                data-testid={`settings_skill_group_${mode}`}
                onClick={() => setSkillGroupMode(mode)}
                style={{
                  padding: '6px 14px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${skillGroupMode === mode ? colors.primary : colors.borderStrong}`,
                  background: skillGroupMode === mode ? colors.primarySoft : colors.surface,
                  color: skillGroupMode === mode ? colors.primary : colors.text,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {t(`settings_skill_group_mode_${mode}`)}
              </button>
            ))}
          </div>
        </div>
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        {/* 涨跌配色（ADR-395）：影响羁绊排行 ↑↓ 与涨跌数字；设备级偏好，与主题同口径 */}
        <div style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            <span style={{ width: 24, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
              <ArrowUpDown size={18} style={{ color: colors.primary }} />
            </span>
            <span style={{ flex: 1 }}>
              <span style={{ display: 'block', ...typography.body, fontWeight: 500, color: colors.text }}>
                {t('settings_delta_color')}
              </span>
              <span style={{ display: 'block', ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
                {t('settings_delta_color_desc', { mode: t(`settings_delta_color_${deltaColorMode}`) })}
              </span>
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, paddingLeft: 40 }}>
            {(['greenUp', 'redUp'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                data-testid={`settings_delta_color_${mode}`}
                onClick={() => setDeltaColorMode(mode)}
                style={{
                  padding: '6px 14px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${deltaColorMode === mode ? colors.primary : colors.borderStrong}`,
                  background: deltaColorMode === mode ? colors.primarySoft : colors.surface,
                  color: deltaColorMode === mode ? colors.primary : colors.text,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {t(`settings_delta_color_${mode}`)}
              </button>
            ))}
          </div>
        </div>
        <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />
        {/* i18n 语言切换（ADR-010 Web 端） */}
        <SettingsRow
          Icon={Languages}
          title={t('settings_language')}
          subtitle={language === 'zh-CN' ? t('language_chinese') : t('language_english')}
          onClick={() => setLanguage(language === 'zh-CN' ? 'en-US' : 'zh-CN')}
        />
      </div>

      {/* 外观弹窗（ADR-274 P1：模式三态 + 主题包 + 高级自定义；与 ProfilePage/桌面端共用一份实现）
          改模式不再自动关闭——同屏还有主题包与高级项，关闭统一走「完成」/遮罩/Esc */}
      {showThemePicker && (
        <ThemePickerModal
          value={themePreference}
          onSelect={(mode: ThemePreference) => setThemePreference(mode)}
          onClose={() => setShowThemePicker(false)}
        />
      )}

      {/* 退出登录二次确认（对齐 confirm_dialog.dart 形态；服务端登出失败不阻塞本地清理） */}
      <ConfirmModal
        open={logoutConfirmOpen}
        title={t('profile_logout_confirm')}
        message={t('profile_logout_confirm_text')}
        confirmText={t('profile_logout_action')}
        cancelText={t('cancel')}
        onConfirm={() => {
          void (async () => {
            try {
              await authApi.logout();
            } catch {
              // 服务端登出失败不阻塞本地清理
            }
            clearSession();
            toast(t('profile_logout'), 'success');
          })();
          setLogoutConfirmOpen(false);
        }}
        onClose={() => setLogoutConfirmOpen(false)}
      />

      {/* 提示：本地阵容请使用真实加点以便对战计算；分享到社区时，个体值将按所选加点自动加满。*/}
      {notice && (
        <div
          style={{
            position: 'fixed',
            bottom: 24,
            left: '50%',
            transform: 'translateX(-50%)',
            background: colors.text,
            color: colors.surface,
            padding: '10px 20px',
            borderRadius: borderRadius.round,
            fontSize: 13,
            zIndex: 300,
          }}
        >
          {notice}
        </div>
      )}
    </div>
  );
}
