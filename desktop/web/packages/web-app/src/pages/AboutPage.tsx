/**
 * 关于页（对齐 Flutter lib/pages/about_page.dart，Web 平台适配版）
 *
 * 结构（2026-09-30 二次拍板 · 高频入口移动至「我的」页后的收敛形态）：
 * - 应用图标 + 名称 + App 版本 + 数据包版本
 * - 关于：功能介绍 / 检查更新 / 支持作者
 *   （原「公告与支持」分区——更新公告/邀请有礼/反馈——已整体移动至「我的」页直达行，
 *   移动而非复制，避免双入口漂移；邀请红点随迁直达行）
 * - 法律条款 3 条：软件许可及服务协议 / 隐私保护指引摘要 / 隐私保护指引
 * - 底部备案与版权信息（联系方式外链 → externalLinks.ts）
 * - 采集开发者区已于 2026-11-30 迁出（ADR-431 → 洛克监控 app），本页不再有连点解锁门
 *
 * Web 版本语义特化（清单 §平台不适用 已认可）：
 * - App 版本 = 构建期注入的 VITE_APP_BUILD_ID（web 以版本探针 build_id 为版本语义）
 * - 数据包版本读 public/data/manifest.json（seedDataSource.loadManifest），缺失时不显示
 * - 「检查更新」= 主动拉取 version.json 对比 build_id；发现新版本清缓存后硬刷新
 *   （对齐 utils/webUpdateChecker.ts 的自动探针行为，此处为用户手动触发）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  Braces,
  ChevronRight,
  Heart,
  KeyRound,
  RefreshCw,
  Sparkles,
  Users,
} from 'lucide-react';
import {
  borderRadius,
  Button,
  colors,
  Modal,
  SectionTitle,
  spacing,
  typography,
  useToast,
} from '@loyshowdown/shared-ui';
import { seedDataSource } from '../data/seedDataSource';
import { CONTACT_WEBSITE_URL } from '../config/externalLinks';
import { unlockEasterEgg } from '../api/easterEgg';
import { useAuthStore } from '../stores/authStore';
import EasterEggOverlay from '../components/EasterEggOverlay';

/** 当前构建 ID（web 的版本语义，与 webUpdateChecker 同源） */
const BUILD_ID = import.meta.env.VITE_APP_BUILD_ID || 'dev';

/** 数据包版本信息（manifest.json 关键字段） */
interface PackVersionInfo {
  version: string;
  buildId: string;
}

/** 功能介绍弹窗条目 key 对（title/desc 同前缀，对齐 Flutter _FeatureItem 8 条） */
const FEATURE_ITEMS = [
  'showdown',
  'tools',
  'pokedex',
  'calc',
  'speed',
  'team',
  'type_chart',
  'other',
] as const;

/** 法律条款条目（对齐 Flutter 3 条） */
const LEGAL_ITEMS = [
  { titleKey: 'about_legal_service' },
  { titleKey: 'about_privacy_summary' },
  { titleKey: 'about_privacy_guide' },
] as const;

/** 关于页菜单行（icon + 标题 + 箭头 + 可选红点，对齐 Flutter _AboutMenuItem showDot） */
function AboutRow({
  Icon,
  title,
  onClick,
  showDot,
}: {
  Icon: import('react').ElementType;
  title: string;
  onClick: () => void;
  showDot?: boolean;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: '14px 16px',
        background: colors.surface,
        cursor: 'pointer',
      }}
    >
      <Icon size={18} style={{ color: colors.primary, flexShrink: 0 }} />
      <span style={{ flex: 1, ...typography.body, fontWeight: 500, color: colors.text }}>{title}</span>
      {showDot && (
        <span
          data-testid="about_red_dot"
          style={{ width: 8, height: 8, borderRadius: '50%', background: colors.error, flexShrink: 0 }}
        />
      )}
      <ChevronRight size={16} style={{ color: colors.textTertiary }} />
    </div>
  );
}

/** 居中弹窗（功能介绍 / 法律条款 / 检查更新共用壳） */
function CenterModal({
  title,
  children,
  onClose,
  okLabel,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  okLabel: string;
}) {
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.45)', /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
        zIndex: 400,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: colors.surface,
          borderRadius: borderRadius.xl,
          border: `1px solid ${colors.border}`,
          maxWidth: 480,
          width: '100%',
          maxHeight: '80vh',
          overflow: 'auto',
          padding: 20,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ ...typography.h3, color: colors.text, marginBottom: 12 }}>{title}</div>
        {children}
        <div style={{ marginTop: 16, textAlign: 'right' }}>
          <button
            onClick={onClose}
            style={{
              padding: '8px 18px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#fff',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {okLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 关于页。 */
export default function AboutPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  // 登录门禁数据源（未登录不给口令入口）
  const account = useAuthStore((s) => s.account);
  const [pack, setPack] = useState<PackVersionInfo | null>(null);
  const [showFeatureIntro, setShowFeatureIntro] = useState(false);
  const [legalTitle, setLegalTitle] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<string | null>(null);
  // 应用图标加载失败回退（对齐 Flutter about_page.dart errorBuilder：资源缺失退回占位图标）
  const [logoFailed, setLogoFailed] = useState(false);
  // 彩蛋口令弹窗（输入态 / 错误态；口令原文在 config/easterEgg.ts）
  const [showPasscode, setShowPasscode] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState('');
  // 校验失败文案（null = 无错误）；文案由**服务端返回的原因**决定，见 submitPasscode
  const [passcodeError, setPasscodeError] = useState<string | null>(null);
  const [checkingPasscode, setCheckingPasscode] = useState(false);
  // 彩蛋界面是否打开（**不是路由**：全屏覆盖层，没有地址可直入、没有历史项可后退回来）
  const [showEasterEgg, setShowEasterEgg] = useState(false);

  // 2026-11-30（ADR-431）：羁绊排行采集开发者区已迁出主应用（洛克监控 app），
  // 本页不再有连点解锁门与采集控制区。

  // 数据包版本（manifest.json；pack_version 缺失时不显示，对齐 Flutter packVersion == null 分支）
  useEffect(() => {
    let alive = true;
    seedDataSource
      .loadManifest()
      .then((m) => {
        if (!alive || !m?.pack_version) return;
        setPack({ version: String(m.pack_version), buildId: String(m.build_id ?? '') });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  /** 检查更新：拉取 version.json 对比 build_id（webUpdateChecker 的手动触发版） */
  const checkUpdate = async () => {
    if (checking) return;
    setChecking(true);
    setCheckResult(null);
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}version.json`, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = (await res.json()) as { build_id?: string };
      if (BUILD_ID !== 'dev' && info.build_id && info.build_id !== BUILD_ID) {
        // 发现新版本：提示后清理缓存并硬刷新（dev 构建不触发刷新）
        setCheckResult(t('about_check_update_found', { buildId: info.build_id }));
        try {
          const registrations = await navigator.serviceWorker.getRegistrations();
          await Promise.all(registrations.map((r) => r.unregister()));
        } catch { /* 忽略 */ }
        try {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        } catch { /* 忽略 */ }
        setTimeout(() => window.location.reload(), 1200);
      } else {
        setCheckResult(t('about_check_update_latest'));
      }
    } catch (e) {
      setCheckResult(t('about_check_update_failed', { message: (e as Error).message }));
    } finally {
      setChecking(false);
    }
  };

  /**
   * 打开口令弹窗。
   *
   * 登录门禁在前：未登录直接提示、不弹口令框（用户口径「登录才可以」）。
   * 每次打开都清空输入与错误态，避免上次残留。
   */
  const openPasscodeDialog = () => {
    if (!account) {
      toast(t('about_passcode_need_login'), 'info');
      return;
    }
    setPasscodeInput('');
    setPasscodeError(null);
    setShowPasscode(true);
  };

  const closePasscodeDialog = () => setShowPasscode(false);

  /**
   * 提交口令 → **服务端裁定**（ADR-088 §七）。
   *
   * 口令不在客户端比对（此前那份明文口令随 bundle 分发、反编译即得），而是提交给
   * POST /easter-egg/unlock，由服务端做「口令 + 账号白名单」双闸判定。三种拒绝给出
   * **不同提示**——尤其「口令对但账号无权限」必须说清楚，否则用户会以为是自己记错了口令。
   *
   * 放行后是**打开覆盖层**而非 navigate：彩蛋界面没有路由，地址栏不留痕迹，
   * 关掉之后也无法用浏览器后退「跳回来」。
   */
  const submitPasscode = async () => {
    if (checkingPasscode) return;
    setCheckingPasscode(true);
    setPasscodeError(null);
    const outcome = await unlockEasterEgg(passcodeInput);
    setCheckingPasscode(false);
    if (outcome.allowed) {
      setShowPasscode(false);
      setPasscodeInput('');
      setShowEasterEgg(true);
      return;
    }
    setPasscodeError(t(`about_passcode_err_${outcome.reason}`));
  };

  // 彩蛋界面接管整屏：本页内容整体不渲染（不是「叠一层」），
  // 既避免焦点/朗读穿透到后面的关于页，也让「关闭 = 回到关于」语义干净。
  if (showEasterEgg) {
    return <EasterEggOverlay onClose={() => setShowEasterEgg(false)} />;
  }

  return (
    <div style={{ padding: spacing.xl, maxWidth: 720, margin: '0 auto' }}>
      <h1 style={{ ...typography.h2, color: colors.text, marginBottom: spacing.lg }}>
        {t('about_title')}
      </h1>

      {/* ── 应用图标 + 名称 + 版本 ── */}
      <div style={{ textAlign: 'center', padding: `${spacing.xl}px 0`, }}>
        <div
          style={{
            width: 88,
            height: 88,
            margin: '0 auto',
            borderRadius: borderRadius.xxl,
            overflow: 'hidden',
            background: colors.primarySoft,
            border: `1px solid ${colors.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 48,
          }}
        >
          {logoFailed ? (
            '⚔️'
          ) : (
            <img
              src={`${import.meta.env.BASE_URL}icons/app_logo.png`}
              alt={t('about_app_name')}
              width={88}
              height={88}
              onError={() => setLogoFailed(true)}
              style={{ width: 88, height: 88, objectFit: 'cover', display: 'block' }}
            />
          )}
        </div>
        <div style={{ ...typography.h3, color: colors.text, marginTop: spacing.md, fontWeight: 700 }}>
          {t('about_app_name')}
        </div>
        {/* 版本行 + 数据包行（纯展示；采集开发者区已迁出，见 ADR-431） */}
        <div style={{ marginTop: 6 }}>
          <div style={{ ...typography.caption, color: colors.textSecondary }}>
            {t('about_version_format', { version: BUILD_ID })}
          </div>
          {pack && (
            <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: 2 }}>
              {t('about_pack_version_format', { version: pack.version })}
              {pack.buildId ? ` · ${pack.buildId}` : ''}
            </div>
          )}
        </div>
      </div>

      {/* ── 公告与支持（2026-09-30 二次拍板：公告/邀请/反馈已「移动」至「我的」页直达行，
          此处整区移除——移动而非复制，避免双入口漂移；红点随迁直达行） ── */}

      {/* ── 关于 ── */}
      <SectionTitle title={t('about_group_about')} />
      <div style={{ background: colors.surface, borderRadius: borderRadius.xl, border: `1px solid ${colors.border}`, overflow: 'hidden' }}>
        <AboutRow Icon={Sparkles} title={t('about_feature_intro')} onClick={() => setShowFeatureIntro(true)} />
        <Divider />
        <AboutRow Icon={RefreshCw} title={t('about_check_update')} onClick={checkUpdate} />
        <Divider />
        <AboutRow Icon={Heart} title={t('about_support_author')} onClick={() => navigate('/support-author')} />
        <Divider />
        {/* ADR-563：开发者与创作者门户入口（2026-11-22 口径：关于类唯一入口归本页，不另开导航 Tab）。 */}
        <AboutRow Icon={Braces} title={t('about_creators_portal')} onClick={() => navigate('/creators')} />
        <Divider />
        {/* 彩蛋口令入口（可见行，命中口令才跳隐藏页）：
            口令原文 / 跳转路由 / 下载项单点在 config/easterEgg.ts，本页不写死任何字符串 */}
        <AboutRow Icon={KeyRound} title={t('about_passcode_entry')} onClick={openPasscodeDialog} />
      </div>
      {(checking || checkResult) && (
        <div style={{ marginTop: 8, ...typography.caption, color: colors.textSecondary, textAlign: 'center' }}>
          {checking ? t('about_checking_update') : checkResult}
        </div>
      )}

      {/* ── 法律条款 ── */}
      <div style={{ background: colors.surface, borderRadius: borderRadius.xl, border: `1px solid ${colors.border}`, overflow: 'hidden', marginTop: spacing.lg }}>
        {LEGAL_ITEMS.map((item, idx) => (
          <div key={item.titleKey}>
            {idx > 0 && <Divider />}
            <div
              role="button"
              tabIndex={0}
              onClick={() => setLegalTitle(t(item.titleKey))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setLegalTitle(t(item.titleKey));
                }
              }}
              style={{ display: 'flex', alignItems: 'center', gap: spacing.md, padding: '12px 16px', cursor: 'pointer' }}
            >
              <span style={{ flex: 1, fontSize: 13, color: colors.primary }}>{t(item.titleKey)}</span>
              <ChevronRight size={14} style={{ color: colors.textTertiary }} />
            </div>
          </div>
        ))}
      </div>

      {/* ── 社群次级入口（2026-10-25 社群入口批）：主入口在「我的」页直达行，
          此处为低频兜底触点（运营触达类入口与 2026-09-30 收敛决策一致，不在关于组占行） ── */}
      <div style={{ marginTop: spacing.xl, textAlign: 'center' }}>
        <button
          onClick={() => navigate('/community')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: spacing.sm,
            padding: '10px 24px',
            borderRadius: borderRadius.round,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            color: colors.text,
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <Users size={16} style={{ color: colors.primary }} aria-hidden />
          {t('community_title')}
        </button>
      </div>

      {/* ── 底部备案与版权信息 ── */}
      <div
        style={{
          marginTop: spacing.xl,
          textAlign: 'center',
          fontSize: 11,
          color: colors.textTertiary,
          lineHeight: 1.8,
        }}
      >
        <div>
          <a
            href={CONTACT_WEBSITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: colors.primary, textDecoration: 'underline' }}
          >
            {t('about_footer_contact')}
          </a>
        </div>
        <div>{t('about_footer_icp')}</div>
        <div>{t('about_footer_algorithm')}</div>
        <div>© 2026 Loy Showdown Team. All rights reserved.</div>
        <div style={{ opacity: 0.6, fontSize: 10 }}>Loy Showdown · Luoyi Battle Platform</div>
      </div>

      {/* ── 功能介绍弹窗 ── */}
      {showFeatureIntro && (
        <CenterModal title={t('about_feature_intro')} onClose={() => setShowFeatureIntro(false)} okLabel={t('about_dismiss')}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {FEATURE_ITEMS.map((key) => (
              <div key={key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <span style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text, flexShrink: 0 }}>
                  • {t(`about_feature_${key}_title`)}
                </span>
                <span style={{ ...typography.caption, color: colors.textSecondary }}>
                  {t(`about_feature_${key}_desc`)}
                </span>
              </div>
            ))}
          </div>
        </CenterModal>
      )}

      {/* ── 彩蛋口令弹窗：命中即跳隐藏页，未命中就地报错（不弹 toast，错误紧贴输入框） ── */}
      <Modal
        open={showPasscode}
        onClose={closePasscodeDialog}
        title={t('about_passcode_dialog_title')}
        maxWidth={360}
        footer={
          <>
            <Button variant="secondary" onClick={closePasscodeDialog}>
              {t('about_dismiss')}
            </Button>
            <Button loading={checkingPasscode} onClick={() => void submitPasscode()}>
              {t('about_passcode_confirm')}
            </Button>
          </>
        }
      >
        <input
          autoFocus
          type="text"
          value={passcodeInput}
          onChange={(ev) => {
            setPasscodeInput(ev.target.value);
            setPasscodeError(null);
          }}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter') void submitPasscode();
          }}
          placeholder={t('about_passcode_placeholder')}
          aria-label={t('about_passcode_dialog_title')}
          aria-invalid={passcodeError !== null}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: '10px 12px',
            borderRadius: borderRadius.ctrl,
            border: `1px solid ${passcodeError ? colors.error : colors.border}`,
            background: colors.surfaceSecondary,
            color: colors.text,
            ...typography.body,
            outline: 'none',
          }}
        />
        {passcodeError && (
          <div style={{ marginTop: spacing.sm, ...typography.caption, color: colors.error }}>
            {passcodeError}
          </div>
        )}
      </Modal>

      {/* ── 法律条款弹窗（占位文案，对齐 Flutter） ── */}
      {legalTitle && (
        <CenterModal title={legalTitle} onClose={() => setLegalTitle(null)} okLabel={t('about_got_it')}>
          <div style={{ ...typography.body, color: colors.textSecondary }}>
            {t('about_legal_not_provided')}
          </div>
        </CenterModal>
      )}

      {/* 2026-11-30（ADR-431）：采集开发者区已迁出主应用（洛克监控 app），本页不再渲染。 */}

    </div>
  );
}

/** 分隔线（卡片内行间距） */
function Divider() {
  return <div style={{ height: 1, background: colors.border, margin: '0 16px' }} />;
}
