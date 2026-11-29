/**
 * 应用内更新入口（2026-10-21 首版；2026-11-20 按用户口径改为「按钮 → 公告卡片 → 底部更新」）。
 *
 * 用户口径（2026-11-20）：
 * 「发现新版本后应当出现一个按钮，点击之后呈现一个卡片，呈现更新的公告内容，
 *   卡片最下方有更新的按钮，下载更新然后自动安装。」
 *
 * 实现形态：
 * - 未发现新版本：什么都不渲染；
 * - 发现新版本：右下角常驻一颗胶囊按钮「发现新版本 vX」；
 * - 点击按钮：弹出居中卡片——标题 = 版本号 + 发布时间，正文 = 更新公告（只读结构化渲染），
 *   卡片最下方「立即更新」→ 应用内下载 + 验签 + passive 安装 + 自动重启；「稍后」收起；
 * - 下载/安装进度就地在卡片内展示（不另弹确认框——卡片本身就是确认）。
 *
 * 生命周期：启动延迟 2.5s 检查一次 + 常驻每 6h 复查；「稍后」只在本进程内生效
 * （下次启动仍会提示，防长期停在旧版）。检查失败一律静默（离线/未发布属常态）。
 *
 * ✅ 符合 L1-003（UI 只渲染；下载/验签/安装都在 lib/appUpdater + Rust）、
 *    L1-007/008（颜色/间距/圆角取 shared-ui tokens）、L2-016（插件调用收敛在 service）
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, typography } from '@loyshowdown/shared-ui';
import { isTauri } from '../lib/assistantCapture';
import {
  checkForAppUpdate,
  closePendingAppUpdate,
  installPendingAppUpdate,
  type AvailableAppUpdate,
  type AppUpdateProgress,
} from '../lib/appUpdater';
import { parseReleaseNotes } from '../lib/releaseNotes';

/** 每进程只检查一次（StrictMode 双挂载 / 路由重挂载不重复请求）。 */
let checkedThisLaunch = false;
/** 「稍后」仅本次启动内生效。 */
let dismissedThisLaunch = false;

/** 启动后延迟检查（让首屏与登录恢复先跑）。 */
const CHECK_DELAY_MS = 2500;
/** 常驻会话补充检查间隔（挂机数天也能收到新 beta）。 */
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

type Phase = 'idle' | 'downloading' | 'installing' | 'error';

function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/** 公告正文（结构化渲染；空说明显示占位文案）。 */
function ReleaseNotesBody({ notes }: { notes: string }) {
  const { t } = useTranslation();
  const blocks = parseReleaseNotes(notes);
  if (blocks.length === 0) {
    return (
      <div style={{ ...typography.bodySmall, color: colors.textSecondary }}>
        {t('win_update_notes_empty')}
      </div>
    );
  }
  return (
    <div data-testid="app_update_notes" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      {blocks.map((block, i) => {
        if (block.kind === 'spacer') return <div key={i} style={{ height: 6 }} />;
        if (block.kind === 'heading') {
          const size = block.level === 1 ? 16 : block.level === 2 ? 14 : 13;
          return (
            <div
              key={i}
              style={{
                fontSize: size,
                fontWeight: 700,
                color: colors.text,
                marginTop: block.level === 1 ? 0 : 6,
              }}
            >
              {block.text}
            </div>
          );
        }
        if (block.kind === 'bullet') {
          return (
            <div
              key={i}
              style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.7, paddingLeft: 14, textIndent: -14 }}
            >
              · {block.text}
            </div>
          );
        }
        return (
          <div key={i} style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.7 }}>
            {block.text}
          </div>
        );
      })}
    </div>
  );
}

export function UpdateBanner() {
  const { t } = useTranslation();
  const [update, setUpdate] = useState<AvailableAppUpdate | null>(null);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState<AppUpdateProgress>({ downloaded: 0, total: null });
  const [error, setError] = useState('');
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    let interval: number | null = null;
    const runCheck = () => {
      void checkForAppUpdate()
        .then((u) => {
          if (!aliveRef.current || !u || dismissedThisLaunch) return;
          setUpdate(u);
        })
        .catch(() => {
          /* 检查失败静默：离线/未发布/旧壳均属常态 */
        });
    };
    if (!isTauri() || checkedThisLaunch) return;
    checkedThisLaunch = true;
    const timer = window.setTimeout(runCheck, CHECK_DELAY_MS);
    interval = window.setInterval(runCheck, CHECK_INTERVAL_MS);
    return () => {
      aliveRef.current = false;
      window.clearTimeout(timer);
      if (interval !== null) window.clearInterval(interval);
    };
  }, []);

  /** 卡片底部「立即更新」：下载 + 安装（Windows 由安装器接手并自动重启）。 */
  const startInstall = useCallback(async () => {
    if (!update) return;
    setPhase('downloading');
    setError('');
    setProgress({ downloaded: 0, total: null });
    try {
      await installPendingAppUpdate((p) => {
        if (aliveRef.current) setProgress(p);
      });
      // Windows 正常路径：安装器接管后进程退出，不会走到这里；留在 UI 上作兜底提示。
      if (aliveRef.current) setPhase('installing');
    } catch (e) {
      if (!aliveRef.current) return;
      setPhase('error');
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [update]);

  /** 「稍后」：本次启动不再提示（下次启动仍会检查）。 */
  const dismiss = useCallback(() => {
    dismissedThisLaunch = true;
    setOpen(false);
    setUpdate(null);
    void closePendingAppUpdate();
  }, []);

  if (!update || dismissedThisLaunch) return null;

  const busy = phase === 'downloading' || phase === 'installing';
  const pct =
    progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;
  const dateText = update.date ? update.date.slice(0, 10) : '';

  return (
    <>
      {/* 常驻胶囊按钮：只在未展开卡片时显示 */}
      {!open && (
        <button
          data-testid="app_update_pill"
          onClick={() => setOpen(true)}
          style={{
            position: 'fixed',
            right: 24,
            bottom: 24,
            zIndex: 1200,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 16px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
            boxShadow: '0 6px 20px rgba(0,0,0,0.22)',
          }}
        >
          <span
            aria-hidden="true"
            style={{ width: 8, height: 8, borderRadius: 4, background: colors.onPrimary, opacity: 0.9 }}
          />
          {t('win_update_available_title', { version: update.version })}
        </button>
      )}

      {/* 公告卡片：标题 + 更新内容 + 最下方「立即更新」 */}
      {open && (
        <div
          role="presentation"
          onClick={() => {
            if (!busy) dismiss();
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1300,
            background: 'rgba(0,0,0,0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('win_update_available_title', { version: update.version })}
            data-testid="app_update_card"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 560,
              maxHeight: 'calc(100vh - 96px)',
              display: 'flex',
              flexDirection: 'column',
              background: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: borderRadius.xl,
              padding: spacing.lg,
              boxShadow: '0 18px 48px rgba(0,0,0,0.28)',
              boxSizing: 'border-box',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, marginBottom: 4 }}>
              <span style={{ fontSize: 17, fontWeight: 700, color: colors.text }}>
                {t('win_update_available_title', { version: update.version })}
              </span>
              {dateText ? (
                <span style={{ ...typography.caption, color: colors.textTertiary }}>
                  {t('win_update_release_date', { date: dateText })}
                </span>
              ) : null}
            </div>
            <div style={{ ...typography.caption, color: colors.textSecondary, marginBottom: spacing.md }}>
              {t('win_update_available_desc')}
            </div>

            {/* 更新公告（可滚动；卡片高度受视口限制） */}
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                border: `1px solid ${colors.border}`,
                borderRadius: borderRadius.lg,
                padding: spacing.md,
                background: colors.surfaceSecondary,
              }}
            >
              <div style={{ ...typography.caption, color: colors.textTertiary, marginBottom: 6 }}>
                {t('win_update_notes')}
              </div>
              <ReleaseNotesBody notes={update.notes} />
            </div>

            {/* 进度 / 错误 / 提示 */}
            {phase === 'downloading' && (
              <div style={{ marginTop: spacing.md }} data-testid="app_update_progress">
                <div style={{ ...typography.caption, color: colors.text, marginBottom: 6 }}>
                  {pct != null
                    ? t('win_update_downloading', { percent: pct })
                    : t('win_update_downloading_unknown', { mb: formatMb(progress.downloaded) })}
                </div>
                <div
                  style={{
                    height: 6,
                    borderRadius: 3,
                    background: colors.border,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: pct != null ? `${pct}%` : '30%',
                      background: colors.primary,
                      borderRadius: 3,
                      transition: 'width 0.2s ease',
                    }}
                  />
                </div>
              </div>
            )}
            {phase === 'installing' && (
              <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginTop: spacing.md }}>
                {t('win_update_installing')}
              </div>
            )}
            {phase === 'error' && (
              <div
                data-testid="app_update_error"
                style={{ ...typography.bodySmall, color: colors.error, marginTop: spacing.md, lineHeight: 1.6 }}
              >
                {t('win_update_failed', { message: error })}
              </div>
            )}
            {phase === 'idle' && (
              <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: spacing.md, lineHeight: 1.6 }}>
                {t('win_update_card_hint')}
                <br />
                {t('win_update_confirm_smartscreen')}
              </div>
            )}

            {/* 卡片最下方：稍后 + 立即更新 */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.lg }}>
              <button
                data-testid="app_update_later"
                onClick={dismiss}
                disabled={busy}
                style={{
                  padding: '8px 16px',
                  borderRadius: borderRadius.md,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.textSecondary,
                  fontSize: 13,
                  cursor: busy ? 'not-allowed' : 'pointer',
                  opacity: busy ? 0.5 : 1,
                }}
              >
                {t('win_update_later')}
              </button>
              <button
                data-testid="app_update_now"
                onClick={() => void startInstall()}
                disabled={busy}
                style={{
                  padding: '8px 20px',
                  borderRadius: borderRadius.md,
                  border: 'none',
                  background: colors.primary,
                  color: colors.onPrimary,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: busy ? 'not-allowed' : 'pointer',
                  opacity: busy ? 0.6 : 1,
                }}
              >
                {busy ? t('win_update_downloading', { percent: pct ?? 0 }) : t('win_update_now')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
