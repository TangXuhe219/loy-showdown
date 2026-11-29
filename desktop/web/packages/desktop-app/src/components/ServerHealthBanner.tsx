/**
 * 服务端不可达提示条（2026-10-28 用户口径：连通性自动检测，出问题就报具体原因）
 *
 * 与设置页旧「服务器 / 网关」卡的区别：
 * - 没有任何输入框、应用 / 测试 / 断开按钮（地址固定，用户不需要也不应该操作）；
 * - 只在**自动探测确认失败**时出现，恢复后自动收起；
 * - 文案按失败原因分类（无网络 / 超时 / HTTP 状态 / 网络不可达 / 响应异常 / 地址被阻止）。
 *
 * 数据源 = lib/serverHealth 的模块级快照（探测在 main.tsx 启动，壳层只渲染）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，探测与分类在 lib）/ L1-007（样式取 tokens）
 */
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing } from '@loyshowdown/shared-ui';
import {
  getServerHealth,
  subscribeServerHealth,
  type ServerHealthErrorCode,
} from '../lib/serverHealth';

export function ServerHealthBanner() {
  const { t } = useTranslation();
  const health = useSyncExternalStore(subscribeServerHealth, getServerHealth, getServerHealth);

  // 只在「确定失败」时出现；探测中 / 未知状态不打扰用户。
  if (health.status !== 'offline') return null;

  const code: ServerHealthErrorCode = health.errorCode ?? 'network';
  const reason = t(`win_server_error_${code}`, { detail: health.errorDetail ?? '' });

  return (
    <div
      data-testid="server_health_banner"
      role="status"
      aria-live="polite"
      style={{
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: `${spacing.sm}px ${spacing.xxl}px`,
        background: colors.errorBg,
        borderBottom: `1px solid ${colors.errorBorder}`,
        fontSize: 13,
        color: colors.text,
      }}
    >
      <span style={{ flex: 1, minWidth: 0, lineHeight: 1.5 }}>
        <strong style={{ color: colors.error }}>{t('win_server_unreachable_title')}</strong>
        <span style={{ color: colors.textSecondary, marginLeft: spacing.sm }}>{reason}</span>
        <span style={{ color: colors.textTertiary, marginLeft: spacing.sm }}>
          {t('win_server_retry_hint')}
        </span>
      </span>
    </div>
  );
}
