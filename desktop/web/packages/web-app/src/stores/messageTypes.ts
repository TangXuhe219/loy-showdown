/**
 * 消息域共享类型与常量（ADR-047 O-8 · messageStore 拆分的叶子模块）
 *
 * 本文件只放「纯类型 + 标签映射常量」，不依赖任何 store / IO，供四个 message 系
 * Zustand store（messageNotificationStore / messageConversationStore /
 * messageContactStore / messageSettingsStore）与 data/messageStore 兼容门面共同引用。
 * 类型定义与字段语义自原 data/messageStore.ts 原样平移（对齐 Flutter
 * models/notification_data.dart / conversation_data.dart 等，逐字段不变）。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-016（类型单一出处，四个 store 共享不复制）
 */

/** 通知源类型（对齐 Flutter NotificationSourceType） */
export type SourceType = 'team' | 'pet_build' | 'article' | 'comment' | 'user';

/** 源类型 → i18n 键（消费点 t() 取标签；复用既有 source_type_* 键） */
export const SOURCE_TYPE_LABEL: Record<SourceType, string> = {
  team: 'source_type_lineup',
  pet_build: 'source_type_pet_build',
  article: 'source_type_article',
  comment: 'source_type_comment',
  user: 'source_type_user',
};

/** 回复与@通知项 */
export interface ReplyMentionItem {
  id: string;
  /** reply=回复 / mention=@我（筛选「仅@我」依据） */
  type: 'reply' | 'mention';
  senderId: string;
  senderName: string;
  senderAvatarUrl: string | null;
  contentPreview: string;
  sourceType: SourceType;
  sourceId: string;
  sourceTitle: string;
  sourceContentPreview: string;
  /** 关联评论 ID（服务端 extra_json.comment_id，对齐 Flutter ReplyMentionItem；用于详情页评论定位） */
  commentId: string | null;
  createdAt: string;
  isRead: boolean;
}

/** 收到喜欢聚合分组（12 小时桶聚合，对齐 Flutter LikeGroupItem） */
export interface LikeGroupItem {
  sourceType: SourceType;
  sourceId: string;
  sourceTitle: string;
  likeCount: number;
  representativeUsers: { accountId: string; nickname: string; avatarUrl: string | null }[];
  latestCreatedAt: string;
  isRead: boolean;
}

/** 新增粉丝通知项 */
export interface FollowerItem {
  notificationId: string;
  followerId: string;
  followerName: string;
  followerAvatarUrl: string | null;
  createdAt: string;
  isRead: boolean;
  isMutual: boolean;
}

/** 官方消息（id 为服务端 UUID 字符串） */
export interface OfficialMessage {
  id: string;
  /** 目前仅 system（对齐 Flutter MessageType） */
  type: 'system';
  title: string;
  content: string;
  createdAt: string;
  isRead: boolean;
  /** 币附件（2026-10-13 管理端补偿发放）：null=普通消息；有值未领取时卡片显示「领取」按钮。 */
  coinGrantAmount: number | null;
  /** 领取时间（null=未领取；领取后按钮转已领取态）。 */
  coinClaimedAt: string | null;
  /** ADR-523：结构化跳转关联（可空；旧持久化数据缺省视为 null）。 */
  linkType?: string | null;
  linkId?: string | null;
}

/** 私信会话（对齐 Flutter Conversation 摘要字段；id 为服务端 UUID 字符串，C6 接入后） */
export interface Conversation {
  id: string;
  peerAccountId: string;
  peerNickname: string;
  peerAvatarUrl: string | null;
  lastMessagePreview: string;
  lastMessageAt: string;
  unreadCount: number;
  isPinned: boolean;
  isLastMessageFromMe: boolean;
}

/** 单条私信消息（id/conversationId 为服务端 UUID 字符串，C6 接入后） */
export interface PrivateMessage {
  id: string;
  conversationId: string;
  /** 发送者账号 ID（当前用户 = 'me' 语义，由页面对比） */
  senderId: string;
  content: string;
  createdAt: string;
  isRecalled: boolean;
}

/** 通讯录联系人 */
export interface ContactItem {
  accountId: string;
  username: string;
  avatarUrl: string | null;
  followedAt: string;
}

/** 通知范围（3 档，对齐 Flutter NotifyScope；值→i18n 键 msg_scope_*） */
export type NotifyScope = 'all' | 'following' | 'none';
export const NOTIFY_SCOPE_LABEL: Record<NotifyScope, string> = {
  all: 'msg_scope_all',
  following: 'msg_scope_following',
  none: 'msg_scope_none',
};

/** 新增粉丝提醒（2 档，对齐 Flutter FollowerNotifyScope；值→i18n 键 msg_follower_*） */
export type FollowerNotifyScope = 'receive' | 'never';
export const FOLLOWER_NOTIFY_LABEL: Record<FollowerNotifyScope, string> = {
  receive: 'msg_follower_receive',
  never: 'msg_follower_never',
};

/** 消息提醒设置（对齐 Flutter MessageSettings） */
export interface MessageSettings {
  replyMentionNotify: NotifyScope;
  likeNotify: NotifyScope;
  followerNotify: FollowerNotifyScope;
  officialNotify: boolean;
  strangerMsgNotify: boolean;
  badgeAlert: boolean;
  smartFilter: boolean;
  blockWords: string[];
}

/** 互动人群范围（4 档，对齐 Flutter AudienceScope；值→i18n 键 msg_audience_*） */
export type AudienceScope = 'all' | 'following' | 'mutual' | 'none';
export const AUDIENCE_SCOPE_LABEL: Record<AudienceScope, string> = {
  all: 'msg_audience_all',
  following: 'msg_audience_following',
  mutual: 'msg_audience_mutual',
  none: 'msg_audience_none',
};

/** 防骚扰设置（对齐 Flutter InteractionSettings） */
export interface InteractionSettings {
  oneClickAntiHarassment: boolean;
  /** ISO 8601；year>=9000 视为永久 */
  oneClickExpiresAt: string | null;
  /** 一键防骚扰仅 following/mutual 两档 */
  oneClickAudience: 'following' | 'mutual';
  whoCanComment: AudienceScope;
  whoCanMessage: AudienceScope;
}

/** 黑名单项 */
export interface BlacklistItem {
  blockedAccountId: string;
  createdAt: string;
}

/** 本地会话语义下的「我」：未登录种子数据与未登录发送的 senderId 固定为 'me'
 * （登录态服务端消息的 senderId 是真实账号 ID，见 messageShared.isOwnSenderId） */
export const ME = 'me';

/** 未读汇总（对齐 Flutter UnreadSummary） */
export interface UnreadSummary {
  replyAndMention: number;
  like: number;
  follow: number;
  official: number;
  conversation: number;
}

/** 可分页通知列表类别（回复与@ / 收到喜欢 / 新增粉丝） */
export type NotifyListKind = 'reply' | 'like' | 'follow';

export interface NotifyPagingState {
  page: number;
  hasMore: boolean;
  loading: boolean;
  /** 上一页加载失败（页脚错误+重试展示；文案由页面层 i18n） */
  error: boolean;
}

export interface OfficialPagingState {
  page: number;
  hasMore: boolean;
  loading: boolean;
  /** 上一页加载失败（页脚错误+重试展示；文案由页面层 i18n） */
  error: boolean;
}

/** 会话列表分页游标。
 * error 对齐 NotifyPagingState：上一页加载失败（页脚错误+重试展示；文案由页面层 i18n）。
 * loadError（BP·G3-1）：第 1 页加载失败——登录态服务端抖动不再误显「暂无消息」，
 * 页面层展示错误视图+重试（对齐 conversation_list_page.dart _ErrorView；文案由页面层 i18n）。 */
export interface ConversationPagingState {
  page: number;
  hasMore: boolean;
  loading: boolean;
  error: boolean;
  loadError: boolean;
}

/** 消息域全量状态形状（原 messageStore 单例的顶层键集合，持久化以此为单位分片）。
 * 原文件未导出该接口；现仅作持久化分片注册的键类型，运行时状态分属四个 store。 */
export interface MessageState {
  replyMentions: ReplyMentionItem[];
  likeGroups: LikeGroupItem[];
  followers: FollowerItem[];
  officialMessages: OfficialMessage[];
  conversations: Conversation[];
  messages: Record<string, PrivateMessage[]>;
  contacts: ContactItem[];
  messageSettings: MessageSettings;
  interactionSettings: InteractionSettings;
  blacklist: BlacklistItem[];
}
