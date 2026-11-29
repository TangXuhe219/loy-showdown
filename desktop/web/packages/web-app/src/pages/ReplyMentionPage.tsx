/**
 * 回复与@列表页（对齐 Flutter reply_mention_page）
 *
 * - 筛选切换条：全 / 仅@我（对齐 _FilterBar + _FilterChip）
 * - 每条卡片：发送者头像 + 昵称 + 回复/@内容 + 时间 + 未读蓝点（左列）
 *   + 右侧源内容面板（源类型标签 + 源标签 + 被回复评论预览）
 * - 进入页面自动按类型标记已读（reply / mention）→ 消息中心角标联动归零
 * - 点击卡片：标记已读 + 按 sourceType 跳源内容页（S10，对齐 _markRead + NotificationNavigation.push；
 *   comment 类型 sourceId 为评论 ID 无法定位 → toast 提示，对齐 Flutter 降级文案）
 * - 卡片「回复」快捷操作：跳转源内容页评论入口（S10）
 * - S11：距底 200px 预加载下一页（useNotifyPaging，对齐 _loadMoreThreshold = 200）
 *
 * 数据源：messageStore（登录态 syncServerNotifications 分页同步，未登录本地种子）
 * - 符合 L1-003（UI 仅渲染）、L1-007/008（样式取自 shared-ui tokens）
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { colors, spacing, typography, useToast, borderRadius } from '@loyshowdown/shared-ui';
import {
  useMessages,
  markNotificationsReadByType,
  markNotificationRead,
  loadMoreNotifications,
  syncServerNotifications,
  formatDateTime,
  type ReplyMentionItem,
} from '../data/messageStore';
import { sourceRouteOf, sourceReplyRouteOf } from '../components/message/sourceNavigation';
import { useNotifyPaging } from '../components/message/notificationPaging';
import { Avatar, SourceTypeChip, FilterChip, MessagePageHeader, HeaderIconButton, EmptyView, ListFooter, LoginPrompt } from '../components/message/messageShared';
import { useAuthStore } from '../stores/authStore';

type Filter = 'all' | 'mention';

/** 回复与@列表页 */
export default function ReplyMentionPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { replyMentions } = useMessages();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>('all');
  /** S11：距底预加载（游标/在途去重在 messageStore） */
  const { paging, containerRef, handleScroll } = useNotifyPaging('reply');
  const account = useAuthStore((s) => s.account);

  /** G3-2：首屏加载态（对齐 chat_page isLoading：登录态进入页面列表为空时先拉一次服务端，
   *  sync 返回前转圈，避免先闪空态；对齐 reply_mention_page.dart initState isLoading） */
  const [initialLoading, setInitialLoading] = useState(account != null && replyMentions.length === 0);
  useEffect(() => {
    if (!initialLoading) return;
    let cancelled = false;
    void syncServerNotifications().finally(() => {
      if (!cancelled) setInitialLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // 仅进入页面触发一次（对齐 initState）；列表有数据不重拉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 进入页面自动将回复与@通知标记为已读（对齐 Flutter initState）；未登录不触碰本地种子已读态
  useEffect(() => {
    if (!account) return;
    markNotificationsReadByType('reply');
    markNotificationsReadByType('mention');
  }, [account]);

  /** 手动刷新（停留期间重新拉服务端通知，桌面端无下拉手势；对齐参考端 RefreshIndicator 语义） */
  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void syncServerNotifications().finally(() => setRefreshing(false));
  };

  const items = useMemo(() => {
    if (filter === 'mention') return replyMentions.filter((i) => i.type === 'mention');
    return replyMentions;
  }, [replyMentions, filter]);

  /** 跳转源内容（comment 类型无法定位 → toast，对齐 Flutter NotificationNavigation 降级） */
  const jumpToSource = (item: ReplyMentionItem) => {
    const route = sourceRouteOf(item.sourceType, item.sourceId, item.commentId);
    if (route) navigate(route);
    else toast(t('notify_comment_jump_hint'), 'info');
  };

  /** 快捷「回复」：跳源内容页评论回复入口（commentId 透传 ?replyTo=，与卡片定位评论区分目标） */
  const jumpToReply = (item: ReplyMentionItem) => {
    const route = sourceReplyRouteOf(item.sourceType, item.sourceId, item.commentId);
    if (route) navigate(route);
    else toast(t('notify_comment_jump_hint'), 'info');
  };

  /** 点击卡片：标记已读（markNotificationRead + 角标失效）+ 跳源内容（即使已读也跳，对齐 Flutter） */
  const onTapItem = (item: ReplyMentionItem) => {
    if (!item.isRead) markNotificationRead(item.id);
    jumpToSource(item);
  };

  // 未登录引导（对齐 Flutter reply_mention_page 未登录 _LoginPrompt）
  if (!account) {
    return (
      <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
        <MessagePageHeader title={t('reply_mention_title')} />
        <LoginPrompt message={t('notify_login_required')} />
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 四.21：右上角设置入口（对齐 Flutter reply_mention_page AppBar actions → 消息设置页） */}
      <MessagePageHeader
        title={t('reply_mention_title')}
        actions={
          <>
            <HeaderIconButton label={t('refresh')} onClick={handleRefresh}>
              <RefreshCw size={18} style={{ opacity: refreshing ? 0.5 : 1 }} aria-hidden />
            </HeaderIconButton>
            <HeaderIconButton label={t('reply_mention_notification_settings')} onClick={() => navigate('/messages/settings')}>
              <span aria-hidden>⚙️</span>
            </HeaderIconButton>
          </>
        }
      />
      {/* 筛选切换条（对齐 _FilterBar：全 / 仅@我） */}
      <div style={{ display: 'flex', gap: spacing.sm, padding: `${spacing.sm}px 0 ${spacing.md}px` }}>
        <FilterChip label={t('reply_mention_filter_all')} selected={filter === 'all'} onTap={() => setFilter('all')} />
        <FilterChip label={t('reply_mention_filter_mention')} selected={filter === 'mention'} onTap={() => setFilter('mention')} />
      </div>
      {items.length === 0 ? (
        initialLoading ? (
          /* G3-2：首屏加载中转圈（避免 sync 返回前闪空态） */
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span aria-label={t('loading')} style={{ width: 28, height: 28, border: `3px solid ${colors.border}`, borderTopColor: colors.primary, borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
          </div>
        ) : (
          <EmptyView icon="💬" title={t('reply_mention_empty')} />
        )
      ) : (
        <div ref={containerRef} onScroll={handleScroll} style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, overflowY: 'auto', flex: 1 }}>
          {items.map((item) => (
            <ReplyMentionCard
              key={item.id}
              item={item}
              onTap={() => onTapItem(item)}
              onQuickReply={() => jumpToReply(item)}
              quickReplyLabel={t('notify_quick_reply')}
            />
          ))}
          <ListFooter
            isLoadingMore={paging.loading}
            error={paging.error ? t('notify_load_more_failed') : null}
            onRetry={() => void loadMoreNotifications('reply')}
            hasMore={paging.hasMore}
            countLabel={t('notify_count_format', { count: items.length })}
          />
        </div>
      )}
    </div>
  );
}

/** 单条回复与@卡片（左列发送者信息 + 右侧源内容面板，对齐 _ReplyMentionCard） */
function ReplyMentionCard({
  item,
  onTap,
  onQuickReply,
  quickReplyLabel,
}: {
  item: ReplyMentionItem;
  onTap: () => void;
  onQuickReply: () => void;
  quickReplyLabel: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onTap}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onTap();
        }
      }}
      style={{
        background: colors.surface,
        borderRadius: borderRadius.xl,
        padding: '12px 14px',
        boxShadow: '0 2px 6px rgba(0,0,0,0.06)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
        cursor: 'pointer',
        display: 'flex',
        gap: 12,
      }}
    >
      {/* 左侧：发送者信息 + 回复内容（Expanded flex 3） */}
      <div style={{ flex: 3, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Avatar name={item.senderName} url={item.senderAvatarUrl} radius={16} />
          <span style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {item.senderName || t('reply_mention_unknown_user')}
          </span>
          {!item.isRead && <span style={{ width: 8, height: 8, borderRadius: '50%', background: colors.primary, flexShrink: 0 }} />}
        </div>
        <span style={{ ...typography.bodySmall, color: colors.textSecondary, lineHeight: 1.5, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
          {item.contentPreview}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {item.createdAt && <span style={{ ...typography.caption, color: colors.textTertiary }}>{formatDateTime(item.createdAt)}</span>}
          {/* S10 快捷操作：跳源内容页回复（对齐 Flutter 卡片互动按钮「回复」语义） */}
          <button
            aria-label={quickReplyLabel}
            onClick={(e) => {
              e.stopPropagation();
              onQuickReply();
            }}
            style={{
              padding: '2px 10px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.borderStrong}`,
              background: 'transparent',
              color: colors.primary,
              fontSize: 12,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            {quickReplyLabel}
          </button>
        </div>
      </div>
      {/* 右侧：源内容面板（Expanded flex 2，对齐 _ReplyMentionCard 右侧容器） */}
      <div style={{ flex: 2, minWidth: 0, background: colors.surfaceSecondary, borderRadius: borderRadius.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <SourceTypeChip sourceType={item.sourceType} />
        <span style={{ ...typography.caption, fontWeight: 500, color: colors.text, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
          {item.sourceTitle}
        </span>
        {item.sourceContentPreview && (
          <span style={{ ...typography.caption, color: colors.textTertiary, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
            {item.sourceContentPreview}
          </span>
        )}
      </div>
    </div>
  );
}
