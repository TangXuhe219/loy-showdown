/**
 * 消息中心主页（对齐 Flutter message_center_page）
 * 区域1（AppBar）：标题『消息设置』+ 清除消息提醒按钮 + 三点菜单（消息设置 / 通讯录 / 防骚扰和互动人群设置）
 * 区域2（快捷入口）：三张卡片（回复与@ / 收到喜欢 / 新增粉丝），各带未读角标（99+ 封顶）
 * 区域3（消息列表）：官方消息入口（未读角标）+ 私信会话入口（未读角标）
 *
 * 未读角标：messageStore useSyncExternalStore 全局单例；子页标记已读后本页实时归零
 * 清除提醒：确认弹窗后调用 markAllNotificationsRead + markAllOfficialMessagesRead（对齐 Flutter _clearAllNotifications）
 * 数据源：messageStore 本地种子（服务端 API 未接收，与既有页面同策略）
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens）、L1-014（状态全局容器） */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { MessageCircle, Heart, Users, Megaphone, Mail, Eraser, MoreVertical, RefreshCw } from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, Modal, borderRadius } from '@loyshowdown/shared-ui';
import { useUnreadSummary, markAllNotificationsRead, markAllOfficialMessagesRead, syncServerNotifications } from '../data/messageStore';

/** 消息中心*/
export default function MessageCenterPage() {
  const { t } = useTranslation();
  const unread = useUnreadSummary();
  const [clearOpen, setClearOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  /** 快捷入口（对齐 Flutter _QuickEntries：回复与@ / 收到喜欢 / 新增粉丝提醒） */
  const quickEntries: { path: string; Icon: React.ElementType; label: string; unreadKey: 'replyAndMention' | 'like' | 'follow' }[] = [
    { path: '/messages/reply-mention', Icon: MessageCircle, label: t('msg_center_reply_mention'), unreadKey: 'replyAndMention' },
    { path: '/messages/likes', Icon: Heart, label: t('msg_center_likes_received'), unreadKey: 'like' },
    { path: '/messages/new-followers', Icon: Users, label: t('msg_center_new_followers'), unreadKey: 'follow' },
  ];

  // C6：进入消息中心同步服务端互动通知（登录态；未登录保留本地种子）
  useEffect(() => {
    void syncServerNotifications();
  }, []);

  /** 清除消息提醒（对齐 Flutter _clearAllNotifications：批量已读 + 角标归零） */
  const onClearAll = () => {
    markAllNotificationsRead();
    markAllOfficialMessagesRead();
    setClearOpen(false);
  };

  /** 手动刷新（停留期间重新拉服务端通知，桌面端无下拉手势；对齐参考端 RefreshIndicator 语义） */
  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void syncServerNotifications().finally(() => setRefreshing(false));
  };

  return (
    <div style={{ padding: spacing.xl }}>
      {/* 区域1：头部（对齐 Flutter AppBar：标题 + 清除提醒 + 三点菜单） */}
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: spacing.lg }}>
        <h1 data-testid="message_title" style={{ ...typography.h2, color: colors.text, flex: 1, minWidth: 0 }}>
          {t('msg_center_title')}
        </h1>
        <button aria-label={t('refresh')} title={t('refresh')} onClick={handleRefresh} style={iconBtnStyle}>
          <RefreshCw size={18} style={{ opacity: refreshing ? 0.5 : 1 }} aria-hidden />
        </button>
        <button
          aria-label={t('msg_center_clear_reminders')}
          title={t('msg_center_clear_reminders')}
          onClick={() => setClearOpen(true)}
          style={iconBtnStyle}
        >
          <Eraser size={18} aria-hidden />
        </button>
        <button aria-label={t('msg_center_more')} title={t('msg_center_more')} onClick={() => setMenuOpen(true)} style={iconBtnStyle}>
          <MoreVertical size={18} aria-hidden />
        </button>
      </div>

      {/* 区域2：快捷入口（对齐 Flutter _QuickEntries：三张卡片切换 + 未读角标） */}
      <div
        data-testid="quick_entries"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: spacing.md, marginBottom: spacing.lg }}
      >
        {quickEntries.map((q) => {
          const count = unread[q.unreadKey];
          return (
            <Link key={q.path} to={q.path} data-testid="quick_entry" style={{ textDecoration: 'none' }}>
              <div
                style={{
                  padding: spacing.md,
                  borderRadius: borderRadius.lg,
                  background: colors.surfaceSecondaryStrong,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 6,
                  position: 'relative',
                }}
              >
                {/* 图标必须显式取令牌色：lucide 走 currentColor，外层是 <Link>（a 元素）
                 * 未设 color 时会继承浏览器默认链接蓝 #0000EE，与暗色主题完全不搭（L1-007）。 */}
                <q.Icon size={24} style={{ color: colors.primary }} />
                <span style={{ ...typography.bodySmall, color: colors.text }}>{q.label}</span>
                {count > 0 && (
                  <span
                    data-testid="quick_entry_badge"
                    style={{
                      position: 'absolute',
                      top: 8,
                      right: 12,
                      background: colors.error,
                      color: '#fff',
                      fontSize: 11,
                      borderRadius: borderRadius.round,
                      padding: '1px 6px',
                      minWidth: 18,
                      textAlign: 'center',
                    }}
                  >
                    {count > 99 ? '99+' : count}
                  </span>
                )}
              </div>
            </Link>
          );
        })}
      </div>

      {/* 区域3：消息列表（官方消息入口 + 私信会话入口） */}
      <HarmonyCard style={{ padding: 0 }}>
        {/* 官方消息入口 */}
        <Link to="/messages/official" data-testid="official_entry" style={{ textDecoration: 'none' }}>
          <MessageEntryRow
            Icon={Megaphone}
            title={t('msg_center_official')}
            subtitle={t('msg_center_official_subtitle')}
            badge={unread.official}
          />
        </Link>
        <div style={{ height: 1, background: colors.border, marginLeft: 72 }} />
        {/* 私信入口（P2 已实现 个会话列表页） */}
        <Link to="/messages/conversations" data-testid="conversation_entry" style={{ textDecoration: 'none' }}>
          <MessageEntryRow
            Icon={Mail}
            title={t('msg_center_private_msg')}
            subtitle={t('msg_center_private_msg_subtitle')}
            badge={unread.conversation}
          />
        </Link>
      </HarmonyCard>

      {/* 清除消息提醒确认 */}
      <Modal open={clearOpen} onClose={() => setClearOpen(false)} title={t('msg_center_clear_reminders')} maxWidth={400}>
        <div style={{ ...typography.bodySmall, color: colors.textSecondary, marginBottom: spacing.lg }}>
          {t('msg_center_clear_confirm_text')}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: spacing.sm }}>
          <button onClick={() => setClearOpen(false)} style={ghostBtnStyle}>
            {t('cancel')}
          </button>
          <button onClick={onClearAll} style={primaryBtnStyle}>
            {t('confirm')}
          </button>
        </div>
      </Modal>

      {/* 三点菜单（消息设置/通讯录/防骚扰） */}
      <Modal open={menuOpen} onClose={() => setMenuOpen(false)} maxWidth={400} closeOnOverlay>
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          <MenuLink to="/messages/settings" label={t('msg_center_settings')} onClose={() => setMenuOpen(false)} />
          <MenuLink to="/messages/contacts" label={t('msg_center_contacts')} onClose={() => setMenuOpen(false)} />
          <MenuLink to="/messages/anti-harassment" label={t('msg_center_anti_harass')} onClose={() => setMenuOpen(false)} />
        </div>
      </Modal>
    </div>
  );
}

/** 菜单项（对齐 PopupMenuItem：点击跳转 + 关闭菜单） */
function MenuLink({ to, label, onClose }: { to: string; label: string; onClose: () => void }) {
  return (
    <Link
      to={to}
      onClick={onClose}
      style={{
        padding: '12px 14px',
        borderRadius: borderRadius.lg,
        color: colors.text,
        fontSize: 15,
        textDecoration: 'none',
      }}
      onMouseEnter={(e) => (e.currentTarget.style.background = colors.surfaceSecondary)}
      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
    >
      {label}
    </Link>
  );
}

/** 消息列表入口行（对齐 Flutter ListTile：图标圆 + 标题/副标签+ 未读角标 + chevronEnd*/
function MessageEntryRow({ Icon, title, subtitle, badge }: { Icon: React.ElementType; title: string; subtitle: string; badge: number }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.md,
        padding: spacing.md,
      }}
    >
      <span
        style={{
          width: 40,
          height: 40,
          borderRadius: '50%',
          background: colors.primarySoft,
          // 同上：整行在 <Link> 内，不显式设色时图标会继承浏览器默认链接蓝
          color: colors.primary,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 18,
          flexShrink: 0,
        }}
      >
        <Icon size={18} />
      </span>
      <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text }}>{title}</span>
        <span style={{ ...typography.caption, color: colors.textTertiary }}>{subtitle}</span>
      </span>
      {badge > 0 && (
        <span
          data-testid="entry_badge"
          style={{
            background: colors.error,
            color: '#fff',
            fontSize: 11,
            borderRadius: borderRadius.round,
            padding: '2px 6px',
            minWidth: 18,
            textAlign: 'center',
          }}
        >
          {badge > 99 ? '99+' : badge}
        </span>
      )}
      <span style={{ fontSize: 13, color: colors.textTertiary }} aria-hidden></span>
    </div>
  );
}

const iconBtnStyle: React.CSSProperties = {
  width: 40,
  height: 40,
  borderRadius: '50%',
  border: 'none',
  background: 'transparent',
  fontSize: 18,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: colors.text,
  marginLeft: 4,
};
const ghostBtnStyle: React.CSSProperties = {
  padding: '8px 18px',
  borderRadius: borderRadius.round,
  border: `1px solid ${colors.borderStrong}`,
  background: 'transparent',
  color: colors.text,
  fontSize: 14,
  cursor: 'pointer',
};
const primaryBtnStyle: React.CSSProperties = {
  padding: '8px 18px',
  borderRadius: borderRadius.round,
  border: 'none',
  background: colors.primary,
  color: '#FFFFFF',
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
};
