// @theme-fixed: 分享卡预览弹层（与 lineupShareCanvas 同先例的固定分享视觉）
/**
 * 对局概况分享卡预览弹层（ADR-493 D4）
 *
 * 行为：
 * - 打开时用确定性 `battle_digest/v1` + 已保存的结构化对局总结（若有）渲染 3:4 竖版分享图；
 * - 无 LLM/无已保存总结 → 确定性亮点回退；有校验通过的 review → 用 `review.share` 并标「AI 生成·推断」；
 * - 保存图片（PNG blob 下载，复用 triggerDownload）；复制文字版（digest.text_summary）；
 * - 二维码为固定模板（2026-12-18 用户要求）：有公开分享链接（P4 `battle_share/v1` 快照）
 *   时指向本局详情，无链接时由渲染器兜底指向站点首页。
 *
 * ✅ 符合 L1-003（Canvas 渲染在 battleShareCanvas.ts）、L2-018（令牌/复用）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius, useToast } from '@loyshowdown/shared-ui';
import type { BattleRecord } from '../../data/battleRecordStore';
import type { ReplayFrame } from '../../data/replayStore';
import { buildBattleDigest } from '../../core/battleDigest';
import { loadBattleSummary, type BattleSummaryRecord } from '../../data/battleSummaryStore';
import { detectBattlePlatform } from '../../service/battleSummaryService';
import { copyToClipboard } from '../../utils/clipboard';
import { triggerDownload } from '../../utils/downloadFile';
import { buildShareUrl } from '../../utils/shareUrl';
import { createBattleShare, deleteBattleShare } from '../../api/battleSummaryApi';
import { canvasToPngBlob } from './lineupShareCanvas';
import {
  battleShareImageFileName,
  renderBattleShareCanvas,
} from './battleShareCanvas';

export interface BattleShareModalProps {
  open: boolean;
  battle: BattleRecord;
  frames?: ReplayFrame[];
  onClose: () => void;
}

export default function BattleShareModal({ open, battle, frames = [], onClose }: BattleShareModalProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [creatingLink, setCreatingLink] = useState(false);
  const [revokingLink, setRevokingLink] = useState(false);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [summaryRec, setSummaryRec] = useState<BattleSummaryRecord | undefined>(undefined);
  const digest = useMemo(
    () => buildBattleDigest(battle, frames, { platform: detectBattlePlatform() }),
    [battle, frames],
  );

  // 读取本机已保存的对局总结（localStorage 配额满时存储层会降级读 IndexedDB，故用异步读）
  useEffect(() => {
    let cancelled = false;
    setSummaryRec(undefined);
    if (!open) return;
    void loadBattleSummary(battle.id).then((rec) => {
      if (!cancelled) setSummaryRec(rec);
    });
    return () => {
      cancelled = true;
    };
  }, [open, battle.id]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setBusy(true);
    setError(false);
    setPreviewUrl(null);
    void (async () => {
      try {
        const canvas = await renderBattleShareCanvas({
          digest,
          review: summaryRec?.review ?? null,
          qrUrl: shareUrl,
        });
        if (cancelled) return;
        canvasRef.current = canvas;
        setPreviewUrl(canvas.toDataURL('image/png'));
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // digest/summaryRec 随打开时数据冻结；依赖 open/battle.id；shareUrl 变化时重绘二维码
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, battle.id, shareUrl, summaryRec]);

  // 关闭弹层时清理分享链接状态（重新生成会创建新 token）
  useEffect(() => {
    if (!open) {
      setShareToken(null);
      setShareUrl(null);
      setCreatingLink(false);
      setRevokingLink(false);
      setLinkNotice(null);
    }
  }, [open]);

  if (!open) return null;

  const handleDownload = async (): Promise<void> => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await canvasToPngBlob(canvas);
      const url = URL.createObjectURL(blob);
      triggerDownload(url, battleShareImageFileName());
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch {
      toast(t('battle_share_render_failed'), 'warning');
    }
  };

  const handleCopyText = async (): Promise<void> => {
    const ok = await copyToClipboard(digest.text_summary);
    if (ok) toast(t('battle_share_copy_done'), 'success');
  };

  /** ADR-493 P4：用户显式生成公开分享快照 → token → 二维码/链接（服务端脱敏展示快照）。 */
  const handleCreateLink = async (): Promise<void> => {
    if (creatingLink || shareUrl) return;
    setCreatingLink(true);
    setLinkNotice(null);
    try {
      const res = await createBattleShare({
        digest,
        review: summaryRec?.review ?? null,
        frames,
        hide_names: true,
        expires_in_days: 30,
      });
      const url = buildShareUrl(`s/battle/${res.token}`);
      setShareToken(res.token);
      setShareUrl(url);
    } catch (e) {
      const status = (e as { response?: { status?: number } })?.response?.status;
      setLinkNotice(
        status === 401 || status === 403
          ? t('battle_share_link_login_required')
          : t('battle_share_link_failed'),
      );
    } finally {
      setCreatingLink(false);
    }
  };

  const handleCopyLink = async (): Promise<void> => {
    if (!shareUrl) return;
    const ok = await copyToClipboard(shareUrl);
    if (ok) toast(t('battle_share_link_copied'), 'success');
  };

  const handleRevokeLink = async (): Promise<void> => {
    if (!shareToken || revokingLink) return;
    setRevokingLink(true);
    try {
      await deleteBattleShare(shareToken);
      setShareToken(null);
      setShareUrl(null);
      toast(t('battle_share_revoked'), 'success');
    } catch {
      toast(t('battle_share_revoke_failed'), 'warning');
    } finally {
      setRevokingLink(false);
    }
  };

  return (
    <div
      data-testid="battle_share_modal"
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 300,
        padding: spacing.lg,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 560,
          maxHeight: '92vh',
          background: colors.surface,
          borderRadius: borderRadius.xl,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: `${spacing.md} ${spacing.lg}`,
            borderBottom: `1px solid ${colors.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ fontSize: 16, fontWeight: 600, color: colors.text }}>{t('battle_share_title')}</span>
          <button
            data-testid="battle_share_close"
            onClick={onClose}
            aria-label={t('battle_share_close')}
            style={{ border: 'none', background: 'transparent', color: colors.textSecondary, fontSize: 18, cursor: 'pointer', lineHeight: 1 }}
          >
            ✕
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: spacing.lg, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.md }}>
          {busy && <div style={{ fontSize: 13, color: colors.textSecondary }}>{t('battle_share_creating')}</div>}
          {error && !busy && (
            <div style={{ fontSize: 13, color: colors.error, textAlign: 'center' }}>{t('battle_share_render_failed')}</div>
          )}
          {previewUrl && !busy && (
            <img
              data-testid="battle_share_preview_img"
              src={previewUrl}
              alt={t('battle_share_title')}
              style={{ width: '100%', maxWidth: 390, borderRadius: borderRadius.xl, boxShadow: '0 6px 24px rgba(0,0,0,0.12)', display: 'block' }}
            />
          )}
          {previewUrl && !busy && (
            <div style={{ fontSize: 12, color: colors.textTertiary, textAlign: 'center' }}>
              {summaryRec?.review
                ? t('battle_share_ai_hint')
                : t('battle_share_hint')}
            </div>
          )}
          {linkNotice && (
            <div data-testid="battle_share_link_notice" style={{ fontSize: 12, color: colors.warning, textAlign: 'center' }}>
              {linkNotice}
            </div>
          )}
          {shareUrl ? (
            <div
              data-testid="battle_share_link_row"
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                gap: spacing.sm,
                padding: spacing.sm,
                borderRadius: borderRadius.lg,
                border: `1px solid ${colors.border}`,
                background: colors.surfaceSecondary,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ flex: 1, minWidth: 160 }}>
                <div style={{ fontSize: 10, color: colors.textTertiary }}>{t('battle_share_link_label')}</div>
                <div style={{ fontSize: 11, color: colors.textSecondary, wordBreak: 'break-all' }}>{shareUrl}</div>
              </div>
              <button
                data-testid="battle_share_copy_link"
                onClick={() => void handleCopyLink()}
                style={{
                  padding: '5px 10px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.textSecondary,
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                {t('battle_share_link_copy')}
              </button>
              <button
                data-testid="battle_share_revoke"
                onClick={() => void handleRevokeLink()}
                disabled={revokingLink}
                style={{
                  padding: '5px 10px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.error}`,
                  background: colors.surface,
                  color: colors.error,
                  fontSize: 11,
                  cursor: revokingLink ? 'wait' : 'pointer',
                }}
              >
                {t('battle_share_revoke')}
              </button>
            </div>
          ) : (
            <button
              data-testid="battle_share_create_link"
              onClick={() => void handleCreateLink()}
              disabled={busy || creatingLink}
              style={{
                padding: '7px 14px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.primary}`,
                background: colors.primarySoft,
                color: colors.primary,
                fontSize: 12,
                fontWeight: 600,
                cursor: busy || creatingLink ? 'wait' : 'pointer',
              }}
            >
              {creatingLink ? t('battle_share_link_creating') : t('battle_share_link_generate')}
            </button>
          )}
        </div>

        <div style={{ padding: spacing.md, borderTop: `1px solid ${colors.border}`, display: 'flex', gap: spacing.sm }}>
          <button
            data-testid="battle_share_copy_text"
            onClick={() => void handleCopyText()}
            disabled={busy}
            style={{
              flex: 1,
              padding: '10px 0',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.textSecondary,
              fontSize: 14,
              fontWeight: 600,
              cursor: busy ? 'wait' : 'pointer',
            }}
          >
            {t('battle_share_copy_text')}
          </button>
          <button
            data-testid="battle_share_download_btn"
            onClick={() => void handleDownload()}
            disabled={busy || !previewUrl}
            style={{
              flex: 2,
              padding: '10px 0',
              borderRadius: borderRadius.round,
              border: 'none',
              background: busy || !previewUrl ? colors.surfaceSecondaryStrong : colors.primary,
              color: busy || !previewUrl ? colors.textTertiary : '#FFFFFF',
              fontSize: 14,
              fontWeight: 600,
              cursor: busy ? 'wait' : 'pointer',
            }}
          >
            {t('battle_share_download')}
          </button>
        </div>
      </div>
    </div>
  );
}
