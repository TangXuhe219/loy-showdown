/**
 * 客户端下载页（2026-11-29：原「内测申请页」改为纯下载页）。
 *
 * 口径：
 * - 登录即可下载，**没有申请/审批流程**；
 * - 版本号与大小取自服务端登记表（`GET /download/installer`），页面不写死版本；
 * - 服务端按运营总闸回 `available:false` 时只显示「安装包未提供」，不渲染下载按钮；
 * - 客户端内置「应用内更新」，装一次后续不必回本页。
 *
 * ✅ L1-002（API 层收口）、L1-005（UI 不直接调 API）、L1-019（不可用态显式说明）
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { useAuthStore } from '../stores/authStore';
import { downloadApi, type ClientInstaller, type ClientPlatform } from '../api/download';
import { useLatestRelease } from '../hooks/useLatestRelease';
import { resolveDownloadViewState } from '../utils/clientDownload';
import { formatBytes } from '../core/settingsStorage';

function httpStatus(e: unknown): number | undefined {
  return (e as { response?: { status?: number } })?.response?.status;
}

/** 单端下载区块（Windows / Android 共用）。 */
function ClientDownloadBlock({
  title,
  hint,
  installer,
  errorText,
  fallbackVersion,
  fallbackSize,
  warning,
  unavailableText,
}: {
  title: string;
  hint: string;
  installer?: ClientInstaller;
  errorText?: string;
  fallbackVersion?: string | null;
  fallbackSize?: number;
  warning: ReactNode;
  unavailableText?: string;
}) {
  const view = resolveDownloadViewState(installer, errorText);
  const unavailable = view === 'unavailable';
  const version = installer?.version ?? fallbackVersion ?? null;
  const size = installer?.size ?? fallbackSize ?? 0;
  const meta = [version ? `v${version}` : '', size > 0 ? formatBytes(size) : '']
    .filter(Boolean)
    .join(' · ');
  return (
    <div
      style={{
        marginTop: spacing.md,
        padding: 12,
        borderRadius: borderRadius.r10,
        border: `1px dashed ${colors.border}`,
        background: colors.surfaceSecondary,
      }}
    >
      <div style={{ ...typography.body, fontWeight: 700, color: colors.text }}>{title}</div>
      {!unavailable && (
        <div style={{ ...typography.caption, color: colors.textSecondary, marginTop: 4, lineHeight: 1.7 }}>
          {hint}
        </div>
      )}
      {!unavailable && meta && (
        <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 4 }}>最新版本 {meta}</div>
      )}
      {unavailable ? (
        <div style={{ marginTop: 8, ...typography.bodySmall, color: colors.textSecondary }}>
          {unavailableText || '安装包未提供'}
        </div>
      ) : view === 'ready' && installer?.url ? (
        <a
          href={installer.url}
          download
          style={{
            display: 'inline-block',
            marginTop: 8,
            padding: '8px 14px',
            borderRadius: borderRadius.round,
            background: colors.primary,
            color: colors.onPrimary,
            fontSize: 13,
            fontWeight: 600,
            textDecoration: 'none',
          }}
        >
          下载安装包（最新版）
        </a>
      ) : (
        <div
          style={{
            marginTop: 8,
            ...typography.caption,
            color: view === 'error' ? colors.error : colors.textSecondary,
          }}
        >
          {view === 'error' ? errorText || '获取下载地址失败，请稍后刷新重试' : '正在获取下载地址…'}
        </div>
      )}
      {!unavailable && (
        <div
          style={{
            marginTop: 10,
            padding: '8px 10px',
            borderRadius: borderRadius.md,
            background: colors.warningBg,
            border: `1px solid ${colors.warningBorder}`,
            ...typography.caption,
            color: colors.text,
            lineHeight: 1.7,
          }}
        >
          {warning}
        </div>
      )}
    </div>
  );
}

export default function DownloadPage() {
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const [installers, setInstallers] = useState<Partial<Record<ClientPlatform, ClientInstaller>>>({});
  const [installerErrors, setInstallerErrors] = useState<Partial<Record<ClientPlatform, string>>>({});
  const { release: windowsRelease } = useLatestRelease('windows');
  const { release: androidRelease } = useLatestRelease('android');

  useEffect(() => {
    if (!account) {
      setInstallers({});
      setInstallerErrors({});
      return;
    }
    let alive = true;
    setInstallers({});
    setInstallerErrors({});
    (['windows', 'android'] as const).forEach((p) => {
      void downloadApi
        .installer(p)
        .then((it) => {
          if (!alive || it.platform !== p) return;
          setInstallers((prev) => ({ ...prev, [p]: it }));
        })
        .catch((e) => {
          if (!alive) return;
          if (httpStatus(e) === 401) {
            setInstallerErrors((prev) => ({ ...prev, [p]: '请先登录后下载' }));
            return;
          }
          const msg =
            httpStatus(e) === 503
              ? '安装包暂未就绪，请稍后刷新重试'
              : '获取下载地址失败，请稍后刷新重试';
          setInstallerErrors((prev) => ({ ...prev, [p]: msg }));
        });
    });
    return () => {
      alive = false;
    };
  }, [account]);

  return (
    <div style={{ maxWidth: 760, margin: '0 auto', padding: `${spacing.lg}px ${spacing.md}px` }}>
      <div style={{ ...typography.h2, color: colors.text }}>客户端下载</div>
      <div style={{ ...typography.body, color: colors.textSecondary, marginTop: 8, lineHeight: 1.8 }}>
        登录后即可下载 Windows / Android 客户端，无需申请。安装一次后，后续版本由客户端启动时提示并一键更新。
      </div>

      {!account && (
        <div
          style={{
            marginTop: spacing.lg,
            padding: 16,
            borderRadius: borderRadius.r10,
            border: `1px solid ${colors.border}`,
            background: colors.surfaceSecondary,
            ...typography.body,
            color: colors.textSecondary,
          }}
        >
          请先
          <button
            type="button"
            onClick={() => navigate('/login')}
            style={{
              border: 'none',
              background: 'none',
              color: colors.primary,
              cursor: 'pointer',
              padding: '0 4px',
              fontSize: 'inherit',
            }}
          >
            登录
          </button>
          后下载。
        </div>
      )}

      {account && (
        <>
          <ClientDownloadBlock
            title="Windows 客户端（最新版）"
            hint="含悬浮战斗助手、对局历史与回放、一键日志上传、应用内自动更新。首次运行如提示缺少数据组件，按页面指引一键安装（随包提供）。"
            installer={installers.windows}
            errorText={installerErrors.windows}
            fallbackVersion={windowsRelease?.version}
            fallbackSize={windowsRelease?.sizeBytes}
            warning={
              <>
                <b>首次运行提示：</b>应用未签名，Windows 可能弹出「Windows 已保护你的电脑」—— 点
                <b>「更多信息」→「仍要运行」</b> 即可，每个版本只需一次。这不是病毒提示，是未签名应用的默认拦截。
              </>
            }
          />
          <ClientDownloadBlock
            title="Android 客户端（APK）"
            hint="与线上版本同一签名，可直接覆盖安装；安装后用当前账号登录，后续版本在应用内提示更新。"
            installer={installers.android}
            errorText={installerErrors.android}
            fallbackVersion={androidRelease?.version}
            fallbackSize={androidRelease?.sizeBytes}
            unavailableText="Android 安装包未提供"
            warning={
              <>
                <b>安装提示：</b>浏览器首次下载 APK 需允许「安装未知来源应用」；安装前可核对本页显示的版本号与大小。
              </>
            }
          />
          <div
            style={{
              marginTop: spacing.lg,
              ...typography.caption,
              color: colors.textTertiary,
              lineHeight: 1.8,
            }}
          >
            安装包内的 `BUILD_INFO.json` 记录了实际构建 commit；如与页面版本不符，请勿安装并反馈。
            旧版本升级请直接覆盖安装，不要卸载（避免本地对局历史丢失）。
          </div>
        </>
      )}
    </div>
  );
}
