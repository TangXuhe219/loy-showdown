/**
 * 通知/聊天实时 toast（C6 消息）
 * 消费 notificationStore.active：收到新私信（EvtNewMessages）或新通知（EvtNotifications）时，
 * 在右上角展示轻提示（约 3s 消失，可点击跳转消息中心）。
 * 未读角标数字由 EvtNotification.unread_count 驱动（未接入角标 UI 前仅 store 持有）。
 * ✅ 符合 L1-005（UI 仅渲染/API 收口）、L1-007（令牌消费）
 */
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { useNotificationStore } from '../../stores/notificationStore';

/** toast 展示时长（毫秒） */
const TOAST_MS = 3000;

export default function NotificationToast() {
  const navigate = useNavigate();
  const active = useNotificationStore((s) => s.active);
  const unread = useNotificationStore((s) => s.unread);
  const consume = useNotificationStore((s) => s.consume);

  // 自动消费（隐藏）
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(consume, TOAST_MS);
    return () => clearTimeout(t);
  }, [active, consume]);

  if (!active) return null;

  const isMessage = active.kind === 'message';
  return (
    <div
      data-testid="notification_toast"
      onClick={() => {
        consume();
        if (isMessage) navigate('/messages/conversations');
        else navigate('/messages');
      }}
      style={{
        position: 'fixed',
        top: spacing.xl,
        right: spacing.lg,
        width: 300,
        zIndex: 1001,
        padding: `10px ${spacing.md}`,
        borderRadius: borderRadius.lg,
        background: colors.surface,
        boxShadow: '0 4px 16px rgba(0,0,0,0.12)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        gap: spacing.sm,
      }}
    >
      <span style={{ fontSize: 18 }}>{isMessage ? '💬' : '🔔'}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...typography.bodySmall, color: colors.text, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {active.title}
        </div>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {active.preview}
        </div>
      </div>
      {unread > 0 && (
        <span
          data-testid="notification_unread"
          style={{
            minWidth: 18,
            height: 18,
            borderRadius: borderRadius.chip,
            background: colors.accent,
            color: '#fff',
            fontSize: 11,
            lineHeight: '18px',
            textAlign: 'center',
            padding: '0 4px',
          }}
        >
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </div>
  );
}
