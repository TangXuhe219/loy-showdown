/**
 * 私信会话 + 单条消息 store（ADR-047 O-8 · Zustand 迁移）
 *
 * 当前实际实现效果：
 * - 持久化切片：conversations / messages（经 messagePersistence 以原 key `loy.messages.v1`
 *   分片续读、变更后全量落盘）；
 * - 内存切片（不持久化，与原实现一致）：conversationPaging 会话翻页游标、chatCursor /
 *   chatLoading 会话消息分页游标与在途去重；
 * - 行为自原 data/messageStore.ts 原样平移：S6 乐观更新+失败回滚（置顶/删除/撤回）、
 *   C6 服务端驱动 + WS 实时追加（appendServerMessage）、S7 到顶分页、AG 直链兜底拉列表；
 *   所有函数签名 / 返回值（含 'blocked' / null 语义）/ 服务端调用时机逐项保持不变。
 *
 * ✅ 符合 L1-005（UI 经 store 取数）、L1-013（网络 IO 经 api 层）、L1-014（状态提升全局容器）
 */
import { create } from 'zustand';
import { getAccessToken, useAuthStore } from './authStore';
import i18n from '../i18n';
import {
  sendConversationMessageApi,
  listConversationsV2,
  listConversationMessagesV2,
  markConversationReadApi,
  pinConversationApi,
  deleteConversationApi,
  recallMessageApi,
  startConversationApi,
  type ConversationV2,
  type MessageV2,
} from '../api/messages';
import type { Conversation, ConversationPagingState, PrivateMessage } from './messageTypes';
import { ME } from './messageTypes';
import { isOwnSenderId } from './messageShared';
import { loadSlice, persistAll, registerMessageSlice } from './messagePersistence';
import { seedMessageState } from './messageSeed';
import { useMessageContactStore } from './messageContactStore';

// ── 排序与映射（自原文件原样平移，仅本 store 消费） ──

/** 会话排序：置顶优先 + 最后消息时间倒序（对齐 Flutter _sortedConversations） */
function conversationSort(a: Conversation, b: Conversation): number {
  if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
  return (b.lastMessageAt || '').localeCompare(a.lastMessageAt || '');
}

/** 服务端 ConversationV2 → 本地会话（按当前用户视角取未读/置顶；对齐 Flutter conversation_data） */
function conversationFromV2(c: ConversationV2, myId: string): Conversation {
  const isA = c.participant_a_id === myId;
  return {
    id: c.id,
    peerAccountId: (isA ? c.participant_b_id : c.participant_a_id) || c.peer_account_id || '',
    peerNickname: c.peer_nickname || i18n.t('msg_default_peer_nickname'),
    peerAvatarUrl: c.peer_avatar_url,
    lastMessagePreview: c.last_message_preview ?? '',
    lastMessageAt: c.last_message_at ?? '',
    unreadCount: isA ? c.unread_count_a : c.unread_count_b,
    isPinned: isA ? c.pinned_a : c.pinned_b,
    isLastMessageFromMe: c.last_message_sender_id === myId,
  };
}

/** 服务端 MessageV2 → 本地消息（含撤回标记） */
function messageFromV2(m: MessageV2, conversationId: string): PrivateMessage {
  return {
    id: m.id,
    conversationId,
    senderId: m.sender_id,
    content: m.content,
    createdAt: m.created_at,
    isRecalled: m.is_recalled,
  };
}

// ── 分页大小（对齐 Flutter 各 Provider 默认 pageSize） ──

/** 会话列表分页大小（对齐 Flutter PaginatedListNotifier.pageSize = 20） */
const CONVERSATION_PAGE_SIZE = 20;
/** 消息分页大小（对齐 Flutter chat_provider 默认 page_size） */
const CHAT_PAGE_SIZE = 20;

interface ChatPageCursor {
  page: number;
  hasMore: boolean;
}

// ── Store 定义 ──

interface MessageConversationState {
  conversations: Conversation[];
  messages: Record<string, PrivateMessage[]>;
  /** 会话列表翻页游标（内存态；第 1 页加载时重置） */
  conversationPaging: ConversationPagingState;
  /** 会话级消息分页游标（内存态；页 1 加载时重置） */
  chatCursor: Map<string, ChatPageCursor>;
  /** 会话级在途去重（滚动事件连续触发时只发一次请求） */
  chatLoading: Set<string>;

  // ── Actions ──
  startConversation: (peerAccountId: string, peerNickname?: string) => Conversation | null;
  startServerConversation: (peerAccountId: string) => Promise<{ conversation: Conversation } | 'blocked' | null>;
  toggleConversationPin: (conversationId: string, pinned: boolean) => Promise<boolean>;
  deleteConversation: (conversationId: string) => Promise<boolean>;
  sendPrivateMessage: (conversationId: string, content: string) => Promise<PrivateMessage | 'blocked' | null>;
  recallPrivateMessage: (conversationId: string, messageId: string) => void;
  markConversationRead: (conversationId: string) => void;
  loadServerConversations: () => Promise<void>;
  loadOlderServerConversations: () => Promise<void>;
  loadServerMessages: (conversationId: string) => Promise<{ hasMore: boolean } | null>;
  loadOlderServerMessages: (conversationId: string) => Promise<{ hasMore: boolean; loaded: number } | null>;
  appendServerMessage: (e: {
    conversationId: string;
    messageId: string;
    senderId: string;
    senderName: string;
    content: string;
    createdAt: string;
  }) => void;
}

export const useMessageConversationStore = create<MessageConversationState>()((set, get) => ({
  conversations: loadSlice('conversations', seedMessageState().conversations),
  messages: loadSlice('messages', seedMessageState().messages),
  conversationPaging: { page: 1, hasMore: false, loading: false, error: false, loadError: false },
  chatCursor: new Map(),
  chatLoading: new Set(),

  /** 发起私信（本地按对方账号 ID 查找或创建会话；登录态由页面走服务端 sendMessage 自动建会话）。
   * W-M0-2：对方已在本地黑名单时返回 null（未登录链路拦截；登录态由服务端 403 兜底）。 */
  startConversation: (peerAccountId, peerNickname) => {
    const contact = useMessageContactStore.getState();
    if (contact.isBlacklisted(peerAccountId)) return null;
    const existing = get().conversations.find((c) => c.peerAccountId === peerAccountId);
    if (existing) return existing;
    const c = contact.contacts.find((x) => x.accountId === peerAccountId);
    const conv: Conversation = {
      id: `local_${Math.max(0, ...get().conversations.map((x) => Number(x.id) || 0)) + 1}`,
      peerAccountId,
      peerNickname: peerNickname ?? c?.username ?? peerAccountId,
      peerAvatarUrl: c?.avatarUrl ?? null,
      lastMessagePreview: '',
      lastMessageAt: '',
      unreadCount: 0,
      isPinned: false,
      isLastMessageFromMe: false,
    };
    set((s) => ({
      conversations: [conv, ...s.conversations],
      messages: { ...s.messages, [conv.id]: [] },
    }));
    persistAll();
    return conv;
  },

  /** 发起会话（四.4/四.14）：登录态 POST /social/messages 创建/获取会话（对齐 Flutter startConversation）。
   * 成功返回 { conversation }（已插入本地列表，调用方跳转聊天页）；'blocked' = 服务端 403 双向拉黑拦截；
   * null = 其他失败（网络/参数/未登录）。注：服务端无「仅接收关注对象私信」语义（who_can_message 未在私信路由执行），
   * 403 仅为拉黑拦截。 */
  startServerConversation: async (peerAccountId) => {
    if (!getAccessToken()) return null;
    try {
      const c = await startConversationApi(peerAccountId);
      const myId = useAuthStore.getState().account?.id ?? '';
      const conv = conversationFromV2(c, myId);
      set((s) => {
        if (s.conversations.some((x) => x.id === conv.id)) return s;
        return { conversations: [conv, ...s.conversations].sort(conversationSort) };
      });
      persistAll();
      return { conversation: conv };
    } catch (e) {
      const err = e as { response?: { status?: number } };
      if (err.response?.status === 403) return 'blocked';
      return null;
    }
  },

  /** 置顶/取消置顶会话（S6）：乐观更新 + 登录态同步服务端（POST /social/messages/{cid}/pin），失败回退本地。
   * 四.6：返回 false = 服务端同步失败（已回滚），调用方提示；未登录返回 true（仅本地态）。 */
  toggleConversationPin: (conversationId, pinned) => {
    const prev = get().conversations;
    set((s) => ({
      conversations: s.conversations
        .map((c) => (c.id === conversationId ? { ...c, isPinned: pinned } : c))
        .sort(conversationSort),
    }));
    persistAll();
    if (!getAccessToken()) return Promise.resolve(true);
    return pinConversationApi(conversationId, pinned)
      .then(() => true)
      .catch(() => {
        set({ conversations: prev });
        persistAll();
        return false;
      });
  },

  /** 删除会话（S6）：乐观移除 + 登录态同步服务端（DELETE /social/messages/{cid} 软删除），失败回退本地。
   * 四.6：返回 false = 服务端同步失败（已回滚），调用方提示；未登录返回 true（仅本地态）。 */
  deleteConversation: (conversationId) => {
    const prevConvs = get().conversations;
    const prevMsgs = get().messages[conversationId];
    set((s) => {
      const messages = { ...s.messages };
      delete messages[conversationId];
      return { conversations: s.conversations.filter((c) => c.id !== conversationId), messages };
    });
    persistAll();
    if (!getAccessToken()) return Promise.resolve(true);
    return deleteConversationApi(conversationId)
      .then(() => true)
      .catch(() => {
        set((s) => {
          const messages = { ...s.messages };
          if (prevMsgs) messages[conversationId] = prevMsgs;
          return { conversations: prevConvs, messages };
        });
        persistAll();
        return false;
      });
  },

  /** 发送私信：登录态走服务端 V2 端点（POST /social/messages/{cid}/messages 返回 MessageV2，成功回填本地；
   * BS-P2：替代 legacy /messages/send——V2 全量快照带 last_message_sender_id，会话列表保住「我:」前缀）；
   * 未登录走本地。返回 null 表示发送失败（服务端异常），调用方提示；返回 'blocked' 表示被拉黑/禁止私信（服务端 403，W-M0-2）。 */
  sendPrivateMessage: async (conversationId, content) => {
    let conv = get().conversations.find((c) => c.id === conversationId);
    // AG：本地列表未加载（如直链进会话页）时先拉服务端会话列表兜底，修复"静默不发网络请求"
    if (!conv && getAccessToken()) {
      await get().loadServerConversations();
      conv = get().conversations.find((c) => c.id === conversationId);
    }
    if (!conv) return null;
    if (getAccessToken()) {
      try {
        const sent = await sendConversationMessageApi(conversationId, content);
        const msg = messageFromV2(sent, conversationId);
        set((s) => ({
          messages: { ...s.messages, [conversationId]: [...(s.messages[conversationId] ?? []), msg] },
          conversations: s.conversations
            .map((c) =>
              c.id === conversationId
                ? { ...c, lastMessagePreview: msg.content, lastMessageAt: msg.createdAt, isLastMessageFromMe: true, unreadCount: 0 }
                : c,
            )
            .sort(conversationSort),
        }));
        persistAll();
        return msg;
      } catch (e) {
        // W-M0-2：服务端私信端点双向黑名单拦截 → 403；区分「被拉黑」与其他失败。
        const err = e as { response?: { status?: number } };
        if (err.response?.status === 403) return 'blocked';
        return null;
      }
    }
    // 未登录：本地乐观追加（既有行为）。
    const msgs = get().messages[conversationId] ?? [];
    const msg: PrivateMessage = {
      id: `local_${Math.max(0, ...msgs.map((m) => Number(m.id) || 0), Math.max(0, ...Object.values(get().messages).flat().map((m) => Number(m.id) || 0))) + 1}`,
      conversationId,
      senderId: ME,
      content,
      createdAt: new Date().toISOString(),
      isRecalled: false,
    };
    set((s) => ({
      messages: { ...s.messages, [conversationId]: [...msgs, msg] },
      conversations: s.conversations
        .map((c) =>
          c.id === conversationId
            ? { ...c, lastMessagePreview: content, lastMessageAt: msg.createdAt, isLastMessageFromMe: true, unreadCount: 0 }
            : c,
        )
        .sort(conversationSort),
    }));
    persistAll();
    return msg;
  },

  /** 撤回消息（S6）：乐观置为已撤回 + 登录态同步服务端（POST /social/messages/messages/{mid}/recall），失败回退 */
  recallPrivateMessage: (conversationId, messageId) => {
    const prev = (get().messages[conversationId] ?? []).find((m) => m.id === messageId);
    set((s) => ({
      messages: {
        ...s.messages,
        [conversationId]: (s.messages[conversationId] ?? []).map((m) => (m.id === messageId ? { ...m, isRecalled: true } : m)),
      },
    }));
    persistAll();
    if (getAccessToken()) {
      recallMessageApi(messageId).catch(() => {
        set((s) => ({
          messages: {
            ...s.messages,
            [conversationId]: (s.messages[conversationId] ?? []).map((m) =>
              m.id === messageId && prev ? { ...m, isRecalled: prev.isRecalled } : m,
            ),
          },
        }));
        persistAll();
      });
    }
  },

  /** 进入会话标记已读（S6）：本地清零 + 登录态上报服务端（POST /social/messages/{cid}/read，幂等） */
  markConversationRead: (conversationId) => {
    set((s) => ({
      conversations: s.conversations.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c)),
    }));
    persistAll();
    if (getAccessToken()) {
      void markConversationReadApi(conversationId).catch(() => undefined);
    }
  },

  /** 拉取服务端会话列表第 1 页 → 覆盖本地会话列表（S6：GET /social/messages，置顶/未读服务端权威；重置翻页游标） */
  loadServerConversations: async () => {
    const myId = useAuthStore.getState().account?.id;
    if (!getAccessToken() || !myId) return;
    try {
      const list = await listConversationsV2(1, CONVERSATION_PAGE_SIZE);
      set(() => ({
        conversations: list.map((c) => conversationFromV2(c, myId)).sort(conversationSort),
        conversationPaging: { page: 1, hasMore: list.length >= CONVERSATION_PAGE_SIZE, loading: false, error: false, loadError: false },
      }));
      persistAll();
    } catch {
      // 服务端不可用：保留本地列表，置 loadError 供页面层展示错误视图+重试（G3-1，对齐 conversation_list_page.dart _ErrorView）
      set((s) => ({ conversationPaging: { ...s.conversationPaging, loading: false, loadError: true } }));
    }
  },

  /** 加载更早会话（距底预加载入口；尾部追加 + 幂等去重，在途/无更多时静默跳过）。
   * 失败置 error 供页脚展示重试（对齐 loadMoreNotifications）。 */
  loadOlderServerConversations: async () => {
    const myId = useAuthStore.getState().account?.id;
    if (!getAccessToken() || !myId) return;
    const paging = get().conversationPaging;
    if (paging.loading || !paging.hasMore) return;
    set((s) => ({ conversationPaging: { ...s.conversationPaging, loading: true, error: false } }));
    try {
      const next = paging.page + 1;
      const list = await listConversationsV2(next, CONVERSATION_PAGE_SIZE);
      const hasMore = list.length >= CONVERSATION_PAGE_SIZE;
      const known = new Set(get().conversations.map((c) => c.id));
      const older = list.map((c) => conversationFromV2(c, myId)).filter((c) => !known.has(c.id));
      if (older.length > 0) {
        set((s) => ({ conversations: [...s.conversations, ...older].sort(conversationSort) }));
        persistAll();
      }
      set((s) => ({ conversationPaging: { ...s.conversationPaging, page: next, hasMore, loading: false } }));
    } catch {
      set((s) => ({ conversationPaging: { ...s.conversationPaging, loading: false, error: true } }));
    }
  },

  /** 拉取会话消息第 1 页（覆盖本地缓存；登录态；服务端 DESC → 客户端反转）。
   * 返回 hasMore 供到顶加载判断；未登录返回 null（保留本地种子）。 */
  loadServerMessages: async (conversationId) => {
    if (!getAccessToken()) return null;
    try {
      const list = await listConversationMessagesV2(conversationId, 1, CHAT_PAGE_SIZE);
      get().chatCursor.set(conversationId, { page: 1, hasMore: list.length >= CHAT_PAGE_SIZE });
      const asc = [...list].reverse().map((m) => messageFromV2(m, conversationId));
      set((s) => ({ messages: { ...s.messages, [conversationId]: asc } }));
      persistAll();
      return { hasMore: list.length >= CHAT_PAGE_SIZE };
    } catch {
      return null;
    }
  },

  /** 加载更早历史消息（S7：到顶预加载；前置追加 + 幂等去重）。返回 null = 未发起（未登录/无更多/在途）。 */
  loadOlderServerMessages: async (conversationId) => {
    if (!getAccessToken() || get().chatLoading.has(conversationId)) return null;
    const cur = get().chatCursor.get(conversationId);
    if (!cur || !cur.hasMore) return null;
    get().chatLoading.add(conversationId);
    try {
      const next = cur.page + 1;
      const list = await listConversationMessagesV2(conversationId, next, CHAT_PAGE_SIZE);
      const hasMore = list.length >= CHAT_PAGE_SIZE;
      get().chatCursor.set(conversationId, { page: next, hasMore });
      const known = new Set((get().messages[conversationId] ?? []).map((m) => m.id));
      const older = [...list]
        .reverse()
        .map((m) => messageFromV2(m, conversationId))
        .filter((m) => !known.has(m.id));
      if (older.length > 0) {
        set((s) => ({
          messages: { ...s.messages, [conversationId]: [...older, ...(s.messages[conversationId] ?? [])] },
        }));
        persistAll();
      }
      return { hasMore, loaded: older.length };
    } catch {
      return null;
    } finally {
      get().chatLoading.delete(conversationId);
    }
  },

  /** WS 实时消息追加（C6）：写消息 + 更新会话摘要（未读 +1 / 排序）。
   * 调用方负责过滤「自己发送的回显」（senderId 为当前账号时本地已乐观追加）。 */
  appendServerMessage: (e) => {
    set((s) => {
      // 会话不在列表（新会话实时到达）→ 插入一条占位会话。
      let conversations = s.conversations;
      const existed = conversations.some((c) => c.id === e.conversationId);
      if (!existed) {
        const conv: Conversation = {
          id: e.conversationId,
          peerAccountId: e.senderId,
          peerNickname: e.senderName,
          peerAvatarUrl: null,
          lastMessagePreview: '',
          lastMessageAt: '',
          unreadCount: 0,
          isPinned: false,
          isLastMessageFromMe: false,
        };
        conversations = [conv, ...conversations];
      }
      const msg: PrivateMessage = {
        id: e.messageId,
        conversationId: e.conversationId,
        senderId: e.senderId,
        content: e.content,
        createdAt: e.createdAt,
        isRecalled: false,
      };
      // 两套 ID 空间统一判定（ME / 真实账号 ID），避免自己回声被记为对方消息 + 未读 +1
      const fromMe = isOwnSenderId(e.senderId);
      const current = conversations.find((c) => c.id === e.conversationId);
      const nextUnread = fromMe ? 0 : (current?.unreadCount ?? 0) + 1;
      conversations = conversations
        .map((c) =>
          c.id === e.conversationId
            ? { ...c, lastMessagePreview: e.content, lastMessageAt: e.createdAt, isLastMessageFromMe: fromMe, unreadCount: nextUnread }
            : c,
        )
        .sort(conversationSort);
      return {
        conversations,
        messages: { ...s.messages, [e.conversationId]: [...(s.messages[e.conversationId] ?? []), msg] },
      };
    });
    persistAll();
  },
}));

// 持久化分片注册（persistAll 汇总本 store 两个切片）
registerMessageSlice('conversations', () => useMessageConversationStore.getState().conversations);
registerMessageSlice('messages', () => useMessageConversationStore.getState().messages);
