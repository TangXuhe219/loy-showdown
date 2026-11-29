/**
 * 通讯录页（对齐 Flutter contacts_page.dart · S8 服务端关注列表）
 *
 * - 数据源：登录态 GET /social/profiles/{id}/following（socialApi.listFollowing）分页加载，
 *   距底 200px 预加载下一页（对齐 _loadMoreThreshold = 200）；未登录展示登录引导（LoginPrompt）
 * - 关注列表：头像 + 用户名 + 关注时间 + 私信图标
 * - 可折叠搜索栏（AppBar 搜索按钮展开/收起），按用户名本地过滤已加载列表（对齐 _filteredItems）
 * - 加载失败提示重试（对齐 _ErrorState）
 * - 点击联系人（或右上角按钮）发起私信会话 → 跳转聊天页（首次发送即建会话）
 * - 空状态：「暂无关注的用户」；搜索无结果「未找到匹配的联系人」
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-005（UI 经状态容器交互）、L1-007/008（样式取自令牌）
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, useToast, borderRadius } from '@loyshowdown/shared-ui';
import { socialApi, type FollowItem } from '../api/social';
import { useAuthStore } from '../stores/authStore';
import { isBlacklisted, startServerConversation, formatDateTime, type ContactItem } from '../data/messageStore';
import { filterItems } from '../core/search/searchCore';
import { Avatar, MessagePageHeader, HeaderIconButton, EmptyView, LoginPrompt } from '../components/message/messageShared';

/** 距底预加载阈值（px），对齐 Flutter contacts_page._loadMoreThreshold = 200 */
const NEAR_BOTTOM_THRESHOLD_PX = 200;
/** 分页大小（对齐 Flutter contact_provider 默认） */
const PAGE_SIZE = 20;

/** 通讯录页 */
export default function ContactsPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const account = useAuthStore((s) => s.account);
  const navigate = useNavigate();
  /** 服务端关注列表（S8：socialApi.listFollowing 分页；未登录为空 → LoginPrompt） */
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const pageRef = useRef(1);
  const loadingRef = useRef(false);
  /** 搜索栏是否展开（对齐 _isSearching） */
  const [isSearching, setIsSearching] = useState(false);
  const [query, setQuery] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  /** 拉取一页关注列表（登录态；page=1 重置列表） */
  const loadPage = useCallback(
    async (page: number) => {
      if (!account || loadingRef.current) return;
      loadingRef.current = true;
      setLoading(true);
      setLoadError(false);
      try {
        const list: FollowItem[] = await socialApi.listFollowing(account.id, { page, pageSize: PAGE_SIZE });
        const mapped: ContactItem[] = list.map((f) => ({
          accountId: f.user_id,
          username: f.username,
          // ADR-049 AD-4：关注列表已回传 avatar_url，通讯录头像由恒占位升级为真实图（空值仍占位）
          avatarUrl: f.avatar_url ?? null,
          followedAt: f.followed_at,
        }));
        pageRef.current = page;
        setHasMore(list.length >= PAGE_SIZE);
        setContacts((prev) => {
          if (page === 1) return mapped;
          const known = new Set(prev.map((c) => c.accountId));
          return [...prev, ...mapped.filter((c) => !known.has(c.accountId))];
        });
      } catch {
        setLoadError(true);
      } finally {
        loadingRef.current = false;
        setLoading(false);
      }
    },
    [account],
  );

  // 登录态首屏加载；账号切换/登出重置
  useEffect(() => {
    setContacts([]);
    pageRef.current = 1;
    setHasMore(false);
    if (account) void loadPage(1);
  }, [account, loadPage]);

  /** 滚动距底 200px 预加载（对齐 _onScroll） */
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el || !hasMore || loadingRef.current) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - NEAR_BOTTOM_THRESHOLD_PX) {
      void loadPage(pageRef.current + 1);
    }
  };

  /** 过滤后的联系人（统一搜索核心 ADR-121：字段=用户名，口径与全应用一致；空查询返回原列表） */
  const filtered = filterItems(contacts, query, (c) => [c.username]);

  /** 下拉刷新（四.15 桌面态）：重拉关注列表第 1 页（对齐 Flutter contacts_page._onRefresh） */
  const onRefresh = () => {
    void loadPage(1);
  };

  /** 点击联系人（四.14，对齐 contacts_page._onTapContact）：本地黑名单拦截 + 服务端创建/获取会话；
   * 成功跳转真实会话聊天页；'blocked'（服务端 403 双向拉黑）提示；其他失败提示「发起会话失败」。
   * 注：服务端无「对方仅接收关注对象的私信」语义（who_can_message 未在私信路由执行），403 仅为拉黑。 */
  const onTapContact = async (contact: ContactItem) => {
    if (isBlacklisted(contact.accountId)) {
      toast(t('chat_send_blocked'), 'warning');
      return;
    }
    if (!account) {
      navigate(`/messages/chat?peer=${encodeURIComponent(contact.accountId)}&name=${encodeURIComponent(contact.username)}`);
      return;
    }
    const r = await startServerConversation(contact.accountId);
    if (r === 'blocked') {
      toast(t('chat_send_blocked'), 'warning');
      return;
    }
    if (!r) {
      toast(t('conversation_start_failed'), 'error');
      return;
    }
    navigate(`/messages/chat/${r.conversation.id}`);
  };

  // 未登录引导（对齐 Flutter _LoginPrompt）
  if (!account) {
    return (
      <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
        <MessagePageHeader
          title={t('contacts_title')}
          actions={
            <HeaderIconButton label={t('contacts_search')} onClick={() => setIsSearching((v) => !v)}>
              <span aria-hidden>🔍</span>
            </HeaderIconButton>
          }
        />
        <LoginPrompt message={t('contacts_login_required')} />
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.lg, display: 'flex', flexDirection: 'column', height: '100%' }}>
      <MessagePageHeader
        title={t('contacts_title')}
        actions={
          <>
            {/* 四.15：刷新（桌面态等价 Flutter RefreshIndicator 下拉；重拉第 1 页） */}
            <HeaderIconButton label={t('chat_cd_refresh')} onClick={onRefresh}>
              <span aria-hidden>🔄</span>
            </HeaderIconButton>
            <HeaderIconButton label={isSearching ? t('contacts_search_cancel') : t('contacts_search')} onClick={() => setIsSearching((v) => !v)}>
              {isSearching ? <span aria-hidden>✕</span> : <span aria-hidden>🔍</span>}
            </HeaderIconButton>
          </>
        }
      />
      {/* 可折叠搜索栏（对齐 Flutter SearchBar；四.15 补清除按钮） */}
      {isSearching && (
        <div style={{ padding: `${spacing.sm}px 0`, position: 'relative' }}>
          <span aria-hidden style={{ position: 'absolute', left: 12, top: `calc(${spacing.sm}px + 8px)`, fontSize: 14, color: colors.textTertiary }}>🔍</span>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('contacts_search_placeholder')}
            style={{
              width: '100%',
              padding: '8px 40px 8px 40px',
              borderRadius: borderRadius.lg,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 14,
              outline: 'none',
            }}
          />
          {query && (
            <button
              aria-label={t('contacts_clear')}
              onClick={() => setQuery('')}
              style={{
                position: 'absolute',
                right: 8,
                top: `calc(${spacing.sm}px + 6px)`,
                width: 24,
                height: 24,
                borderRadius: '50%',
                border: 'none',
                background: colors.surfaceSecondaryStrong,
                color: colors.textTertiary,
                fontSize: 12,
                lineHeight: 1,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ✕
            </button>
          )}
        </div>
      )}

      {loadError && contacts.length === 0 ? (
        <>
          <EmptyView icon="☁️" title={t('contacts_load_failed')} subtitle={t('contacts_load_failed_hint')} />
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <button onClick={() => void loadPage(1)} style={{ padding: '8px 20px', borderRadius: borderRadius.lg, border: `1px solid ${colors.borderStrong}`, background: 'transparent', color: colors.text, fontSize: 14, cursor: 'pointer' }}>
              🔄 {t('retry')}
            </button>
          </div>
        </>
      ) : contacts.length === 0 && !loading ? (
        <EmptyView icon="📇" title={t('contacts_empty')} />
      ) : filtered.length === 0 && query.trim() ? (
        <EmptyView icon="🔍" title={t('contacts_search_empty')} />
      ) : (
        <div ref={scrollRef} onScroll={onScroll} style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: spacing.sm, paddingTop: spacing.xs }}>
          {filtered.map((contact) => (
            <ContactCard key={contact.accountId} contact={contact} onTap={() => onTapContact(contact)} />
          ))}
          {loading && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0' }}>
              <span style={{ width: 22, height: 22, border: `2.5px solid ${colors.border}`, borderTopColor: colors.primary, borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
            </div>
          )}
          {!loading && !hasMore && contacts.length > 0 && !query.trim() && (
            <div style={{ padding: '16px 0', textAlign: 'center' }}>
              <span style={{ ...typography.bodySmall, color: colors.textTertiary }}>{t('contacts_count', { count: contacts.length })}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 单条联系人卡片（对齐 _ContactCard：头像 + 用户名 + 关注时间 + 私信图标） */
function ContactCard({ contact, onTap }: { contact: ContactItem; onTap: () => void }) {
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
      <Avatar name={contact.username} url={contact.avatarUrl} radius={20} fontSize={14} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...typography.bodySmall, fontWeight: 600, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {contact.username}
        </div>
        {contact.followedAt && <div style={{ ...typography.caption, color: colors.textTertiary, marginTop: 4 }}>{t('contacts_followed_at', { date: formatDateTime(contact.followedAt) })}</div>}
      </div>
      <span style={{ color: colors.textTertiary, fontSize: 18 }} aria-hidden>💬</span>
    </div>
  );
}
