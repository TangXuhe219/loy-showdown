/**
 * 用户主页（对齐 Flutter UserProfilePage）
 * - 返回按钮 + 用户卡（头像/昵称/评分）+ 操作按钮（编辑资料；已关注/取消关注；私信；拉黑/取消拉黑）
 * - 统计行：粉丝 / 关注 / 获赞（服务端 getUserProfile 真实数据）
 * - Tab：精灵（pet-builds 作者过滤）/ 阵容（自视角走 /social/lineups/mine，他人走作者列表）/
 *   文章（自视角走 /social/articles/mine 含草稿，他人走公开列表客户端过滤）
 *
 * 服务端契约缺口（2026-09-08 核对 core/battle-server，暂不造数）：
 * - 等级徽标 / 捐赠标签：Rust UserProfile 无 level/is_donor/donor_level 字段
 *   （Flutter 模型有此三字段但服务端未实现），待服务端补齐后再接 UI
 * - 阵容 Tab 自视角：/social/lineups/mine 与公开作者列表同走 list_lineups_by_author
 *   且均过滤 is_active=true，已下架阵容暂不可见（数据源切换已就位，服务端差异化后即生效）
 *
 * 数据源：GET /social/profile/{user_id}（需登录，对齐 Flutter userProfileProvider 登录门禁）
 * GET /social/pet-builds?author_account_id= / GET /social/profiles/{author_id}/lineups/
 * ✅ 符合 L1-003（UI 仅渲染，数据经 socialApi / articleApi 收口）
 */
import { useEffect, useMemo, useState } from 'react';
import { useBreadcrumbTitle } from '../hooks/useBreadcrumbTitle';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography, tint, HarmonyCard, useToast, ConfirmModal, EmptyState, ResponsiveCardGrid, borderRadius } from '@loyshowdown/shared-ui';
import { useAuthStore } from '../stores/authStore';
import { loadProfile } from '../data/profileStore';
import { socialApi, type UserProfile, type PetBuildShare, type AuthorLineup } from '../api/social';
import { articleApi, type Article } from '../api/articles';
import { loadLocalAvatar } from './EditProfilePage';
import { UserAvatar } from '../components/UserAvatar';
import { formatDateTime } from '../utils/datetime';

type UserTab = 'pets' | 'lineups' | 'articles';

/** 确认弹窗请求（ConfirmModal 统一形态，替代 window.confirm，对齐 AS 批 ArticleDetailPage 先例） */
interface ConfirmRequest {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
}

/** 时间格式化（统一 `YYYY年MM月DD日 HH:mm`）。 */
function fmtDate(iso: string): string {
  return formatDateTime(iso);
}

/** 精灵配置投稿描述（选填，公开模式展示在广场；ADR-090 收敛 HarmonyCard + 响应式网格）*/
function BuildCard({ build, onClick, t }: { build: PetBuildShare; onClick: () => void; t: (key: string) => string }) {
  return (
    <HarmonyCard variant="standard" onClick={onClick} style={{ height: '100%' }}>
      <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{build.title || build.pet_name}</div>
      <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4 }}>
        {t('user_profile_tab_pets')} {build.pet_name} · 👍 {build.like_count} · 💬 {build.comment_count} · {fmtDate(build.created_at)}
      </div>
    </HarmonyCard>
  );
}

/** 阵容配置（ADR-090 收敛 HarmonyCard + 响应式网格）*/
function LineupCard({ lineup, onClick, t }: { lineup: AuthorLineup; onClick: () => void; t: (key: string) => string }) {
  const petNames = useMemo(() => {
    try {
      const snap = JSON.parse(lineup.team_snapshot_json) as { members?: Array<Record<string, unknown>> };
      const members = snap.members;
      if (!Array.isArray(members)) return [];
      return members
        .map((m) => m.pet_name)
        .filter((n): n is string => typeof n === 'string' && n !== '');
    } catch {
      return [];
    }
  }, [lineup]);
  return (
    <HarmonyCard variant="standard" onClick={onClick} style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>
        {lineup.title}
        {lineup.resonance_magic_name && (
          <span style={{ fontSize: 11, color: colors.primary, background: colors.primarySoft, borderRadius: borderRadius.round, padding: '1px 6px', marginLeft: 6 }}>
            {lineup.resonance_magic_name}
          </span>
        )}
      </div>
      <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4 }}>
        {petNames.length > 0 ? petNames.join('、') : t('user_profile_lineup_no_members')}
      </div>
      <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 'auto', paddingTop: 4 }}>
        👍 {lineup.like_count} · 💬 {lineup.comment_count} · 📋 {lineup.copy_count} · {fmtDate(lineup.created_at)}
      </div>
    </HarmonyCard>
  );
}

/** 用户文章卡片（草稿标识对齐 Flutter ArticleCard _DraftBadge：warning 色 10% 底，仅 is_published=false 显示） */
function ArticleCard({ article, onClick, t }: { article: Article; onClick: () => void; t: (key: string) => string }) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      style={{ padding: '12px 16px', borderRadius: borderRadius.r14, border: `1px solid ${colors.border}`, background: colors.surface, cursor: 'pointer', marginBottom: spacing.sm }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs }}>
        {article.is_published === false && (
          <span
            style={{
              fontSize: 11,
              fontWeight: 500,
              color: colors.warning,
              background: tint(colors.warning, 10),
              borderRadius: borderRadius.sm,
              padding: '1px 4px',
              flexShrink: 0,
            }}
          >
            {t('common_draft_badge')}
          </span>
        )}
        <div style={{ ...typography.body, fontWeight: 600, color: colors.text }}>{article.title}</div>
      </div>
      {article.summary && (
        <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4, lineHeight: 1.5 }}>{article.summary}</div>
      )}
      <div style={{ fontSize: 12, color: colors.textTertiary, marginTop: 4 }}>
        👍 {article.like_count} · 💬 {article.comment_count} · {fmtDate(article.created_at)}
      </div>
    </div>
  );
}

/** 用户主页 */
export default function UserProfilePage() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const { userId } = useParams<{ userId: string }>();
  const navigate = useNavigate();
  const account = useAuthStore((s) => s.account);
  const player = useAuthStore((s) => s.player);
  const [tab, setTab] = useState<UserTab>('pets');

  // 服务端用户主页数据（登录门禁：匿名 401 / -1 客户端自动跳登录；对齐 Flutter userProfileProvider）
  const [remote, setRemote] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(true);
  /** 主页资料加载失败（显式错误空态；'not_found'=404 用户不存在，'failed'=网络/服务端异常） */
  const [profileError, setProfileError] = useState<'not_found' | 'failed' | null>(null);
  /** 重试计数：变更触发资料重新拉取 */
  const [profileRetryTick, setProfileRetryTick] = useState(0);
  const [following, setFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);
  // 统一确认弹窗请求（ConfirmModal 形态，替代 window.confirm）
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);

  // 3 Tab 数据（加载失败 ≠ 空态：tabError 驱动失败态 + 重试，对齐 Flutter 错误分支）
  const [builds, setBuilds] = useState<PetBuildShare[] | null>(null);
  const [lineups, setLineups] = useState<AuthorLineup[] | null>(null);
  const [articles, setArticles] = useState<Article[] | null>(null);
  const [tabLoading, setTabLoading] = useState(false);
  const [tabError, setTabError] = useState(false);
  /** 重试计数：变更触发当前 Tab 重新加载 */
  const [tabRetryTick, setTabRetryTick] = useState(0);

  const isSelf = !userId || (account != null && account.id === userId);
  const localProfile = loadProfile();
  const nickname = remote?.username || localProfile.nickname || account?.username || t('profile_not_logged_in');
  // 面包屑末级显示用户昵称（取真实名字，不把「未登录」占位当名字）。
  useBreadcrumbTitle(remote?.username ?? localProfile.nickname ?? account?.username);
  const rating = remote?.rating ?? player?.rating ?? 0;
  // 头像：本人优先读 authStore.avatarUrl（保存后即时同步，2026-10 修复「编辑后跳回旧头像」），
  // 否则服务端 avatar_url（ADR-049 AD-2 起 upload_avatar 真实落库，服务端为权威真值），
  // 服务端为空时回落本人本地编辑头像（未登录 / 上传失败场景），最后首字母占位
  const storeAvatarUrl = useAuthStore((s) => s.avatarUrl);
  const avatarUrl = (isSelf ? storeAvatarUrl : null) || remote?.avatar_url || loadLocalAvatar();
  // 服务UserProfile 无签名（signature）字段，仅自己主页展示本地编辑的简
  const bio = localProfile.bio || null;
  const blocked = remote?.is_blocked ?? false;

  // 加载用户主页（他自己统一targetUserProfile；self 时也用它拿真实统计）。
  // 失败不再静默回退访问者资料（对齐 Flutter _buildErrorView），置 profileError 显式错误空态。
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setProfileLoading(true);
    setProfileError(null);
    socialApi
      .getUserProfile(userId)
      .then((p) => {
        if (cancelled) return;
        setRemote(p);
        setFollowing(p.is_following);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setRemote(null);
        const status = (err as { response?: { status?: number } } | null)?.response?.status;
        setProfileError(status === 404 ? 'not_found' : 'failed');
      })
      .finally(() => {
        if (!cancelled) setProfileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, profileRetryTick]);

  // 按需加载当前 Tab 数据（失败置 tabError，不再误显示空态；资料失败时随重试联动重载）
  useEffect(() => {
    if (!userId || profileError) return;
    let cancelled = false;
    setTabLoading(true);
    setTabError(false);
    const targetId = userId;
    if (tab === 'pets') {
      socialApi
        .listPetBuilds({ authorAccountId: targetId })
        .then((list) => {
          if (!cancelled) setBuilds(list);
        })
        .catch(() => {
          if (!cancelled) setTabError(true);
        })
        .finally(() => {
          if (!cancelled) setTabLoading(false);
        });
    } else if (tab === 'lineups') {
      // 自视角走 /social/lineups/mine（对齐 Flutter mySharedLineupsProvider 数据流）；
      // 他人走公开作者列表。服务端当前两路同过滤 is_active=true（缺口已记录）。
      const req = isSelf
        ? socialApi.listMyLineups()
        : socialApi.listLineupsByAuthor(targetId);
      req
        .then((list) => {
          if (!cancelled) setLineups(list);
        })
        .catch(() => {
          if (!cancelled) setTabError(true);
        })
        .finally(() => {
          if (!cancelled) setTabLoading(false);
        });
    } else {
      // 文章：自视角走 /social/articles/mine（对齐 Flutter myArticlesProvider，含草稿；服务端
      // 按作者全量返回无截断）；他人走公开列表客户端按 author_account_id 过滤（公开端点
      // retain(is_published) 滤草稿；pageSize:100 尾部截断为既有行为——公开列表无作者过滤参数，
      // 缺口已记录）。
      const req = isSelf
        ? articleApi.getMyArticles()
        : articleApi.listArticles({ pageSize: 100 });
      req
        .then((res) => {
          if (!cancelled) {
            const list = res.articles ?? [];
            setArticles(isSelf ? list : list.filter((a) => a.author_account_id === targetId));
          }
        })
        .catch(() => {
          if (!cancelled) setTabError(true);
        })
        .finally(() => {
          if (!cancelled) setTabLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [tab, userId, isSelf, tabRetryTick, profileError]);

  /** 关注/取消关注（登录门（ConfirmModal）+ 乐观更新成功*/
  const handleToggleFollow = async () => {
    if (!userId || isSelf) return;
    if (!account) {
      setConfirmReq({
        title: t('user_profile_follow'),
        message: t('user_profile_follow_login_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    setFollowBusy(true);
    const next = !following;
    setFollowing(next); // 乐观更新
    try {
      if (next) await socialApi.followUser(userId);
      else await socialApi.unfollowUser(userId);
      // 同步粉丝数（乐观
      setRemote((r) => (r ? { ...r, is_following: next, follower_count: r.follower_count + (next ? 1 : -1) } : r));
    } catch {
      setFollowing(!next); // 失败回滚
      toast(t('user_profile_operation_failed'), 'error');
    } finally {
      setFollowBusy(false);
    }
  };

  /** 私信入口（2026-10-29）：从对方主页直达会话，免去「消息中心 → 发起私信 → 手输账号 ID」
   *  ——账号 ID 是内部 UUID，界面任何位置都不展示，用户无从获取。
   *  未登录 → 登录确认弹窗；已登录 → `/messages/chat?peer=<accountId>`（ChatPage 按 ?peer
   *  匹配已有会话，未匹配则首次发送自动建会话，对齐 startServerConversation 幂等语义）。 */
  const handleOpenMessage = () => {
    if (!remote || isSelf) return;
    if (!account) {
      setConfirmReq({
        title: t('user_profile_message'),
        message: t('user_profile_message_login_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    navigate(`/messages/chat?peer=${encodeURIComponent(remote.id)}&name=${encodeURIComponent(remote.username)}`);
  };

  /** 拉黑/取消拉黑（登录门（ConfirmModal）+ 二次确认（ConfirmModal）；对齐 socialApi.blockUser/unblockUser 幂等语义） */
  const handleToggleBlock = () => {
    if (!userId || isSelf) return;
    if (!account) {
      setConfirmReq({
        title: t('user_profile_block'),
        message: t('user_profile_follow_login_confirm'),
        confirmText: t('common_go_login'),
        onConfirm: () => navigate('/login'),
      });
      return;
    }
    const nextBlocked = !blocked;
    setConfirmReq({
      title: nextBlocked ? t('user_profile_block') : t('user_profile_unblock'),
      message: t(nextBlocked ? 'user_profile_block_confirm' : 'user_profile_unblock_confirm'),
      confirmText: nextBlocked ? t('user_profile_block') : t('user_profile_unblock'),
      onConfirm: () => {
        void (async () => {
          setBlockBusy(true);
          try {
            if (nextBlocked) await socialApi.blockUser(userId);
            else await socialApi.unblockUser(userId);
            setRemote((r) => (r ? { ...r, is_blocked: nextBlocked } : r));
            toast(t(nextBlocked ? 'user_profile_block_done' : 'user_profile_unblock_done'));
          } catch {
            toast(t('user_profile_operation_failed'), 'error');
          } finally {
            setBlockBusy(false);
          }
        })();
      },
    });
  };

  /** 当前 Tab 内容 */
  const renderTab = () => {
    if (tabLoading) {
      return <div style={{ padding: spacing.lg, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('loading')}</div>;
    }
    // 加载失败态（对齐 Flutter 错误分支：提示 + 重试，不误显示空态）
    if (tabError) {
      return (
        <div style={{ padding: spacing.xl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, fontSize: 13, marginBottom: spacing.md }}>{t('user_profile_tab_load_failed')}</div>
          <button
            data-testid="user_tab_retry"
            onClick={() => setTabRetryTick((v) => v + 1)}
            style={{
              padding: '8px 20px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primarySoft,
              color: colors.primary,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('user_profile_retry')}
          </button>
        </div>
      );
    }
    if (tab === 'pets') {
      if (!builds || builds.length === 0) {
        return <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{t('user_profile_pets_empty')}</div>;
      }
      // ADR-090：宽屏网格化（compact 1 / medium 2 / expanded 3，同行等高）
      return <ResponsiveCardGrid>{builds.map((b) => <BuildCard key={b.id} build={b} onClick={() => navigate(`/builds/${b.id}`)} t={t} />)}</ResponsiveCardGrid>;
    }
    if (tab === 'lineups') {
      if (!lineups || lineups.length === 0) {
        return <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{isSelf ? t('user_profile_lineups_empty_own') : t('user_profile_lineups_empty_others')}</div>;
      }
      return <ResponsiveCardGrid>{lineups.map((l) => <LineupCard key={l.id} lineup={l} onClick={() => navigate(`/lineups/${l.id}`)} t={t} />)}</ResponsiveCardGrid>;
    }
    if (!articles || articles.length === 0) {
      return <div style={{ padding: spacing.xl, textAlign: 'center', color: colors.textSecondary, fontSize: 13 }}>{isSelf ? t('user_profile_articles_empty') : t('user_profile_articles_empty_desc')}</div>;
    }
    return articles.map((a) => <ArticleCard key={a.id} article={a} onClick={() => navigate(`/articles/${a.id}`)} t={t} />);
  };

  // ── 主页资料加载失败：显式错误空态，禁止静默回退访问者资料（对齐 Flutter _buildErrorView） ──
  if (userId && !profileLoading && profileError) {
    return (
      <div style={{ padding: spacing.xl }}>
        <Link to="/profile" data-testid="profile_back" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
          {t('user_profile_back')}
        </Link>
        <div data-testid="user_profile_error">
          <EmptyState
            icon={profileError === 'not_found' ? '👤' : '☁️'}
            title={t(profileError === 'not_found' ? 'user_profile_not_found' : 'user_profile_load_failed')}
            actionLabel={t('retry')}
            onAction={() => setProfileRetryTick((n) => n + 1)}
          />
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: spacing.xl }}>
      {/* 返回按钮 */}
      <Link to="/profile" data-testid="profile_back" style={{ color: colors.textSecondary, textDecoration: 'none', fontSize: 13 }}>
        {t('user_profile_back')}
      </Link>

      {/* 用户卡（沉浸式头部语义） */}
      <div data-testid="user_card" style={{ marginTop: spacing.md }}>
        <HarmonyCard style={{ padding: spacing.lg }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md }}>
            {/* 头像（服务端 avatar_url → 本人本地编辑头像 → 首字兜底，对齐 Flutter CircleAvatar；
                ADR-049 后服务端头像为真实值，本人也可由 loadLocalAvatar 兜底未上传成功的即时预览） */}
            <UserAvatar name={nickname} url={avatarUrl} size={64} fontSize={28} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div data-testid="user_nickname" style={{ ...typography.body, fontWeight: 600, color: colors.text, fontSize: 18 }}>
                {nickname}
                {profileLoading && <span style={{ fontSize: 12, color: colors.textTertiary, marginLeft: 8 }}>{t('loading')}</span>}
              </div>
              {/* 评分 */}
              <div data-testid="user_rating" style={{ fontSize: 13, color: colors.textSecondary, marginTop: 4 }}>
                {t('leaderboard_rating')} {rating}
              </div>
              {bio && (
                <div data-testid="user_bio" style={{ fontSize: 13, color: colors.textSecondary, marginTop: 4, lineHeight: 1.5 }}>
                  {bio}
                </div>
              )}
            </div>
            {/* 操作按钮：自己→编辑资料；他人→关注/取消关注 + 拉黑/取消拉黑 */}
            {isSelf ? (
              <button
                data-testid="edit_profile_button"
                onClick={() => navigate('/profile/edit')}
                style={{
                  padding: '10px 20px',
                  borderRadius: borderRadius.round,
                  border: `1px solid ${colors.border}`,
                  background: colors.surface,
                  color: colors.text,
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                {t('user_profile_edit_profile')}
              </button>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    data-testid="follow_button"
                    onClick={handleToggleFollow}
                    disabled={followBusy}
                    style={{
                      padding: '10px 20px',
                      borderRadius: borderRadius.round,
                      border: 'none',
                      background: following ? colors.surface : colors.primary,
                      color: following ? colors.textSecondary : '#FFFFFF',
                      fontSize: 14,
                      fontWeight: 600,
                      cursor: followBusy ? 'default' : 'pointer',
                      opacity: followBusy ? 0.6 : 1,
                    }}
                  >
                    {following ? t('user_profile_following') : t('user_profile_follow')}
                  </button>
                  {/* 私信入口（2026-10-29）：主页直达会话，免去「消息中心 → 发起私信 → 手输对方账号 ID」。
                      我拉黑对方时隐藏（发不出去，服务端 403）。 */}
                  {!blocked && (
                    <button
                      data-testid="message_button"
                      onClick={handleOpenMessage}
                      style={{
                        padding: '10px 20px',
                        borderRadius: borderRadius.round,
                        border: `1px solid ${colors.borderStrong}`,
                        background: colors.surface,
                        color: colors.text,
                        fontSize: 14,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {t('user_profile_message')}
                    </button>
                  )}
                </div>
                {/* 拉黑入口（次级文字按钮；幂等接口，is_blocked 驱动切换） */}
                <button
                  data-testid="block_button"
                  onClick={handleToggleBlock}
                  disabled={blockBusy}
                  style={{
                    padding: '4px 20px',
                    borderRadius: borderRadius.round,
                    border: 'none',
                    background: 'transparent',
                    color: blocked ? colors.textSecondary : '#E5484D',
                    fontSize: 12,
                    cursor: blockBusy ? 'default' : 'pointer',
                    opacity: blockBusy ? 0.6 : 1,
                  }}
                >
                  {blocked ? t('user_profile_unblock') : t('user_profile_block')}
                </button>
              </div>
            )}
          </div>

          {/* 统计行（粉丝 / 关注 / 获赞，行序对齐 Flutter；粉丝/关注可点击跳列表页 tab=0/1） */}
          <div data-testid="user_stats" style={{ display: 'flex', gap: spacing.xl, marginTop: spacing.lg, borderTop: `1px solid ${colors.border}`, paddingTop: spacing.md }}>
            {[
              { label: t('user_profile_stat_fans'), value: remote?.follower_count ?? 0, to: `/follow/${userId}?tab=0` },
              { label: t('user_profile_stat_following'), value: remote?.following_count ?? 0, to: `/follow/${userId}?tab=1` },
              // 服务端 UserProfile 暂无 total_likes 字段（AO-B 挂账）：先兜 0 占位，字段到位即直连
              { label: t('user_profile_stat_likes'), value: (remote as { total_likes?: number } | null)?.total_likes ?? 0, to: null },
            ].map((s) => {
              const inner = (
                <>
                  <div style={{ ...typography.body, fontWeight: 700, color: colors.text }}>{s.value}</div>
                  <div style={{ fontSize: 12, color: colors.textSecondary }}>{s.label}</div>
                </>
              );
              return s.to ? (
                <Link
                  key={s.label}
                  to={s.to}
                  style={{ textAlign: 'center', textDecoration: 'none', color: 'inherit' }}
                >
                  {inner}
                </Link>
              ) : (
                <div key={s.label} style={{ textAlign: 'center' }}>
                  {inner}
                </div>
              );
            })}
          </div>
        </HarmonyCard>
      </div>

      {/* 内容 Tab（精灵/阵容/文章；sticky 固定于滚动容器顶部，对齐 Flutter pinned TabBar） */}
      <div
        data-testid="user_tabs"
        style={{
          display: 'flex',
          gap: 4,
          borderBottom: `1px solid ${colors.border}`,
          marginTop: spacing.lg,
          marginBottom: spacing.md,
          position: 'sticky',
          top: 0,
          zIndex: 50,
          background: colors.background,
        }}
      >
        {([
          { key: 'pets' as UserTab, i18nKey: 'user_profile_tab_pets' },
          { key: 'lineups' as UserTab, i18nKey: 'user_profile_tab_lineups' },
          { key: 'articles' as UserTab, i18nKey: 'user_profile_tab_articles' },
        ]).map((tabItem) => (
          <button
            key={tabItem.key}
            onClick={() => setTab(tabItem.key)}
            style={{
              padding: '10px 18px',
              border: 'none',
              borderBottom: `2px solid ${tab === tabItem.key ? colors.primary : 'transparent'}`,
              background: 'transparent',
              color: tab === tabItem.key ? colors.primary : colors.textSecondary,
              fontWeight: tab === tabItem.key ? 600 : 400,
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            {t(tabItem.i18nKey)}
          </button>
        ))}
      </div>

      {renderTab()}

      {/* 统一确认弹窗（关注/拉黑登录引导 + 拉黑二次确认；对齐 confirm_dialog.dart 形态） */}
      <ConfirmModal
        open={confirmReq !== null}
        title={confirmReq?.title ?? ''}
        message={confirmReq?.message ?? ''}
        confirmText={confirmReq?.confirmText ?? t('confirm')}
        cancelText={t('cancel')}
        onConfirm={() => {
          confirmReq?.onConfirm();
          setConfirmReq(null);
        }}
        onClose={() => setConfirmReq(null)}
      />
    </div>
  );
}
