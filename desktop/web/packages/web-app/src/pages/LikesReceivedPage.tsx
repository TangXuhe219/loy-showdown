/**
 * 收到喜欢列表页（对齐 Flutter likes_received_page）
 * - 按源内容聚合分组展示（源类型标签 + 「X人喜欢」+ 代表性头像簇 + 最新时间）
 * - 进入页面自动将点赞通知标记为已读，返回消息中心角标联动归零
 * - 点击卡片：按 sourceType 跳源内容页（S10，对齐 _onTapItem + NotificationNavigation.push；
 *   comment 类型 → toast 提示）
 * - 点击头像：跳转用户主页（/u/:id 路由）
 * - S11：距底 200px 预加载下一页（useNotifyPaging，对齐 _loadMoreThreshold = 200）
 * 数据源：messageStore（登录态 syncServerNotifications 分页同步；未登录展示登录引导，不落本地种子）
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens/规范色）
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { RefreshCw, Settings } from 'lucide-react';
import { colors, spacing, typography, useToast, borderRadius } from '@loyshowdown/shared-ui';
import {
  useMessages,
  markNotificationsReadByType,
  loadMoreNotifications,
  syncServerNotifications,
  formatDateTime,
  type LikeGroupItem,
} from '../data/messageStore';
import { sourceRouteOf } from '../components/message/sourceNavigation';
import { useNotifyPaging } from '../components/message/notificationPaging';
import { AvatarCluster, SourceTypeChip, MessagePageHeader, HeaderIconButton, EmptyView, ListFooter, LoginPrompt } from '../components/message/messageShared';
import { useAuthStore } from '../stores/authStore';

/** 收到喜欢列表页 */
export default function LikesReceivedPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { likeGroups } = useMessages();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  /** S11：距底预加载（游标/在途去重在 messageStore） */
  const { paging, containerRef, handleScroll } = useNotifyPaging('like');

  /** G3-2：首屏加载态（对齐 chat_page isLoading：登录态进入页面列表为空时先拉一次服务端，
   *  sync 返回前转圈，避免先闪「暂无喜欢」空态；对齐 likes_received_page.dart initState isLoading） */
  const [initialLoading, setInitialLoading] = useState(account != null && likeGroups.length === 0);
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

  // 进入页面自动将点赞通知标记为已读（对齐 Flutter initState）；未登录不触碰本地种子已读态
  useEffect(() => {
    if (!account) return;
    markNotificationsReadByType('like');
  }, [account]);

  /** 手动刷新（停留期间重新拉服务端通知，桌面端无下拉手势；对齐参考端 RefreshIndicator 语义） */
  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void syncServerNotifications().finally(() => setRefreshing(false));
  };

  /** 点击卡片：跳转源内容详情（S10 对齐 _onTapItem；comment 类型 toast 降级） */
  const onTapItem = (item: LikeGroupItem) => {
    const route = sourceRouteOf(item.sourceType, item.sourceId);
    if (route) navigate(route);
    else toast(t('notify_comment_jump_hint'), 'info');
  };

  /** 点击用户头像：跳转用户主页 */
  const onTapUser = (accountId: string) => {
    navigate(`/u/${accountId}`);
  };

  // 未登录引导（对齐 Flutter likes_received_page._LoginPrompt：通知为个人数据需登录）
  if (!account) {
    return (
      <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
        <MessagePageHeader title={t('likes_received_title')} />
        <LoginPrompt message={t('notify_login_required')} />
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
      <MessagePageHeader
        title={t('likes_received_title')}
        actions={
          <>
            <HeaderIconButton label={t('refresh')} onClick={handleRefresh}>
              <RefreshCw size={18} style={{ opacity: refreshing ? 0.5 : 1 }} aria-hidden />
            </HeaderIconButton>
            {/* 右上角消息提醒设置入口（对齐 likes_received_page.dart AppBar actions） */}
            <HeaderIconButton label={t('msg_settings_title')} onClick={() => navigate('/messages/settings')}>
              <Settings size={18} aria-hidden />
            </HeaderIconButton>
          </>
        }
      />
      {likeGroups.length === 0 ? (
        initialLoading ? (
          /* G3-2：首屏加载中转圈（避免 sync 返回前闪空态） */
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span aria-label={t('loading')} style={{ width: 28, height: 28, border: `3px solid ${colors.border}`, borderTopColor: colors.primary, borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
          </div>
        ) : (
          <EmptyView icon="❤️" title={t('likes_received_empty')} />
        )
      ) : (
        <div ref={containerRef} onScroll={handleScroll} style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, overflowY: 'auto', flex: 1 }}>
          {likeGroups.map((item) => (
            <LikeGroupCard key={`${item.sourceType}-${item.sourceId}`} item={item} onTap={() => onTapItem(item)} onTapUser={onTapUser} />
          ))}
          <ListFooter
            isLoadingMore={paging.loading}
            error={paging.error ? t('notify_load_more_failed') : null}
            onRetry={() => void loadMoreNotifications('like')}
            hasMore={paging.hasMore}
            countLabel={t('notify_count_format', { count: likeGroups.length })}
          />
        </div>
      )}
    </div>
  );
}

/** 单条「收到喜欢」聚合卡片（对齐 _LikeGroupCard*/
function LikeGroupCard({
  item,
  onTap,
  onTapUser,
}: {
  item: LikeGroupItem;
  onTap: () => void;
  onTapUser: (accountId: string) => void;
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
        flexDirection: 'column',
        gap: 8,
      }}
    >
      {/* 顶部行：源类型标签+ 「X人喜欢*/}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <SourceTypeChip sourceType={item.sourceType} />
        <span style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text }}>{t('likes_received_count_format', { count: item.likeCount })}</span>
      </div>
      {/* 中部：源标题 */}
      <span style={{ ...typography.bodySmall, fontWeight: 500, color: colors.text, lineHeight: 1.4, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
        {item.sourceTitle || t('likes_received_unknown_content')}
      </span>
      {/* 底部行：代表性头像簇 + 最新时间线*/}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        {item.representativeUsers.length > 0 ? (
          <AvatarCluster users={item.representativeUsers} onTapUser={onTapUser} />
        ) : (
          <span style={{ fontSize: 18, color: colors.error, opacity: 0.7 }} aria-hidden></span>
        )}
        {item.latestCreatedAt && <span style={{ ...typography.caption, color: colors.textTertiary }}>{formatDateTime(item.latestCreatedAt)}</span>}
      </div>
    </div>
  );
}
