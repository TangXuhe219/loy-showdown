/**
 * 官方消息页（对齐 Flutter official_messages_page）
 * - 每条消息卡片：未读蓝点 + 类型标签（system）+ 时间 + 标题（未读加粗）+ 正文
 * - 点击卡片展开/收起正文；首次点击未读消息自动标记已读（用户已看到内容）
 * - 正文长度 > 80 或含换行时显示「展开/收起」按钮（对齐 _shouldShowToggleButton 启发式）
 * - ADR-523：带 link_type/link_id 的消息显示「查看对话」直达关联会话（如反馈进展 → 我的提交对应反馈）
 * - 进入页面自动标记所有官方消息为已读，返回消息中心角标联动归零
 *
 * 数据源：messageStore 本地种子（服务端 API 未接收，P1，与既有页面同策略）
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（样式取 shared-ui tokens/规范色） */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { RefreshCw } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { officialMessageLinkRoute } from '../components/message/sourceNavigation';
import {
  useMessages,
  markAllOfficialMessagesRead,
  markOfficialMessageRead,
  formatDateTime,
  syncServerOfficialMessages,
  loadMoreOfficialMessages,
  subscribeOfficialPaging,
  getOfficialPagingSnapshot,
} from '../data/messageStore';
import { claimOfficialMessageCoin } from '../api/messages';
import { MessagePageHeader, HeaderIconButton, EmptyView, ListFooter, LoginPrompt } from '../components/message/messageShared';
import { useAuthStore } from '../stores/authStore';
import { NEAR_BOTTOM_THRESHOLD_PX } from '../components/message/notificationPaging';

/** 官方消息设置*/
export default function OfficialMessagesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { officialMessages } = useMessages();
  /** 展开状态（对齐 Flutter _expanded map） */
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  /** 手动刷新（停留期间重新拉服务端官方消息，桌面端无下拉手势） */
  const [refreshing, setRefreshing] = useState(false);
  /** 会话AR：分页游标（同通知/会话列表分页先例） */
  const paging = useSyncExternalStore(subscribeOfficialPaging, getOfficialPagingSnapshot, getOfficialPagingSnapshot);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const account = useAuthStore((s) => s.account);
  const { toast } = useToast();
  /** 领取态本地覆盖（messageId → 领取时间）：领取成功即转已领取，刷新列表后由服务端真值接管 */
  const [claimed, setClaimed] = useState<Record<string, string>>({});
  /** 领取中防抖（messageId 集合） */
  const [claiming, setClaiming] = useState<Record<string, boolean>>({});

  /** 领取币附件（2026-10-13 补偿发放）：409=已领取按幂等成功处理，其余错误提示。 */
  const onClaim = async (id: string) => {
    if (claiming[id]) return;
    setClaiming((prev) => ({ ...prev, [id]: true }));
    try {
      const result = await claimOfficialMessageCoin(id);
      setClaimed((prev) => ({ ...prev, [id]: new Date().toISOString() }));
      toast(t('official_msg_claim_success', { amount: result.amount }), 'success');
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 409) {
        // 已领取（重复点击/多端）：幂等转已领取态，不报错
        setClaimed((prev) => ({ ...prev, [id]: new Date().toISOString() }));
        toast(t('official_msg_claim_already'), 'info');
      } else {
        toast(t('official_msg_claim_failed'), 'error');
      }
    } finally {
      setClaiming((prev) => ({ ...prev, [id]: false }));
    }
  };

  // C6：进入页面同步服务端官方消息（管理端数据源），随后标记所有已读；未登录不触碰本地种子已读态
  // G3-2：sync 返回前展示首屏加载转圈（对齐 chat_page isLoading / official_messages_page initState），避免先闪空态
  const [initialLoading, setInitialLoading] = useState(false);
  useEffect(() => {
    if (!account) return;
    setInitialLoading(true);
    let cancelled = false;
    void syncServerOfficialMessages()
      .then(() => markAllOfficialMessagesRead())
      .finally(() => {
        if (!cancelled) setInitialLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [account]);

  /** 会话AR：滚动距底预加载下一页（对齐 official_messages_page.dart _onScroll/_loadMoreThreshold） */
  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - NEAR_BOTTOM_THRESHOLD_PX) {
      void loadMoreOfficialMessages();
    }
  }, []);

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void syncServerOfficialMessages()
      .then(() => markAllOfficialMessagesRead())
      .finally(() => setRefreshing(false));
  };

  /** 切换展开；展开未读消息时自动标记已读（对齐 _toggleExpanded） */
  const onToggleExpand = (id: string, isRead: boolean) => {
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? false) }));
    if (!isRead) markOfficialMessageRead(id);
  };

  // 未登录引导（对齐 Flutter official_messages_page 未登录 _LoginPrompt）
  if (!account) {
    return (
      <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
        <MessagePageHeader title={t('official_msg_title')} />
        <LoginPrompt message={t('notify_login_required')} />
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
      <MessagePageHeader
        title={t('official_msg_title')}
        actions={
          <HeaderIconButton label={t('refresh')} onClick={handleRefresh}>
            <RefreshCw size={18} style={{ opacity: refreshing ? 0.5 : 1 }} aria-hidden />
          </HeaderIconButton>
        }
      />
      {officialMessages.length === 0 ? (
        initialLoading ? (
          /* G3-2：首屏加载中转圈（避免 sync 返回前闪空态） */
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span aria-label={t('loading')} style={{ width: 28, height: 28, border: `3px solid ${colors.border}`, borderTopColor: colors.primary, borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
          </div>
        ) : (
          <EmptyView icon="📢" title={t('official_msg_empty')} subtitle={t('official_msg_empty_subtitle')} />
        )
      ) : (
        <div ref={containerRef} onScroll={handleScroll} style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, overflowY: 'auto', flex: 1 }}>
          {officialMessages.map((m) => (
            <MessageCard
              key={m.id}
              title={m.title}
              content={m.content}
              isRead={m.isRead}
              createdAt={m.createdAt}
              isExpanded={expanded[m.id] ?? false}
              onToggleExpand={() => onToggleExpand(m.id, m.isRead)}
              coinGrantAmount={m.coinGrantAmount}
              coinClaimedAt={claimed[m.id] ?? m.coinClaimedAt}
              claiming={!!claiming[m.id]}
              onClaim={() => m.coinGrantAmount != null && void onClaim(m.id)}
              linkRoute={officialMessageLinkRoute(m.linkType, m.linkId)}
              onOpenLink={(route) => navigate(route)}
            />
          ))}
          <ListFooter
            isLoadingMore={paging.loading}
            error={paging.error ? t('notify_load_more_failed') : null}
            onRetry={() => void loadMoreOfficialMessages()}
            hasMore={paging.hasMore}
            countLabel={`${officialMessages.length} ${t('official_msg_count_suffix')}`}
          />
        </div>
      )}
    </div>
  );
}

/** 单条消息卡片（未读蓝点 + 类型标签 + 标题 + 可展开正文 + 币附件领取，对齐 _MessageCard） */
function MessageCard({
  title,
  content,
  isRead,
  createdAt,
  isExpanded,
  onToggleExpand,
  coinGrantAmount,
  coinClaimedAt,
  claiming,
  onClaim,
  linkRoute,
  onOpenLink,
}: {
  title: string;
  content: string;
  isRead: boolean;
  createdAt: string;
  isExpanded: boolean;
  onToggleExpand: () => void;
  coinGrantAmount: number | null;
  coinClaimedAt: string | null;
  claiming: boolean;
  onClaim: () => void;
  /** ADR-523：结构化关联跳转路由（null=不显示跳转按钮）。 */
  linkRoute: string | null;
  onOpenLink: (route: string) => void;
}) {
  const { t } = useTranslation();
  /** 是否需要「展开/收起」按钮（含换行或长度 > 80） */
  const needToggle = content.includes('\n') || content.length > 80;
  const hasGrant = coinGrantAmount != null;
  const isClaimed = coinClaimedAt != null;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onToggleExpand}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onToggleExpand();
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
        gap: 6,
      }}
    >
      {/* 顶部行：未读蓝点 + 类型标签 + 时间 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {!isRead && <span style={{ width: 8, height: 8, borderRadius: '50%', background: colors.primary, flexShrink: 0 }} />}
        <span style={{ padding: '3px 8px', borderRadius: borderRadius.sm, background: colors.primarySoft, color: colors.primary, fontSize: 11, fontWeight: 600, flexShrink: 0 }}>
          {t('announcement_category_system')}
        </span>
        <div style={{ flex: 1 }} />
        {createdAt && <span style={{ ...typography.caption, color: colors.textTertiary }}>{formatDateTime(createdAt)}</span>}
      </div>
      {/* 标题（未读加粗，对齐 Flutter fontWeight 700/500） */}
      <span style={{ ...typography.bodySmall, fontWeight: isRead ? 500 : 700, letterSpacing: -0.15, color: colors.text }}>
        {title}
      </span>
      {/* 正文（内容，超长时截断并可展开） */}
      <span
        style={{
          ...typography.bodySmall,
          color: colors.textSecondary,
          lineHeight: 1.5,
          display: '-webkit-box',
          WebkitLineClamp: isExpanded ? undefined : 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
          whiteSpace: 'pre-line',
        }}
      >
        {content}
      </span>
      {/* 币附件行（2026-10-13 补偿发放）：未领取=「领取」按钮；已领取=灰字。点击不透传卡片展开 */}
      {hasGrant ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }} onClick={(e) => e.stopPropagation()}>
          {isClaimed ? (
            <span data-testid={`official_claimed_${coinGrantAmount}`} style={{ fontSize: 12, color: colors.textTertiary }}>
              🎁 {t('official_msg_claimed', { amount: coinGrantAmount })}
            </span>
          ) : (
            <>
              <span style={{ fontSize: 12, color: colors.primary, fontWeight: 600 }}>
                🎁 {t('official_msg_claimable', { amount: coinGrantAmount })}
              </span>
              <button
                data-testid="official_claim_button"
                disabled={claiming}
                onClick={onClaim}
                style={{
                  padding: '6px 18px',
                  borderRadius: borderRadius.round,
                  border: 'none',
                  background: claiming ? 'rgba(0,0,0,0.10)' : colors.primary, /* @theme-fixed: 遮罩/压暗底（固定不透明度） */
                  color: claiming ? colors.textSecondary : '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: claiming ? 'default' : 'pointer',
                }}
              >
                {t('official_msg_claim_button')}
              </button>
            </>
          )}
        </div>
      ) : null}
      {/* ADR-523：关联会话直达入口（服务端 link_type/link_id 结构化字段；缺失不渲染） */}
      {linkRoute && (
        <button
          type="button"
          data-testid="official_message_link_button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenLink(linkRoute);
          }}
          onKeyDown={(e) => e.stopPropagation()}
          style={{
            alignSelf: 'flex-start',
            padding: '6px 14px',
            borderRadius: borderRadius.round,
            border: 'none',
            background: colors.primarySoft,
            color: colors.primary,
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {t('official_msg_view_conversation')}
        </button>
      )}
      {/* 展开/收起 按钮（会话AR：修复原文案后紧跟 aria-hidden 同文本重复渲染） */}
      {needToggle && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, color: colors.primary, fontSize: 12, fontWeight: 500, alignSelf: 'flex-start' }}>
          {isExpanded ? t('collapse') : t('expand')}
        </span>
      )}
    </div>
  );
}
