// @theme-fixed: 分享卡固定视觉语言（离屏 DOM/Canvas 导出，var() 不可用），不随应用主题（ADR-274 §9.12）
/**
 * 阵容分享预览弹层（T8，对齐 Flutter LineupSharePage）
 *
 * 行为（对齐 Flutter lineup_share_page.dart）：
 * - 打开时生成阵容码（exportLineupCode）→ Canvas 渲染 2340×1440 分享图（含阵容二维码）
 * - 下载图片：canvas.toBlob → a[download]（文件名 loyshowdown_YYYYMMDD_HHMMSS.png，
 *   对齐 Flutter _generateFileName；相册保存/系统分享为原生能力，Web 以下载替代——
 *   与 Flutter Web 以「复制阵容码」替代保存/分享同级的平台差异）
 * - 复制阵容码：Flutter Web 右上角按钮的等位入口
 * - 广场阵容详情（S17）后续复用本组件
 *
 * 呈现形态差异：Flutter 为独立路由页（AppBar「分享阵容」），Web 以弹层承载
 * （App.tsx 路由归他会话所有，本轮不改路由）；标题/预览/操作齐备。
 *
 * ✅ 符合 L1-003（Canvas 渲染纯逻辑在 lineupShareCanvas.ts）、L1-008（样式取 shared-ui tokens）
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { exportLineupCode } from '../../data/lineupCodeService';
import { copyToClipboard } from '../../utils/clipboard';
import { triggerDownload } from '../../utils/downloadFile';
import type { Team } from '../../data/teamStore';
import type { PetFamily } from '../../data/petCatalog';
import type { SkillEntry } from '../../data/skillCatalog';
import { canvasToPngBlob, renderLineupShareCanvas, shareImageFileName, type ShareInfoCard } from './lineupShareCanvas';

export interface LineupShareModalProps {
  open: boolean;
  team: Team;
  families: PetFamily[];
  skills: SkillEntry[];
  /** 共鸣魔法展示名（TeamEditPage 由 magics 反查；null = 未选择） */
  magicName: string | null;
  /** 卡片展开态（跟随当前界面；弹窗内不做开关，2026-11-23 用户口径） */
  expanded?: boolean;
  /** 右侧信息卡（跟随界面所选；数据由调用方按现有分析口径构造，L1-003） */
  infoCard?: ShareInfoCard | null;
  onClose: () => void;
}

// ── 分享图主题色（AN，对齐 share_settings_provider.dart accentColorHex）──
// 智能配色（2026-10-25 用户口径）：默认 'auto' = 依据队伍属性色自动派生（Canvas 内实现）；
// 预设色板 6 色保留为手动覆盖；自定义背景图为 Flutter 原生专属能力，Web 不做（任务口径「待裁决」）。
export const SHARE_ACCENT_AUTO = 'auto';
const SHARE_ACCENT_PRESETS = ['#C67B47', '#C0574F', '#4E8D7C', '#4A7BA6', '#8A63A9', '#B8860B'];
/** localStorage key 对齐参考端 SharedPreferences：share.background_accent_color */
const SHARE_ACCENT_KEY = 'share.background_accent_color';

function loadShareAccent(): string {
  try {
    const v = localStorage.getItem(SHARE_ACCENT_KEY);
    if (v && (v === SHARE_ACCENT_AUTO || SHARE_ACCENT_PRESETS.includes(v))) return v;
  } catch { /* 存储不可用回落默认 */ }
  return SHARE_ACCENT_AUTO;
}

/** 阵容分享预览弹层 */
export function LineupShareModal({ open, team, families, skills, magicName, expanded = false, infoCard = null, onClose }: LineupShareModalProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 分享图主题色（持久化，跨会话保留；AN 对齐 share_settings_provider.dart） */
  const [accentColor, setAccentColor] = useState<string>(() => loadShareAccent());
  const [error, setError] = useState<string | null>(null);
  const [lineupCode, setLineupCode] = useState<string | null>(null);
  /** 缺槽精灵名（无 game_base_conf_id 未编码；复制时缺槽明示用，2026-09-24） */
  const [missingNames, setMissingNames] = useState<string[]>([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // 打开时渲染分享图（阵容码 → Canvas → dataURL 预览）
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setBusy(true);
    setError(null);
    setPreviewUrl(null);
    (async () => {
      try {
        const res = await exportLineupCode(team, families, skills);
        const canvas = await renderLineupShareCanvas({ team, families, skills, lineupCode: res.code, magicName, accentColor, expanded, infoCard });
        if (cancelled) return;
        canvasRef.current = canvas;
        setLineupCode(res.code);
        setMissingNames(res.missingNames);
        setPreviewUrl(canvas.toDataURL('image/png'));
      } catch {
        if (!cancelled) setError(t('team_share_render_failed'));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // families/skills 随父页面加载完成后才打开弹层，此处仅依赖 open/team/accentColor
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, team, accentColor]);

  /** 下载图片（对齐 Flutter _onSaveImage 的 Web 替代：相册保存 → 浏览器下载） */
  const handleDownload = async () => {
    const canvas = canvasRef.current;
    if (!canvas || busy) return;
    try {
      const blob = await canvasToPngBlob(canvas);
      const url = URL.createObjectURL(blob);
      triggerDownload(url, shareImageFileName());
      URL.revokeObjectURL(url);
      toast(t('team_share_download_done'), 'success');
    } catch {
      toast(t('team_share_download_failed'), 'error');
    }
  };

  /** 复制阵容码（对齐 Flutter Web _onCopyLineupCode；三层降级 + 缺槽明示，2026-09-24） */
  const handleCopyCode = async () => {
    if (!lineupCode) {
      toast(t('team_share_code_generating'), 'warning');
      return;
    }
    const ok = await copyToClipboard(lineupCode);
    if (!ok) return; // 手动复制对话框已弹出
    if (missingNames.length > 0) {
      toast(t('lineup_code_export_missing_slots', { count: missingNames.length, names: missingNames.join('、') }), 'warning');
    } else {
      toast(t('team_share_code_copied'), 'success');
    }
  };

  /** 切换主题色：持久化（对齐 share.background_accent_color）+ 触发重渲染 */
  const handleAccentChange = (color: string) => {
    setAccentColor(color);
    try {
      localStorage.setItem(SHARE_ACCENT_KEY, color);
    } catch { /* 存储不可用仅会话内生效 */ }
  };

  if (!open) return null;

  return (
    <div
      data-testid="share_modal"
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300, padding: spacing.lg }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 860, maxHeight: '90vh', background: colors.surface, borderRadius: borderRadius.xl, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        {/* 头部：标题 + 关闭（对齐 Flutter AppBar「分享阵容」） */}
        <div style={{ padding: `${spacing.md} ${spacing.lg}`, borderBottom: `1px solid ${colors.border}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 16, fontWeight: 600, color: colors.text }}>{t('team_share_title')}</span>
          <button
            data-testid="share_close"
            onClick={onClose}
            aria-label={t('team_share_close')}
            style={{ border: 'none', background: 'transparent', color: colors.textSecondary, fontSize: 18, cursor: 'pointer', lineHeight: 1 }}
          >
            ✕
          </button>
        </div>

        {/* 预览区 */}
        <div style={{ flex: 1, overflowY: 'auto', padding: spacing.lg, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: spacing.md }}>
          {busy && <div style={{ fontSize: 13, color: colors.textSecondary }}>{t('team_share_creating')}</div>}
          {error && !busy && (
            <div style={{ fontSize: 13, color: colors.error, textAlign: 'center' }}>
              {error}
            </div>
          )}
          {previewUrl && !busy && (
            <img
              data-testid="share_preview_img"
              src={previewUrl}
              alt={t('team_share_title')}
              style={{ width: '100%', maxWidth: 780, borderRadius: borderRadius.xl, boxShadow: '0 6px 24px rgba(0,0,0,0.12)', display: 'block' }}
            />
          )}
          {previewUrl && !busy && (
            <div style={{ fontSize: 13, color: colors.textSecondary, textAlign: 'center' }}>
              {t('team_share_hint')}
            </div>
          )}
        </div>

        {/* 主题色选择（AN 对齐 share_settings_provider.dart accentColorHex；默认「智能」随属性色） */}
        <div style={{ padding: `0 ${spacing.md} ${spacing.sm}`, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
          <span style={{ fontSize: 13, color: colors.textSecondary }}>{t('team_share_accent_color')}</span>
          <button
            data-testid="share_accent_auto"
            onClick={() => handleAccentChange(SHARE_ACCENT_AUTO)}
            aria-label={t('team_share_accent_auto')}
            title={t('team_share_accent_auto')}
            style={{
              width: 22,
              height: 22,
              borderRadius: '50%',
              padding: 0,
              border: SHARE_ACCENT_AUTO === accentColor ? `2px solid ${colors.text}` : `1px solid ${colors.border}`,
              background: 'conic-gradient(from 220deg, #DD6E50, #D0AC28, #6BB85C, #5B9BD5, #DD6E50)',
              cursor: 'pointer',
              boxShadow: SHARE_ACCENT_AUTO === accentColor ? '0 0 0 2px rgba(0,0,0,0.08)' : 'none',
            }}
          />
          {SHARE_ACCENT_PRESETS.map((c) => (
            <button
              key={c}
              data-testid={`share_accent_${c.slice(1)}`}
              onClick={() => handleAccentChange(c)}
              aria-label={`${t('team_share_accent_color')} ${c}`}
              style={{
                width: 22,
                height: 22,
                borderRadius: '50%',
                padding: 0,
                border: c === accentColor ? `2px solid ${colors.text}` : `1px solid ${colors.border}`,
                background: c,
                cursor: 'pointer',
                boxShadow: c === accentColor ? '0 0 0 2px rgba(0,0,0,0.08)' : 'none',
              }}
            />
          ))}
        </div>

        {/* 操作区：复制阵容码 + 下载图片 */}
        <div style={{ padding: spacing.md, borderTop: `1px solid ${colors.border}`, display: 'flex', gap: spacing.sm }}>
          <button
            data-testid="share_copy_code_btn"
            onClick={handleCopyCode}
            disabled={busy}
            style={{ flex: 1, padding: '10px 0', borderRadius: borderRadius.round, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, fontSize: 14, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}
          >
            {t('team_share_copy_code')}
          </button>
          <button
            data-testid="share_download_btn"
            onClick={handleDownload}
            disabled={busy || !previewUrl}
            style={{ flex: 2, padding: '10px 0', borderRadius: borderRadius.round, border: 'none', background: busy || !previewUrl ? colors.surfaceSecondaryStrong : colors.primary, color: busy || !previewUrl ? colors.textTertiary : '#FFFFFF', fontSize: 14, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}
          >
            {t('team_share_download')}
          </button>
        </div>
      </div>
    </div>
  );
}
