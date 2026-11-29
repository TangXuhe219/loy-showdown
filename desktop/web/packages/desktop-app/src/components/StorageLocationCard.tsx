/**
 * 存储位置卡片（ADR-182，2026-10-22）。
 *
 * 用户诉求（2026-10-22 拍板）：对局记录/日志/网页数据默认都在 C 盘 AppData，玩家想把它们
 * 放到自己的盘。本卡片提供三件事：
 * 1. **看得见**：分类占用（回放/账本/日志/网页缓存/临时件）；
 * 2. **管得住**：两类可再生数据的清理（临时文件、WebView2 缓存），不碰账本与回放；
 * 3. **搬得走**：选目录 → 立即复制 + 逐文件校验 → 重启完成最后一步（profile 被 WebView2 独占锁，
 *    只能在重启后、建窗之前搬）。
 *
 * ✅ L1-003（仅渲染，命令全走 lib/storageSettings）/ L1-007/008（样式取 tokens）
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { open } from '@tauri-apps/plugin-dialog';
import { colors, Modal, spacing, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { formatBytes } from '@web/core/settingsStorage';
import { getReplayUsage } from '@web/data/replayStore';
import {
  clearStorageCategory,
  migrateStorage,
  readStorageInfo,
  relaunchForStorage,
  type StorageInfo,
  type StorageMigrationReport,
} from '../lib/storageSettings';

interface UsageRow {
  key: string;
  bytes: number;
}

export function StorageLocationCard() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [replayBytes, setReplayBytes] = useState(0);
  const [busy, setBusy] = useState(false);
  const [restartOpen, setRestartOpen] = useState(false);
  const [report, setReport] = useState<StorageMigrationReport | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [next, replay] = await Promise.all([readStorageInfo(), getReplayUsage()]);
      setInfo(next);
      setReplayBytes(replay.bytes);
    } catch {
      /* 读取失败保持上一屏：存储信息不是启动阻断项 */
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const changeLocation = useCallback(async () => {
    const picked = await open({ directory: true, title: t('win_settings_storage_pick_title') });
    if (typeof picked !== 'string' || !picked.trim()) return;
    setBusy(true);
    try {
      const result = await migrateStorage(picked);
      setReport(result);
      setRestartOpen(true);
      await refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
    }
  }, [refresh, t, toast]);

  const resetLocation = useCallback(async () => {
    setBusy(true);
    try {
      const result = await migrateStorage(null);
      setReport(result);
      setRestartOpen(true);
      await refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
    }
  }, [refresh, toast]);

  const clean = useCallback(
    async (category: 'temp' | 'webcache') => {
      setBusy(true);
      try {
        const freed = await clearStorageCategory(category);
        toast(t('win_settings_storage_cleaned', { mb: (freed / (1024 * 1024)).toFixed(1) }));
        await refresh();
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), 'error');
      } finally {
        setBusy(false);
      }
    },
    [refresh, t, toast],
  );

  if (!info) return null;

  const rows: UsageRow[] = [
    { key: 'replay', bytes: replayBytes },
    { key: 'ledger', bytes: info.usage.ledgerBytes },
    { key: 'logs', bytes: info.usage.logBytes },
    { key: 'webcache', bytes: info.usage.webCacheBytes },
    { key: 'temp', bytes: info.usage.tempBytes },
  ];

  const smallBtn = (testid: string, label: string, onClick: () => void, disabled = false) => (
    <button
      key={testid}
      data-testid={testid}
      onClick={onClick}
      disabled={disabled || busy}
      style={{
        padding: '6px 12px',
        borderRadius: borderRadius.round,
        border: `1px solid ${colors.primary}`,
        background: colors.primarySoft,
        color: colors.primary,
        fontSize: 12,
        cursor: disabled || busy ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.55 : 1,
      }}
    >
      {label}
    </button>
  );

  return (
    <div style={{ marginBottom: spacing.lg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 15, fontWeight: 600, color: colors.text }}>
          {t('win_settings_storage_location_title')}
        </span>
        <span
          style={{
            fontSize: 11,
            padding: '2px 8px',
            borderRadius: borderRadius.round,
            background: colors.surfaceSecondaryStrong,
            color: colors.textSecondary,
          }}
        >
          {info.custom
            ? t('win_settings_storage_custom_badge')
            : t('win_settings_storage_default_badge')}
        </span>
      </div>

      <div
        data-testid="storage_root_path"
        style={{
          marginTop: 6,
          fontSize: 12,
          color: colors.textSecondary,
          wordBreak: 'break-all',
          lineHeight: 1.6,
        }}
      >
        {t('win_settings_storage_current')}：{info.root || '—'}
      </div>

      <div style={{ marginTop: 10 }}>
        {rows.map((row) => (
          <div
            key={row.key}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: spacing.md,
              fontSize: 12,
              color: colors.textSecondary,
              padding: '3px 0',
              borderBottom: `1px solid ${colors.border}`,
            }}
          >
            <span>{t(`win_settings_storage_usage_${row.key}`)}</span>
            <span style={{ color: colors.text, fontVariantNumeric: 'tabular-nums' }}>
              {formatBytes(row.bytes)}
            </span>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
        {smallBtn(
          'storage_change_location',
          busy ? t('win_settings_storage_migrating') : t('win_settings_storage_change'),
          () => void changeLocation(),
        )}
        {info.custom &&
          smallBtn(
            'storage_reset_location',
            t('win_settings_storage_reset'),
            () => void resetLocation(),
          )}
        {smallBtn(
          'storage_clean_temp',
          t('win_settings_storage_clean_temp'),
          () => void clean('temp'),
          info.usage.tempBytes === 0,
        )}
        {smallBtn(
          'storage_clean_webcache',
          t('win_settings_storage_clean_webcache'),
          () => void clean('webcache'),
          info.usage.webCacheBytes === 0,
        )}
      </div>

      <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 6, lineHeight: 1.6 }}>
        {t('win_settings_storage_desc')}
      </div>

      {info.pendingMigration ? (
        <div style={{ marginTop: 8, fontSize: 12, color: colors.warning, lineHeight: 1.6 }}>
          {t('win_settings_storage_pending', { path: info.pendingMigration.targetRoot })}
          {info.pendingMigration.lastError
            ? `（${info.pendingMigration.lastError}）`
            : null}
        </div>
      ) : null}

      <Modal
        open={restartOpen}
        onClose={() => setRestartOpen(false)}
        title={t('win_settings_storage_restart_title')}
        maxWidth={460}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
            <button
              type="button"
              onClick={() => setRestartOpen(false)}
              style={{
                padding: '8px 16px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.surfaceSecondaryStrong,
                color: colors.textSecondary,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {t('win_settings_storage_restart_later')}
            </button>
            <button
              type="button"
              data-testid="storage_restart_now"
              onClick={() => void relaunchForStorage()}
              style={{
                padding: '8px 16px',
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.primary,
                color: colors.onPrimary,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('win_settings_storage_restart_now')}
            </button>
          </div>
        }
      >
        <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.7 }}>
          {t('win_settings_storage_migrated', {
            files: report?.files ?? 0,
            mb: ((report?.bytes ?? 0) / (1024 * 1024)).toFixed(1),
            path: report?.target ?? '',
          })}
        </div>
        <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 8, lineHeight: 1.7 }}>
          {t('win_settings_storage_migrated_note')}
        </div>
      </Modal>
    </div>
  );
}

/** 只读降级 / 迁移失败的全局横幅（ADR-182）：问题必须在任何页面都看得见，不能只藏在设置里。 */
export function StorageAlertBanner() {
  const { t } = useTranslation();
  const [info, setInfo] = useState<StorageInfo | null>(null);

  useEffect(() => {
    void readStorageInfo()
      .then(setInfo)
      .catch(() => {
        /* 读取失败静默：存储信息不是启动阻断项 */
      });
  }, []);

  if (!info?.problem) return null;

  return (
    <div
      data-testid="storage_alert_banner"
      style={{
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: `${spacing.sm}px ${spacing.xxl}px`,
        background: colors.warningBg,
        borderBottom: `1px solid ${colors.warningBorder}`,
        fontSize: 13,
        color: colors.text,
        lineHeight: 1.6,
      }}
    >
      <span style={{ flex: 1, minWidth: 0 }}>
        <strong style={{ color: colors.error, marginRight: spacing.sm }}>
          {t('app_storage_problem_title')}
        </strong>
        {info.problem}
      </span>
      <a
        href="#/settings"
        style={{ flexShrink: 0, color: colors.primary, fontSize: 13, textDecoration: 'none' }}
      >
        {t('app_storage_problem_action')}
      </a>
    </div>
  );
}
