/**
 * 新增粉丝列表页（对齐 Flutter new_followers_page）
 * - 每条卡片：粉丝头像 + 昵称（加粗）+ 关注时间 + 右侧「回关」/「已互粉」
 * - 未读项在昵称右侧展示蓝色圆点；点击卡片标记已读并跳转用户主页
 * - 「回关」按钮调用 socialApi.followUser 真实关注 API，成功后本地更新互粉状态
 * - 进入页面自动将新增粉丝通知标记为已读，返回消息中心角标联动归零
 *
 * 数据源：登录态 = 服务端专用端点 GET /social/notifications/followers（items 含 `is_mutual`，
 * 互粉态为服务端真值，见 ADR-216 / CORR-SOCIAL-002）；未登录回落 messageStore 本地种子。
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens/规范色）
 * ✅ 符合 L1-005（UI 经状态容器交互）、L2-017（API 层收口） */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Settings } from 'lucide-react';
import { colors, spacing, typography, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { socialApi } from '../api/social';
import {
  useMessages,
  markNotificationsReadByType,
  markNotificationRead,
  loadMoreNotifications,
  syncServerNotifications,
  setFollowerMutual,
  formatDateTime,
  type FollowerItem,
} from '../data/messageStore';
import { Avatar, MessagePageHeader, HeaderIconButton, EmptyView, ListFooter, LoginPrompt } from '../components/message/messageShared';
import { useAuthStore } from '../stores/authStore';
import { useNotifyPaging } from '../components/message/notificationPaging';

/** 新增粉丝列表页 */
export default function NewFollowersPage() {
  const { followers } = useMessages();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  /** S11：距底 200px 预加载（游标/在途去重在 messageStore） */
  const { paging, containerRef, handleScroll } = useNotifyPaging('follow');
  const account = useAuthStore((s) => s.account);

  /** G3-2：首屏加载态（对齐 chat_page isLoading：登录态进入页面列表为空时先拉一次服务端，
   *  sync 返回前转圈，避免先闪「暂无粉丝」空态；对齐 new_followers_page.dart initState isLoading） */
  const [initialLoading, setInitialLoading] = useState(account != null && followers.length === 0);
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

  // 进入页面自动将新增粉丝通知标记为已读（对齐 Flutter initState 调用 markNotificationsReadByType('follow')）；
  // 未登录不触碰本地种子已读态
  useEffect(() => {
    if (!account) return;
    markNotificationsReadByType('follow');
  }, [account]);

  /** 点击卡片：标记已读并跳转粉丝用户主页 */
  const onTapItem = (item: FollowerItem) => {
    if (!item.isRead) markNotificationRead(item.notificationId);
    navigate(`/u/${item.followerId}`);
  };

  /** 点击「回关」：调用真实关注 API，成功后本地切换互粉状态 */
  const onFollowBack = async (item: FollowerItem) => {
    try {
      await socialApi.followUser(item.followerId);
      setFollowerMutual(item.notificationId, true);
      toast(t('new_followers_followed'), 'success');
    } catch {
      toast(t('new_followers_follow_failed'), 'error');
    }
  };

  // 未登录引导（对齐 Flutter new_followers_page 未登录 _LoginPrompt）
  if (!account) {
    return (
      <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
        <MessagePageHeader title={t('new_followers_title')} />
        <LoginPrompt message={t('notify_login_required')} />
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
      <MessagePageHeader
        title={t('new_followers_title')}
        actions={
          // 右上角消息提醒设置入口（对齐 new_followers_page.dart AppBar actions）
          <HeaderIconButton label={t('msg_settings_title')} onClick={() => navigate('/messages/settings')}>
            <Settings size={18} aria-hidden />
          </HeaderIconButton>
        }
      />
      {followers.length === 0 ? (
        initialLoading ? (
          /* G3-2：首屏加载中转圈（避免 sync 返回前闪空态） */
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span aria-label={t('loading')} style={{ width: 28, height: 28, border: `3px solid ${colors.border}`, borderTopColor: colors.primary, borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
          </div>
        ) : (
          <EmptyView icon="👥" title={t('new_followers_empty')} />
        )
      ) : (
        <div ref={containerRef} onScroll={handleScroll} style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, overflowY: 'auto', flex: 1 }}>
          {followers.map((item) => (
            <FollowerCard key={item.notificationId} item={item} onTap={() => onTapItem(item)} onFollowBack={() => onFollowBack(item)} />
          ))}
          <ListFooter
            isLoadingMore={paging.loading}
            error={paging.error ? t('notify_load_more_failed') : null}
            onRetry={() => void loadMoreNotifications('follow')}
            hasMore={paging.hasMore}
            countLabel={t('notify_count_format', { count: followers.length })}
          />
        </div>
      )}
    </div>
  );
}

/** 单条新增粉丝卡片（对齐 _FollowerCard：头像 + 昵称/时间 + 回关按钮） */
function FollowerCard({ item, onTap, onFollowBack }: { item: FollowerItem; onTap: () => void; onFollowBack: () => void }) {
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
        alignItems: 'center',
        gap: 12,
      }}
    >
      <Avatar name={item.followerName} url={item.followerAvatarUrl} radius={32} fontSize={20} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ ...typography.bodySmall, fontWeight: 700, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {item.followerName || t('new_followers_unknown_user')}
          </span>
          {!item.isRead && <span style={{ width: 8, height: 8, borderRadius: '50%', background: colors.primary, flexShrink: 0 }} />}
        </div>
        {item.createdAt && <span style={{ ...typography.caption, color: colors.textTertiary }}>{formatDateTime(item.createdAt)}</span>}
      </div>
      {/* 右侧：回关 / 已互粉（对齐 _FollowAction：互粉禁用灰字，未互关品牌色填充） */}
      {item.isMutual ? (
        <span
          style={{
            padding: '6px 12px',
            borderRadius: borderRadius.round,
            color: colors.textTertiary,
            fontSize: 13,
            background: 'transparent',
            border: 'none',
            minHeight: 36,
            display: 'inline-flex',
            alignItems: 'center',
          }}
        >
          {t('new_followers_mutual')}        </span>
      ) : (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onFollowBack();
          }}
          style={{
            padding: '6px 16px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primary,
            color: '#FFFFFF',
            fontSize: 13,
            fontWeight: 600,
            minHeight: 36,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          {t('new_followers_follow_back')}
        </button>
      )}
    </div>
  );
}
