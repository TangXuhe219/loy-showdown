/**
 * 粉丝/关注列表页（对齐 Flutter FollowListPage，服务端数据源）
 *
 * - Tab 切换：粉丝 / 关注（支持 ?tab= 参数指定 initialTab）
 * - 每个 Tab：用户列表（头像 + 用户名 + 关注按钮，分页加载）
 * - 数据源：GET /social/profiles/{user_id}/followers|following（服务端分页）
 *   关注/取消关注调用 followUser/unfollowUser（乐观更新 + 失败回滚）
 * - 空 / 加载 / 错误 / 隐私隐藏（403 → 「已隐藏」空态，对齐 Flutter FollowListLoadHidden）
 * 说明：关注态以服务端 `is_following`（查看者视角）为准（2026-09-20 遗留收尾）。
 * 历史：该字段缺失时曾「按 Tab 猜」，导致粉丝 Tab 上已回关者误显示为未关注：
 * 关注 Tab = 我已关注（点击取消）；粉丝 Tab = 初始未关注（点击关注）
 * 服务端契约缺口（2026-09-08 核对 core/battle-server social.rs）：Rust list_following/
 * list_followers 无隐私分支恒 200，永不回 403 →「已隐藏」态暂不可达，UI 先落、
 * 待服务端补隐私开关后再生效（勿造协议）。
 * ✅ 符合 L1-003（UI 仅渲染，数据存储 socialApi 收口） */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { colors, spacing, typography, HarmonyCard, borderRadius } from '@loyshowdown/shared-ui';
import { socialApi, type FollowItem } from '../api/social';
import { useAuthStore } from '../stores/authStore';
import { UserAvatar } from '../components/UserAvatar';

/** 每页条数（对齐服务端默认 page_size） */
const PAGE_SIZE = 20;

/** 关注列表加载失败时的错误提示 */
export default function FollowListPage() {
  const { userId } = useParams<{ userId: string }>();
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const initialTab = params.get('tab') === '1' ? 1 : 0;
  const [tab, setTab] = useState<0 | 1>(initialTab);
  const [followers, setFollowers] = useState<FollowItem[]>([]);
  const [following, setFollowing] = useState<FollowItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 隐私隐藏（服务端 403 语义，对齐 Flutter FollowListLoadHidden；与失败态区分展示） */
  const [hidden, setHidden] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const pageRef = useRef(0);
  /** 本地关注态（粉丝 Tab 关注/取消；关注 Tab 初始含全部） */
  const [followedSet, setFollowedSet] = useState<Set<string>>(() => new Set());
  const [followBusyId, setFollowBusyId] = useState<string | null>(null);

  const targetUserId = userId ?? 'me';
  /** 当前登录账号 id（自己的行不显示关注按钮，对齐 Flutter follow_list_page isSelf） */
  const meId = useAuthStore((s) => s.account?.id);

  /** 加载 Tab 第一页 */
  const loadFirst = useCallback(
    async (tabIdx: 0 | 1) => {
      if (!targetUserId) return;
      setLoading(true);
      setError(null);
      setHidden(false);
      pageRef.current = 0;
      try {
        const list =
          tabIdx === 0 ? await socialApi.listFollowers(targetUserId, { page: 1, pageSize: PAGE_SIZE }) : await socialApi.listFollowing(targetUserId, { page: 1, pageSize: PAGE_SIZE });
        if (tabIdx === 0) setFollowers(list);
        else setFollowing(list);
        // 关注态取服务端真值（2026-09-20 遗留收尾）：此前按 Tab 猜——关注 Tab 全置为已关注、
        // 粉丝 Tab 全置为未关注 ⇒ **已回关的人在粉丝 Tab 上显示成「未关注」**。
        // 现在两种 Tab 统一用 `is_following`（查看者视角），不再有猜测分支。
        setFollowedSet(new Set(list.filter((u) => u.is_following).map((u) => u.user_id)));
        setHasMore(list.length >= PAGE_SIZE);
        pageRef.current = 1;
      } catch (err) {
        // 隐私隐藏（403 语义）与加载失败区分展示，不误导用户以为列表为空/网络故障（对齐 Flutter 2026-08-06 修复）
        const status = (err as { response?: { status?: number } } | null)?.response?.status;
        if (status === 403) setHidden(true);
        else setError(t('follow_list_load_failed'));
      } finally {
        setLoading(false);
      }
    },
    [targetUserId, t],
  );

  useEffect(() => {
    loadFirst(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, targetUserId]);

  /** 加载更多（对齐 Flutter 滚动预加载语义，Web 用按钮） */
  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const list =
        tab === 0 ? await socialApi.listFollowers(targetUserId, { page: pageRef.current + 1, pageSize: PAGE_SIZE }) : await socialApi.listFollowing(targetUserId, { page: pageRef.current + 1, pageSize: PAGE_SIZE });
      if (tab === 0) {
        setFollowers((prev) => [...prev, ...list]);
      } else {
        setFollowing((prev) => {
          const seen = new Set(prev.map((u) => u.user_id));
          return [...prev, ...list.filter((u) => !seen.has(u.user_id))];
        });
        // 同上：改用服务端 is_following，不再无条件置为已关注。
        setFollowedSet((prev) => new Set([...prev, ...list.filter((u) => u.is_following).map((u) => u.user_id)]));
      }
      setHasMore(list.length >= PAGE_SIZE);
      pageRef.current += 1;
    } catch {
      setHasMore(false);
    } finally {
      setLoadingMore(false);
    }
  };

  /** 关注/取消关注（服务端 + 乐观更新 + 失败回滚） */
  const toggleFollow = async (uid: string) => {
    if (followBusyId) return;
    const willFollow = !followedSet.has(uid);
    setFollowBusyId(uid);
    setFollowedSet((prev) => {
      const next = new Set(prev);
      if (willFollow) next.add(uid);
      else next.delete(uid);
      return next;
    });
    try {
      if (willFollow) await socialApi.followUser(uid);
      else await socialApi.unfollowUser(uid);
    } catch {
      // 失败回滚
      setFollowedSet((prev) => {
        const next = new Set(prev);
        if (willFollow) next.delete(uid);
        else next.add(uid);
        return next;
      });
    } finally {
      setFollowBusyId(null);
    }
  };

  /** 当前 Tab 列表 */
  const list = useMemo(() => (tab === 0 ? followers : following), [tab, followers, following]);

  const tabStyle = (active: boolean): React.CSSProperties => ({
    flex: 1,
    padding: '10px 0',
    border: 'none',
    background: 'transparent',
    color: active ? colors.primary : colors.textSecondary,
    fontWeight: active ? 700 : 400,
    fontSize: 14,
    cursor: 'pointer',
    borderBottom: active ? `2px solid ${colors.primary}` : `2px solid transparent`,
  });

  return (
    <div style={{ padding: spacing.xl }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md }}>
        <h1 data-testid="follow_title" style={{ ...typography.h2, color: colors.text, flex: 1, minWidth: 0 }}>
          {t('follow_list_title')}
        </h1>
        {/* 手动刷新（对齐参考端 follow_list_page RefreshIndicator 语义；桌面端无下拉手势） */}
        <button
          data-testid="follow_refresh"
          aria-label={t('refresh')}
          title={t('refresh')}
          onClick={() => {
            if (!loading) void loadFirst(tab);
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 36,
            height: 36,
            borderRadius: '50%',
            border: 'none',
            background: 'transparent',
            color: colors.textSecondary,
            cursor: 'pointer',
          }}
        >
          <RefreshCw size={18} style={{ opacity: loading ? 0.5 : 1 }} aria-hidden />
        </button>
      </div>

      {/* Tab 切换（对齐 Flutter HarmonyTabBar：粉丝 / 关注） */}
      <div data-testid="follow_tabs" style={{ display: 'flex', borderBottom: `1px solid ${colors.border}`, marginBottom: spacing.md }}>
        <button data-testid="tab_followers" style={tabStyle(tab === 0)} onClick={() => setTab(0)}>
          {t('follow_list_tab_followers')}
        </button>
        <button data-testid="tab_following" style={tabStyle(tab === 1)} onClick={() => setTab(1)}>
          {t('follow_list_tab_following')}
        </button>
      </div>

      {loading ? (
        <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>
      ) : hidden ? (
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div style={{ fontSize: 38, marginBottom: spacing.md }}>🔒</div>
          <div data-testid="follow_hidden" style={{ ...typography.bodySmall, color: colors.textSecondary }}>
            {t(tab === 0 ? 'follow_list_hidden_followers' : 'follow_list_hidden_following')}
          </div>
        </HarmonyCard>
      ) : error ? (
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div style={{ ...typography.bodySmall, color: colors.textSecondary }}>{error}</div>
          <button
            data-testid="follow_retry"
            onClick={() => loadFirst(tab)}
            style={{
              marginTop: spacing.md,
              padding: '8px 20px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: '#FFFFFF',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('retry')}
          </button>
        </HarmonyCard>
      ) : list.length === 0 ? (
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div data-testid="follow_empty" style={{ ...typography.bodySmall, color: colors.textTertiary }}>
            {t(tab === 0 ? 'follow_list_empty_followers' : 'follow_list_empty_following')}
          </div>
        </HarmonyCard>
      ) : (
        <div data-testid="follow_list" style={{ display: 'flex', flexDirection: 'column' }}>
          {list.map((u) => {
            const isFollowed = followedSet.has(u.user_id);
            return (
              <div
                key={u.user_id}
                data-testid="follow_row"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing.md,
                  padding: '12px 4px',
                  borderBottom: `1px solid ${colors.border}`,
                }}
              >
                {/* 头像（ADR-049 AD-4：分页端点此前**无头像键**，本轮新增 avatar_url；
                    有 URL 渲染真实图，null = 未设置头像 → 首字符占位） */}
                <UserAvatar name={u.username} url={u.avatar_url} size={40} fontSize={18} />
                {/* 用户名（点击跳用户主页） */}
                <Link
                  to={`/u/${u.user_id}`}
                  data-testid="follow_user_name"
                  style={{ flex: 1, ...typography.body, fontWeight: 600, color: colors.text, textDecoration: 'none' }}
                >
                  {u.username}
                </Link>
                {/* 关注按钮（自己的行不显示，对齐 Flutter isSelf；粉丝/关注 Tab 语义同前） */}
                {u.user_id !== meId && (
                  <button
                    data-testid="follow_button"
                    onClick={() => toggleFollow(u.user_id)}
                    disabled={followBusyId != null}
                    style={{
                      padding: '6px 16px',
                      borderRadius: borderRadius.round,
                      border: `1px solid ${isFollowed ? colors.borderStrong : colors.primary}`,
                      background: isFollowed ? colors.surface : colors.primary,
                      color: isFollowed ? colors.textSecondary : '#fff',
                      fontSize: 13,
                      cursor: followBusyId != null ? 'default' : 'pointer',
                      opacity: followBusyId != null ? 0.6 : 1,
                      flexShrink: 0,
                    }}
                  >
                    {isFollowed ? t('user_profile_following') : t('user_profile_follow')}
                  </button>
                )}
              </div>
            );
          })}
          {/* 加载更多 */}
          {hasMore && (
            <button
              data-testid="follow_load_more"
              onClick={loadMore}
              disabled={loadingMore}
              style={{
                margin: `${spacing.lg}px auto 0`,
                padding: '10px 24px',
                borderRadius: borderRadius.round,
                border: `1px solid ${colors.border}`,
                background: colors.surface,
                color: colors.textSecondary,
                fontSize: 13,
                fontWeight: 600,
                cursor: loadingMore ? 'default' : 'pointer',
                opacity: loadingMore ? 0.6 : 1,
              }}
            >
              {loadingMore ? t('loading') : t('follow_list_load_more')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
