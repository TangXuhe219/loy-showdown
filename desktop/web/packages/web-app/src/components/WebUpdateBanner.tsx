/**
 * Web 新版本可用提示条（2026-10-14 探针交互修订配套件）
 *
 * 监听 webUpdateChecker 的 WEB_UPDATE_EVENT，右下角常驻轻提示「新版本可用 ·
 * 点击更新」——**不再自动整页刷新**（原行为在评价/对局等长交互会话中每 5 分钟
 * 打断一次，用户 2026-10-14 实机反馈）。用户点击才清缓存 + 硬刷新
 * （applyWebUpdate）。同屏只出现一次（事件重复派发幂等）。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import { WEB_UPDATE_EVENT, applyWebUpdate, dismissWebUpdate } from '../utils/webUpdateChecker';
import {
  IMMERSIVE_BEGIN_EVENT,
  IMMERSIVE_END_EVENT,
  isImmersiveActive,
} from '../utils/immersiveSession';

export default function WebUpdateBanner() {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const [applying, setApplying] = useState(false);
  /** 本次提示对应的目标版本（用户点 × 时按它记住忽略态，同一目标不再重复弹） */
  const [latestBuildId, setLatestBuildId] = useState<string | null>(null);
  /** 沉浸会话（评价弹窗打开中）期间不显示——已显示的也隐藏，会话结束恢复。
   * 2026-10-14 用户拍板：评价要完全沉浸，连提示条都不出现。 */
  const [immersive, setImmersive] = useState(isImmersiveActive());

  useEffect(() => {
    const onUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ latestBuildId?: string }>).detail;
      setLatestBuildId(detail?.latestBuildId ?? null);
      setVisible(true);
    };
    const onImmersiveChange = () => setImmersive(isImmersiveActive());
    window.addEventListener(WEB_UPDATE_EVENT, onUpdate);
    window.addEventListener(IMMERSIVE_BEGIN_EVENT, onImmersiveChange);
    window.addEventListener(IMMERSIVE_END_EVENT, onImmersiveChange);
    return () => {
      window.removeEventListener(WEB_UPDATE_EVENT, onUpdate);
      window.removeEventListener(IMMERSIVE_BEGIN_EVENT, onImmersiveChange);
      window.removeEventListener(IMMERSIVE_END_EVENT, onImmersiveChange);
    };
  }, []);

  if (!visible || immersive) return null;

  const onUpdateClick = async () => {
    if (applying) return;
    // 用户已明确选择更新：先记下目标版本，避免「刷新后仍未生效」时每 5 分钟再次打扰
    // （典型场景：服务端只 bump 了数据包版本、静态 /app/data 未随站点重部署）。
    if (latestBuildId) dismissWebUpdate(latestBuildId);
    setApplying(true);
    await applyWebUpdate();
  };

  const onDismiss = () => {
    if (latestBuildId) dismissWebUpdate(latestBuildId);
    setVisible(false);
  };

  return (
    <div
      data-testid="web_update_banner"
      style={{
        position: 'fixed',
        right: spacing.md,
        bottom: spacing.md,
        zIndex: 400,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        background: colors.surface,
        color: colors.text,
        borderRadius: borderRadius.lg,
        boxShadow: '0 4px 16px rgba(0,0,0,0.18)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
        border: `1px solid ${colors.primary}55`,
        padding: '8px 14px',
        fontSize: 12,
      }}
    >
      <span style={{ color: colors.textSecondary }}>{t('web_update_available')}</span>
      <button
        onClick={onUpdateClick}
        disabled={applying}
        style={{
          border: 'none',
          background: colors.primary,
          color: '#FFFFFF',
          borderRadius: borderRadius.round,
          padding: '6px 14px',
          fontSize: 12,
          fontWeight: 700,
          cursor: applying ? 'default' : 'pointer',
        }}
      >
        {applying ? t('web_update_applying') : t('web_update_apply')}
      </button>
      <button
        onClick={onDismiss}
        aria-label={t('web_update_dismiss')}
        style={{
          border: 'none',
          background: 'transparent',
          color: colors.textTertiary,
          fontSize: 15,
          lineHeight: 1,
          cursor: 'pointer',
          padding: '0 2px',
        }}
      >
        ×
      </button>
    </div>
  );
}
