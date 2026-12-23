/**
 * 互动通知 + 官方消息 store（ADR-047 O-8 · Zustand 迁移）
 *
 * 当前实际实现效果：
 * - 持久化切片：replyMentions / likeGroups / followers / officialMessages（经
 *   messagePersistence 以原 key `loy.messages.v1` 分片续读、变更后全量落盘）；
 * - 内存切片（不持久化，与原实现一致）：notifyPaging / officialPaging 两套分页游标；
 * - 行为自原 data/messageStore.ts 原样平移：已读操作登录态同步服务端（fire-and-forget）、
 *   S11 通知分页（服务端聚合端点优先 + 回退分页聚合）、会话AR 官方消息游标分页；
 *   所有函数语义 / 返回值 / 服务端调用时机逐项保持不变。
 *
 * ✅ 符合 L1-005（UI 经 store 取数）、L1-013（网络 IO 经 api 层）、L1-014（状态提升全局容器）
 */
import { create } from 'zustand';
import { getAccessToken } from './authStore';
import {
  listOfficialMessages,
  markOfficialMessageRead as apiMarkOfficialRead,
  markAllOfficialMessagesReadApi,
  type ServerOfficialMessage,
} from '../api/messages';
import {
  markNotificationRead as apiMarkNotificationRead,
  markAllNotificationsRead as apiMarkAllNotificationsRead,
  markNotificationsReadByType as apiMarkNotificationsReadByType,
  listNotifications,
  listFollowerNotifications,
  listLikeGroups,
  type ServerNotification,
  type ServerFollowerNotification,
  type ServerLikeGroup,
} from '../api/notifications';
import { toLocalSourceType, commentIdOfExtra } from '../data/serverNotifications';
import type {
  FollowerItem,
  LikeGroupItem,
  NotifyListKind,
  NotifyPagingState,
  OfficialMessage,
  OfficialPagingState,
  ReplyMentionItem,
} from './messageTypes';
import { loadSlice, persistAll, registerMessageSlice } from './messagePersistence';
import { seedMessageState } from './messageSeed';

// ── 服务端映射（自原文件原样平移，仅本 store 消费） ──

/** 服务端通知 → 回复与@项（映射对齐 serverNotifications.loadReplyMention） */
function mapNotificationToReplyMention(n: ServerNotification): ReplyMentionItem {
  return {
    id: String(n.id),
    type: n.type === 'mention' ? ('mention' as const) : ('reply' as const),
    senderId: n.sender_id ?? '',
    senderName: n.sender_name ?? '',
    // ADR-049 AD-4：服务端已回填真实头像 URL（原恒 null 占位），空值交 UI 首字符占位
    senderAvatarUrl: n.sender_avatar_url ?? null,
    contentPreview: n.content_preview ?? '',
    sourceType: toLocalSourceType(n.source_type),
    sourceId: n.source_id,
    sourceTitle: n.source_title,
    sourceContentPreview: '',
    commentId: commentIdOfExtra(n.extra_json),
    createdAt: n.created_at,
    isRead: n.is_read,
  };
}

/** 新增粉丝条目（专用端点）→ FollowerItem。
 *  `is_mutual` 取服务端真值：true = 我已回关对方（按钮显示「已互粉」），false = 待回关。
 *  2026-10-29 修复：此前走通用通知列表（无该字段）只能硬编码 false，已互关者仍显示「回关」。 */
function followerFromServer(n: ServerFollowerNotification): FollowerItem {
  return {
    notificationId: String(n.id),
    followerId: n.sender_id ?? '',
    followerName: n.sender_name ?? '',
    followerAvatarUrl: n.sender_avatar_url ?? null,
    createdAt: n.created_at,
    isRead: n.is_read,
    isMutual: n.is_mutual === true,
  };
}

/** 服务端通知按源内容聚合（映射对齐 serverNotifications.loadLikeGroups 的回退路径：
 *  同源聚合 + 代表用户最新 3 位；常规路径走 /likes 聚合端点真实计数，见 loadLikeGroupsForSync） */
function aggregateLikeNotifications(list: ServerNotification[]): LikeGroupItem[] {
  const groups = new Map<string, { sourceType: string; sourceId: string; sourceTitle: string; users: { accountId: string; nickname: string; avatarUrl: string | null }[]; latest: string; isRead: boolean }>();
  for (const n of list) {
    const key = `${n.source_type}|${n.source_id}`;
    let g = groups.get(key);
    // ADR-049 AD-4：like 类型通知同样回传 sender_avatar_url（此回退聚合路径亦消费，勿回落硬编码 null）
    const user = { accountId: n.sender_id ?? '', nickname: n.sender_name ?? '', avatarUrl: n.sender_avatar_url ?? null };
    if (!g) {
      g = { sourceType: n.source_type, sourceId: n.source_id, sourceTitle: n.source_title, users: [], latest: n.created_at, isRead: n.is_read };
      groups.set(key, g);
    }
    g.users = [user, ...g.users.filter((u) => u.accountId !== user.accountId)].slice(0, 3);
    g.latest = n.created_at;
    if (!n.is_read) g.isRead = false;
  }
  return [...groups.values()].map((g) => ({
    sourceType: toLocalSourceType(g.sourceType),
    sourceId: g.sourceId,
    sourceTitle: g.sourceTitle,
    likeCount: g.users.length,
    representativeUsers: g.users,
    latestCreatedAt: g.latest,
    isRead: g.isRead,
  }));
}

/** 跨页合并同源喜欢分组（key 相同：代表用户并集去重取最新 3 位 + isRead 取与）。
 *  likeCount 求和（近似：跨页重叠的同一条点赞会双计；常规路径已走服务端 /likes 聚合端点真实计数，
 *  此合并仅服务端聚合端点不可用的回退路径使用）。 */
function mergeLikeGroups(existing: LikeGroupItem[], incoming: LikeGroupItem[]): LikeGroupItem[] {
  const merged = [...existing];
  for (const inc of incoming) {
    const target = merged.find((g) => g.sourceType === inc.sourceType && g.sourceId === inc.sourceId);
    if (!target) {
      merged.push(inc);
      continue;
    }
    const users = [...inc.representativeUsers, ...target.representativeUsers].filter(
      (u, i, arr) => arr.findIndex((x) => x.accountId === u.accountId) === i,
    ).slice(0, 3);
    merged[merged.indexOf(target)] = {
      ...target,
      representativeUsers: users,
      likeCount: target.likeCount + inc.likeCount,
      latestCreatedAt: inc.latestCreatedAt > target.latestCreatedAt ? inc.latestCreatedAt : target.latestCreatedAt,
      isRead: target.isRead && inc.isRead,
    };
  }
  return merged;
}

/** 按类别拉取一页原始通知（follow 走专用端点 `fetchFollowerPage`，此处不再承接） */
function fetchNotifyPage(kind: 'reply' | 'like', page: number): Promise<ServerNotification[]> {
  if (kind === 'like') return listNotifications('like', page, NOTIFY_PAGE_SIZE);
  return listNotifications(undefined, page, NOTIFY_PAGE_SIZE);
}

/** 新增粉丝一页（专用端点：唯一下发 is_mutual 的源） */
async function fetchFollowerPage(page: number): Promise<FollowerItem[]> {
  return (await listFollowerNotifications(page, NOTIFY_PAGE_SIZE)).map(followerFromServer);
}

/** 服务端喜欢聚合分组 → 本地 LikeGroupItem（真实 like_count + 代表用户头像字段；
 *  组级 is_read 消费服务端真源（组内任一未读即未读），每次 sync 重拉不再复亮已读分组——
 *  2026-09-30 修复：原硬编码 isRead:false 致「收到喜欢」未读每次启动复现） */
function likeGroupFromServer(g: ServerLikeGroup): LikeGroupItem {
  return {
    sourceType: toLocalSourceType(g.source_type),
    sourceId: g.source_id,
    sourceTitle: g.source_title,
    likeCount: g.like_count,
    representativeUsers: (g.representative_users ?? []).slice(0, 3).map((u) => ({
      accountId: u.account_id ?? '',
      nickname: u.nickname ?? '',
      avatarUrl: u.avatar_url ?? null,
    })),
    latestCreatedAt: g.latest_created_at,
    // 兼容兜底：服务端未上线 is_read 字段时退回旧行为（视为未读，进喜欢页清除），部署对齐后即走真源
    isRead: g.is_read ?? false,
  };
}

/** 收到喜欢：优先走服务端聚合端点（GET /social/notifications/likes 真实计数，全量无分页）；
 *  端点失败回退按 like 类型通知分页聚合。返回分组列表 + 是否还有更多（回退路径用）。 */
async function loadLikeGroupsForSync(): Promise<{ groups: LikeGroupItem[]; hasMore: boolean }> {
  try {
    const groups = await listLikeGroups();
    return { groups: groups.map(likeGroupFromServer), hasMore: false };
  } catch {
    const raw = await fetchNotifyPage('like', 1);
    return { groups: aggregateLikeNotifications(raw), hasMore: raw.length >= NOTIFY_PAGE_SIZE };
  }
}

/** 服务端官方消息 → 本地官方消息项（sync 首页与 loadMore 追加页共用同一映射） */
function officialFromServer(m: ServerOfficialMessage): OfficialMessage {
  return {
    id: m.id,
    type: 'system' as const,
    title: m.title,
    content: m.content,
    createdAt: m.created_at,
    isRead: m.is_read,
    coinGrantAmount: m.coin_grant_amount ?? null,
    coinClaimedAt: m.coin_claimed_at ?? null,
    linkType: m.link_type ?? null,
    linkId: m.link_id ?? null,
  };
}

// ── 分页大小（对齐 Flutter 各 Provider 默认 pageSize） ──

/** 通知分页大小（对齐 Flutter 各通知 Provider 默认 pageSize） */
const NOTIFY_PAGE_SIZE = 20;
/** 官方消息分页大小 */
const OFFICIAL_PAGE_SIZE = 20;

// ── Store 定义 ──

interface MessageNotificationState {
  replyMentions: ReplyMentionItem[];
  likeGroups: LikeGroupItem[];
  followers: FollowerItem[];
  officialMessages: OfficialMessage[];
  /** 互动通知分页游标（内存态；syncServerNotifications 拉第 1 页时重置） */
  notifyPaging: Record<NotifyListKind, NotifyPagingState>;
  /** 官方消息分页游标（内存态；syncServerOfficialMessages 拉第 1 页时重置） */
  officialPaging: OfficialPagingState;

  // ── Actions ──
  setNotifyPaging: (kind: NotifyListKind, patch: Partial<NotifyPagingState>) => void;
  setOfficialPaging: (patch: Partial<OfficialPagingState>) => void;
  markNotificationsReadByType: (type: 'reply' | 'mention' | 'like' | 'follow') => void;
  markNotificationRead: (id: string) => void;
  markAllNotificationsRead: () => void;
  setFollowerMutual: (notificationId: string, isMutual: boolean) => void;
  syncServerNotifications: () => Promise<void>;
  loadMoreNotifications: (kind: NotifyListKind) => Promise<void>;
  markAllOfficialMessagesRead: () => void;
  markOfficialMessageRead: (id: string) => void;
  syncServerOfficialMessages: () => Promise<void>;
  loadMoreOfficialMessages: () => Promise<void>;
}

const INITIAL_NOTIFY_PAGING: Record<NotifyListKind, NotifyPagingState> = {
  reply: { page: 1, hasMore: false, loading: false, error: false },
  like: { page: 1, hasMore: false, loading: false, error: false },
  follow: { page: 1, hasMore: false, loading: false, error: false },
};

const INITIAL_OFFICIAL_PAGING: OfficialPagingState = { page: 1, hasMore: false, loading: false, error: false };

export const useMessageNotificationStore = create<MessageNotificationState>()((set, get) => ({
  replyMentions: loadSlice('replyMentions', seedMessageState().replyMentions),
  likeGroups: loadSlice('likeGroups', seedMessageState().likeGroups),
  followers: loadSlice('followers', seedMessageState().followers),
  officialMessages: loadSlice('officialMessages', seedMessageState().officialMessages),
  notifyPaging: INITIAL_NOTIFY_PAGING,
  officialPaging: INITIAL_OFFICIAL_PAGING,

  setNotifyPaging: (kind, patch) => {
    set((s) => ({ notifyPaging: { ...s.notifyPaging, [kind]: { ...s.notifyPaging[kind], ...patch } } }));
  },

  setOfficialPaging: (patch) => {
    set((s) => ({ officialPaging: { ...s.officialPaging, ...patch } }));
  },

  /** 按类型标记已读（reply / like / follow），对齐 Flutter markNotificationsReadByType；登录态同步服务端 */
  markNotificationsReadByType: (type) => {
    if (getAccessToken()) {
      void apiMarkNotificationsReadByType(type).catch(() => undefined);
    }
    set((s) => {
      if (type === 'reply' || type === 'mention') {
        return { replyMentions: s.replyMentions.map((i) => (i.type === type ? { ...i, isRead: true } : i)) };
      } else if (type === 'like') {
        return { likeGroups: s.likeGroups.map((i) => ({ ...i, isRead: true })) };
      }
      return { followers: s.followers.map((i) => ({ ...i, isRead: true })) };
    });
    persistAll();
  },

  /** 标记单条通知已读（按 id；登录态同步服务端数字 id） */
  markNotificationRead: (id) => {
    if (getAccessToken()) {
      const numId = Number(id);
      if (Number.isFinite(numId)) void apiMarkNotificationRead(numId).catch(() => undefined);
    }
    set((s) => ({
      replyMentions: s.replyMentions.map((i) => (i.id === id ? { ...i, isRead: true } : i)),
      followers: s.followers.map((i) => (String(i.notificationId) === id ? { ...i, isRead: true } : i)),
    }));
    persistAll();
  },

  /** 标记所有互动通知已读（对齐 Flutter markAllNotificationsRead；登录态同步服务端） */
  markAllNotificationsRead: () => {
    if (getAccessToken()) {
      void apiMarkAllNotificationsRead().catch(() => undefined);
    }
    set((s) => ({
      replyMentions: s.replyMentions.map((i) => ({ ...i, isRead: true })),
      likeGroups: s.likeGroups.map((i) => ({ ...i, isRead: true })),
      followers: s.followers.map((i) => ({ ...i, isRead: true })),
    }));
    persistAll();
  },

  /** 回关 / 互粉状态切换（占位本地行为，对齐 Flutter P2/P3 接入真实关注 API） */
  setFollowerMutual: (notificationId, isMutual) => {
    set((s) => ({
      followers: s.followers.map((f) => (f.notificationId === notificationId ? { ...f, isMutual } : f)),
    }));
    persistAll();
  },

  /** C6/S11：登录态同步服务端互动通知第 1 页（回复与@ / 收到喜欢 / 新增粉丝），重置分页游标；未登录保留本地种子 */
  syncServerNotifications: async () => {
    if (!getAccessToken()) return;
    try {
      const [replyRaw, followList, likeSynced] = await Promise.all([
        fetchNotifyPage('reply', 1),
        fetchFollowerPage(1),
        loadLikeGroupsForSync(),
      ]);
      set(() => ({
        replyMentions: replyRaw
          .filter((n) => n.type === 'reply' || n.type === 'mention')
          .map(mapNotificationToReplyMention),
        likeGroups: likeSynced.groups,
        followers: followList,
      }));
      persistAll();
      get().setNotifyPaging('reply', { page: 1, hasMore: replyRaw.length >= NOTIFY_PAGE_SIZE, loading: false, error: false });
      get().setNotifyPaging('like', { page: 1, hasMore: likeSynced.hasMore, loading: false, error: false });
      get().setNotifyPaging('follow', { page: 1, hasMore: followList.length >= NOTIFY_PAGE_SIZE, loading: false, error: false });
    } catch {
      // 服务端不可用：保留本地
    }
  },

  /** 加载下一页通知（S11 距底预加载入口；幂等去重，在途/无更多时静默跳过；失败置 error 供页脚展示重试） */
  loadMoreNotifications: async (kind) => {
    if (!getAccessToken()) return;
    const p = get().notifyPaging[kind];
    if (p.loading || !p.hasMore) return;
    get().setNotifyPaging(kind, { loading: true, error: false });
    try {
      const page = p.page + 1;
      // 新增粉丝：专用端点（含 is_mutual），与首屏 sync 同源
      if (kind === 'follow') {
        const list = await fetchFollowerPage(page);
        set((s) => {
          const known = new Set(s.followers.map((i) => i.notificationId));
          return { followers: [...s.followers, ...list.filter((i) => !known.has(i.notificationId))] };
        });
        persistAll();
        get().setNotifyPaging(kind, { page, hasMore: list.length >= NOTIFY_PAGE_SIZE, loading: false, error: false });
        return;
      }
      const raw = await fetchNotifyPage(kind, page);
      set((s) => {
        if (kind === 'reply') {
          const known = new Set(s.replyMentions.map((i) => i.id));
          return {
            replyMentions: [
              ...s.replyMentions,
              ...raw.filter((n) => n.type === 'reply' || n.type === 'mention').map(mapNotificationToReplyMention).filter((i) => !known.has(i.id)),
            ],
          };
        }
        return { likeGroups: mergeLikeGroups(s.likeGroups, aggregateLikeNotifications(raw)) };
      });
      persistAll();
      get().setNotifyPaging(kind, { page, hasMore: raw.length >= NOTIFY_PAGE_SIZE, loading: false, error: false });
    } catch {
      get().setNotifyPaging(kind, { loading: false, error: true });
    }
  },

  /** 官方消息全部已读（C6：登录态服务端批量端点一次标记；未登录本地） */
  markAllOfficialMessagesRead: () => {
    if (getAccessToken()) {
      // 服务端批量已读端点一次标记（POST /messages/official/read-all，幂等；替代旧逐条循环）
      void markAllOfficialMessagesReadApi().catch(() => undefined);
    }
    set((s) => ({ officialMessages: s.officialMessages.map((m) => ({ ...m, isRead: true })) }));
    persistAll();
  },

  /** 官方消息单条已读（C6：登录态同步服务端；未登录本地） */
  markOfficialMessageRead: (id) => {
    if (getAccessToken()) {
      void apiMarkOfficialRead(id).catch(() => undefined);
    }
    set((s) => ({ officialMessages: s.officialMessages.map((m) => (m.id === id ? { ...m, isRead: true } : m)) }));
    persistAll();
  },

  /** C6：登录态同步服务端官方消息（管理端发布数据源），未登录保留本地种子。
   * 会话AR：改游标分页——只拉第 1 页（原全量替换在大列表下放大流量），hasMore 由本页条数推断 */
  syncServerOfficialMessages: async () => {
    if (!getAccessToken()) return;
    get().setOfficialPaging({ loading: true, error: false });
    try {
      const list = await listOfficialMessages(1, OFFICIAL_PAGE_SIZE);
      set(() => ({ officialMessages: list.map(officialFromServer) }));
      persistAll();
      get().setOfficialPaging({ page: 1, hasMore: list.length >= OFFICIAL_PAGE_SIZE, loading: false, error: false });
    } catch {
      // 服务端不可用：保留本地种子；error 置位供页脚展示重试
      get().setOfficialPaging({ loading: false, error: true });
    }
  },

  /** 加载下一页官方消息（游标追加 + id 去重；页脚滚动距底触发，对齐 loadMoreNotifications 先例） */
  loadMoreOfficialMessages: async () => {
    if (!getAccessToken()) return;
    const p = get().officialPaging;
    if (p.loading || !p.hasMore) return;
    get().setOfficialPaging({ loading: true, error: false });
    try {
      const page = p.page + 1;
      const raw = await listOfficialMessages(page, OFFICIAL_PAGE_SIZE);
      const mapped = raw.map(officialFromServer);
      set((s) => {
        const known = new Set(s.officialMessages.map((m) => m.id));
        return { officialMessages: [...s.officialMessages, ...mapped.filter((m) => !known.has(m.id))] };
      });
      persistAll();
      get().setOfficialPaging({ page, hasMore: raw.length >= OFFICIAL_PAGE_SIZE, loading: false, error: false });
    } catch {
      get().setOfficialPaging({ loading: false, error: true });
    }
  },
}));

// 持久化分片注册（persistAll 汇总本 store 四个切片）
registerMessageSlice('replyMentions', () => useMessageNotificationStore.getState().replyMentions);
registerMessageSlice('likeGroups', () => useMessageNotificationStore.getState().likeGroups);
registerMessageSlice('followers', () => useMessageNotificationStore.getState().followers);
registerMessageSlice('officialMessages', () => useMessageNotificationStore.getState().officialMessages);
