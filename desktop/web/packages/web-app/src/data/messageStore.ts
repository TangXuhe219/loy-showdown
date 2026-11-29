/**
 * 消息系统数据层兼容门面（ADR-047 O-8 · messageStore 迁移 Zustand 并拆分后的稳定 API）
 *
 * 当前实际实现效果：
 * - 状态本体已迁移至四个 Zustand store（对齐 stores/ 既有模式，替代原手写
 *   useSyncExternalStore 单例 + Set<listener> 监听器——手写订阅机制已整体移除，
 *   订阅由 Zustand 内部的 useSyncExternalStore 承接，无死监听面）：
 *     · messageNotificationStore：互动通知（回复与@ / 收到喜欢 / 新增粉丝）+ 官方消息 + 两套分页游标
 *     · messageConversationStore：私信会话 + 单条消息 + 会话/消息分页游标 + WS 实时追加
 *     · messageContactStore：通讯录 + 黑名单
 *     · messageSettingsStore：消息提醒设置 + 防骚扰设置
 * - 本文件保持原单例的全部导出签名不变（26 个消费方零改动）；消费方可渐进迁移为
 *   直接 import 各 store（推荐新代码直接用 store hooks）。
 * - 持久化：仍是 localStorage `loy.messages.v1` 单 key，顶层浅合并续读老数据；
 *   任一持久化切片变更后按分片注册表全量落盘（messagePersistence），行为与原单例一致。
 * - 覆盖能力不变：消息中心三快捷入口 + 子列表页 / 官方消息 / 私信会话（气泡聊天）/
 *   通讯录 / 消息设置 / 防骚扰设置；未登录演示态（种子），登录态服务端驱动 + WS 实时（C6）。
 *
 * ✅ 符合 L1-005（UI 经 store 取数）、L1-008（存储 key 集中）、L1-013（网络 IO 收敛）、
 *    L1-014（状态提升全局容器）、L1-016（类型/工具/持久化单一出处）、L2-008（单文件职责收敛）
 */
import {
  useMessageNotificationStore,
} from '../stores/messageNotificationStore';
import {
  useMessageConversationStore,
} from '../stores/messageConversationStore';
import {
  useMessageContactStore,
} from '../stores/messageContactStore';
import {
  useMessageSettingsStore,
} from '../stores/messageSettingsStore';
import {
  isOwnSenderId,
  formatDateTime,
  formatDate,
  formatConversationTime,
  formatMessageTime,
} from '../stores/messageShared';
import type {
  AudienceScope,
  BlacklistItem,
  ContactItem,
  Conversation,
  ConversationPagingState,
  FollowerItem,
  FollowerNotifyScope,
  InteractionSettings,
  LikeGroupItem,
  MessageSettings,
  MessageState,
  NotifyListKind,
  NotifyPagingState,
  NotifyScope,
  OfficialMessage,
  OfficialPagingState,
  PrivateMessage,
  ReplyMentionItem,
  SourceType,
  UnreadSummary,
} from '../stores/messageTypes';

// ── 类型与常量（原样透传，导出名不变） ──
export type {
  AudienceScope,
  BlacklistItem,
  ContactItem,
  Conversation,
  ConversationPagingState,
  FollowerItem,
  FollowerNotifyScope,
  InteractionSettings,
  LikeGroupItem,
  MessageSettings,
  MessageState,
  NotifyListKind,
  NotifyPagingState,
  NotifyScope,
  OfficialMessage,
  OfficialPagingState,
  PrivateMessage,
  ReplyMentionItem,
  SourceType,
  UnreadSummary,
};
export {
  ME,
  SOURCE_TYPE_LABEL,
  NOTIFY_SCOPE_LABEL,
  FOLLOWER_NOTIFY_LABEL,
  AUDIENCE_SCOPE_LABEL,
} from '../stores/messageTypes';

// ── 各 store hooks（渐进迁移入口：新代码可直接消费） ──
export {
  useMessageNotificationStore,
  useMessageConversationStore,
  useMessageContactStore,
  useMessageSettingsStore,
};

// ── 跨 store 组合视图（原 useMessages 单例语义：任一消息状态变化即重渲染） ──

/** 组合四 store 的全量快照（形状 = 原 MessageState 单例；仅组合视图与持久化注册表使用） */
function composeState(
  n = useMessageNotificationStore.getState(),
  c = useMessageConversationStore.getState(),
  t = useMessageContactStore.getState(),
  g = useMessageSettingsStore.getState(),
): MessageState {
  return {
    replyMentions: n.replyMentions,
    likeGroups: n.likeGroups,
    followers: n.followers,
    officialMessages: n.officialMessages,
    conversations: c.conversations,
    messages: c.messages,
    contacts: t.contacts,
    messageSettings: g.messageSettings,
    interactionSettings: g.interactionSettings,
    blacklist: t.blacklist,
  };
}

/** 组合订阅：任一 store 变化即触发 listener（对齐原单例「任一 update 全员通知」语义） */
function subscribeAll(listener: () => void): () => void {
  const unsubs = [
    useMessageNotificationStore.subscribe(listener),
    useMessageConversationStore.subscribe(listener),
    useMessageContactStore.subscribe(listener),
    useMessageSettingsStore.subscribe(listener),
  ];
  return () => unsubs.forEach((u) => u());
}

export function subscribeMessages(listener: () => void): () => void {
  return subscribeAll(listener);
}

export function getMessagesSnapshot(): MessageState {
  return composeState();
}

// ── 未读汇总（对齐 Flutter UnreadSummary） ──

export function unreadSummaryOf(s: MessageState = getMessagesSnapshot()): UnreadSummary {
  return {
    replyAndMention: s.replyMentions.filter((i) => !i.isRead).length,
    like: s.likeGroups.filter((i) => !i.isRead).length,
    follow: s.followers.filter((i) => !i.isRead).length,
    official: s.officialMessages.filter((i) => !i.isRead).length,
    conversation: s.conversations.reduce((acc, c) => acc + c.unreadCount, 0),
  };
}

// ── React Hooks（Zustand 订阅；无 selector = 全量订阅，与原单例重渲染范围一致） ──

export function useMessages(): MessageState {
  const n = useMessageNotificationStore();
  const c = useMessageConversationStore();
  const t = useMessageContactStore();
  const g = useMessageSettingsStore();
  return composeState(n, c, t, g);
}

/** 未读汇总 hook（消息中心角标用） */
export function useUnreadSummary(): UnreadSummary {
  const s = useMessages();
  return unreadSummaryOf(s);
}

// ── 通知操作（messageNotificationStore 透传；zustand action 引用稳定，经 getState 调用） ──

/** 按类型标记已读（reply / mention / like / follow），对齐 Flutter markNotificationsReadByType；登录态同步服务端 */
export const markNotificationsReadByType = (type: 'reply' | 'mention' | 'like' | 'follow') =>
  useMessageNotificationStore.getState().markNotificationsReadByType(type);

/** 标记单条通知已读（按 id；登录态同步服务端数字 id） */
export const markNotificationRead = (id: string) =>
  useMessageNotificationStore.getState().markNotificationRead(id);

/** 标记所有互动通知已读（对齐 Flutter markAllNotificationsRead；登录态同步服务端） */
export const markAllNotificationsRead = () =>
  useMessageNotificationStore.getState().markAllNotificationsRead();

/** 回关后的本地乐观置位（真值仍以服务端 is_mutual 为准，刷新后由 syncServerNotifications 覆盖；
 *  关注调用本身见 NewFollowersPage.onFollowBack → socialApi.followUser） */
export const setFollowerMutual = (notificationId: string, isMutual: boolean) =>
  useMessageNotificationStore.getState().setFollowerMutual(notificationId, isMutual);

/** C6/S11：登录态同步服务端互动通知第 1 页；未登录保留本地种子 */
export const syncServerNotifications = () =>
  useMessageNotificationStore.getState().syncServerNotifications();

/** 加载下一页通知（S11 距底预加载入口；幂等去重；失败置 error 供页脚展示重试） */
export const loadMoreNotifications = (kind: NotifyListKind) =>
  useMessageNotificationStore.getState().loadMoreNotifications(kind);

/** 官方消息全部已读（C6：登录态服务端批量端点一次标记；未登录本地） */
export const markAllOfficialMessagesRead = () =>
  useMessageNotificationStore.getState().markAllOfficialMessagesRead();

/** 官方消息单条已读（C6：登录态同步服务端；未登录本地） */
export const markOfficialMessageRead = (id: string) =>
  useMessageNotificationStore.getState().markOfficialMessageRead(id);

/** C6：登录态同步服务端官方消息（管理端发布数据源），未登录保留本地种子 */
export const syncServerOfficialMessages = () =>
  useMessageNotificationStore.getState().syncServerOfficialMessages();

/** 加载下一页官方消息（游标追加 + id 去重） */
export const loadMoreOfficialMessages = () =>
  useMessageNotificationStore.getState().loadMoreOfficialMessages();

// ── 互动通知分页订阅（S11：Zustand 订阅包装，签名与原单例一致；
//    notifyPaging 对象仅在分页补丁时换引用，无关更新经 Object.is 短路不触发重渲染） ──

/** 分页状态订阅（useSyncExternalStore；子页 footer hasMore/加载态） */
export function subscribeNotifyPaging(listener: () => void): () => void {
  return useMessageNotificationStore.subscribe(listener);
}

export function getNotifyPagingSnapshot(): Record<NotifyListKind, NotifyPagingState> {
  return useMessageNotificationStore.getState().notifyPaging;
}

// ── 官方消息分页订阅（会话AR：同上包装） ──

/** 分页状态订阅（useSyncExternalStore；页脚 footer hasMore/加载态） */
export function subscribeOfficialPaging(listener: () => void): () => void {
  return useMessageNotificationStore.subscribe(listener);
}

export function getOfficialPagingSnapshot(): OfficialPagingState {
  return useMessageNotificationStore.getState().officialPaging;
}

// ── 私信会话 + 消息操作（messageConversationStore 透传） ──

/** 发起私信（本地查找或创建会话；对方在本地黑名单时返回 null） */
export const startConversation = (peerAccountId: string, peerNickname?: string) =>
  useMessageConversationStore.getState().startConversation(peerAccountId, peerNickname);

/** 发起会话：登录态 POST /social/messages 创建/获取会话；'blocked' = 服务端 403 拉黑拦截；null = 其他失败 */
export const startServerConversation = (peerAccountId: string) =>
  useMessageConversationStore.getState().startServerConversation(peerAccountId);

/** 置顶/取消置顶会话（S6 乐观更新 + 登录态同步服务端，失败回退返回 false） */
export const toggleConversationPin = (conversationId: string, pinned: boolean) =>
  useMessageConversationStore.getState().toggleConversationPin(conversationId, pinned);

/** 删除会话（S6 乐观移除 + 登录态同步服务端，失败回退返回 false） */
export const deleteConversation = (conversationId: string) =>
  useMessageConversationStore.getState().deleteConversation(conversationId);

/** 发送私信：登录态走服务端 V2 端点 / 未登录本地乐观追加；'blocked' = 403 拉黑；null = 失败 */
export const sendPrivateMessage = (conversationId: string, content: string) =>
  useMessageConversationStore.getState().sendPrivateMessage(conversationId, content);

/** 撤回消息（S6：乐观置为已撤回 + 登录态同步服务端，失败回退） */
export const recallPrivateMessage = (conversationId: string, messageId: string) =>
  useMessageConversationStore.getState().recallPrivateMessage(conversationId, messageId);

/** 进入会话标记已读（S6：本地清零 + 登录态上报服务端） */
export const markConversationRead = (conversationId: string) =>
  useMessageConversationStore.getState().markConversationRead(conversationId);

/** 拉取服务端会话列表第 1 页（S6：置顶/未读服务端权威；重置翻页游标） */
export const loadServerConversations = () =>
  useMessageConversationStore.getState().loadServerConversations();

/** 加载更早会话（距底预加载入口；尾部追加 + 幂等去重） */
export const loadOlderServerConversations = () =>
  useMessageConversationStore.getState().loadOlderServerConversations();

/** 拉取会话消息第 1 页（登录态；返回 hasMore / 未登录 null） */
export const loadServerMessages = (conversationId: string) =>
  useMessageConversationStore.getState().loadServerMessages(conversationId);

/** 加载更早历史消息（S7 到顶预加载；返回 null = 未发起） */
export const loadOlderServerMessages = (conversationId: string) =>
  useMessageConversationStore.getState().loadOlderServerMessages(conversationId);

/** WS 实时消息追加（C6）：写消息 + 更新会话摘要（未读 +1 / 排序） */
export const appendServerMessage = (e: {
  conversationId: string;
  messageId: string;
  senderId: string;
  senderName: string;
  content: string;
  createdAt: string;
}) => useMessageConversationStore.getState().appendServerMessage(e);

// ── 会话列表翻页订阅（检查表#7：Zustand 订阅包装，签名与原单例一致） ──

/** 会话翻页状态订阅（useSyncExternalStore；列表 footer 加载态/无更多） */
export function subscribeConversationPaging(listener: () => void): () => void {
  return useMessageConversationStore.subscribe(listener);
}

export function getConversationPagingSnapshot(): ConversationPagingState {
  return useMessageConversationStore.getState().conversationPaging;
}

// ── 消息设置操作（messageSettingsStore 透传） ──

/** 更新消息提醒偏好。返回 false = 服务端同步失败（已回滚）；未登录返回 true（仅本地态） */
export const updateMessageSettings = (patch: Partial<MessageSettings>) =>
  useMessageSettingsStore.getState().updateMessageSettings(patch);

/** 拉取服务端消息设置覆盖本地（登录态）。失败保留本地 */
export const syncServerMessageSettings = () =>
  useMessageSettingsStore.getState().syncServerMessageSettings();

// ── 防骚扰设置操作（messageSettingsStore 透传） ──

/** 更新防骚扰设置。返回 false = 服务端同步失败（已回滚）；未登录返回 true（仅本地态） */
export const updateInteractionSettings = (patch: Partial<InteractionSettings>) =>
  useMessageSettingsStore.getState().updateInteractionSettings(patch);

/** 拉取服务端防骚扰设置覆盖本地（登录态）。失败保留本地 */
export const syncServerInteractionSettings = () =>
  useMessageSettingsStore.getState().syncServerInteractionSettings();

// ── 黑名单操作（messageContactStore 透传） ──

/** 解除拉黑 */
export const unblockUser = (blockedAccountId: string) =>
  useMessageContactStore.getState().unblockUser(blockedAccountId);

/** 本地加入黑名单（W-M0-1，幂等） */
export const addBlacklistLocal = (blockedAccountId: string) =>
  useMessageContactStore.getState().addBlacklistLocal(blockedAccountId);

/** 本地黑名单命中判断（W-M0-2：未登录私信链路拦截；登录态由服务端 403 兜底） */
export const isBlacklisted = (accountId: string) =>
  useMessageContactStore.getState().isBlacklisted(accountId);

// ── 屏蔽词操作（messageSettingsStore 透传；复用 updateMessageSettings 乐观回滚链路） ──
export { addBlockWord, removeBlockWord } from '../stores/messageSettingsStore';

// ── 两套 ID 空间判定与时间工具（messageShared 透传） ──
export {
  isOwnSenderId,
  formatDateTime,
  formatDate,
  formatConversationTime,
  formatMessageTime,
};
