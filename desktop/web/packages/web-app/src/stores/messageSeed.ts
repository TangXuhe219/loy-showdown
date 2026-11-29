/**
 * 消息域种子数据（ADR-047 O-8 · 自原 data/messageStore.ts seedState 原样平移）
 *
 * 当前实际实现效果：四个 message 系 store 初始化时各自调用 seedMessageState() 取本店切片；
 * 结果记忆化——首次调用固定一个 `now`，全部时间戳共享同一基准（与原单例模块加载时
 * seedState() 只算一次 now 的行为逐位一致），且各切片初始对象与原实现同引用同形状。
 * 演示用种子（服务端 API 未接入时未登录展示；登录态由 sync* 函数以服务端数据覆盖）。
 *
 * ✅ 符合 L1-016（种子数据单一出处，四个 store 共享不复制）
 */
import type { MessageState } from './messageTypes';
import { ME } from './messageTypes';

let cached: MessageState | null = null;

/** 全量种子（记忆化；首次调用固化时间基准 now） */
export function seedMessageState(): MessageState {
  if (cached) return cached;
  const now = Date.now();
  const iso = (offsetMin: number) => new Date(now - offsetMin * 60_000).toISOString();
  cached = {
    replyMentions: [
      {
        id: 'r1',
        type: 'mention',
        senderId: 'u2',
        senderName: '迪莫爱好者',
        senderAvatarUrl: null,
        contentPreview: '@你 这套阵容的迪莫带「聚能」是不是更好？',
        sourceType: 'team',
        sourceId: 't1',
        sourceTitle: '快速进攻队',
        sourceContentPreview: '迪莫 · 圣光形态',
        commentId: null,
        createdAt: iso(20),
        isRead: false,
      },
      {
        id: 'r2',
        type: 'reply',
        senderId: 'u3',
        senderName: '水系之王',
        senderAvatarUrl: null,
        contentPreview: '回复了你：草系被克制，建议换水王',
        sourceType: 'article',
        sourceId: 'a1',
        sourceTitle: '新手阵容推荐',
        sourceContentPreview: '回复：这套阵容前期很好用',
        commentId: null,
        createdAt: iso(240),
        isRead: false,
      },
      {
        id: 'r3',
        type: 'mention',
        senderId: 'u4',
        senderName: '草系萌新',
        senderAvatarUrl: null,
        contentPreview: '@你 求教血脉怎么选',
        sourceType: 'pet_build',
        sourceId: 'b1',
        sourceTitle: '迪莫精灵配置',
        sourceContentPreview: '圣光迪莫 · 推荐养成',
        commentId: null,
        createdAt: iso(1500),
        isRead: true,
      },
    ],
    likeGroups: [
      {
        sourceType: 'team',
        sourceId: 't1',
        sourceTitle: '快速进攻队',
        likeCount: 3,
        representativeUsers: [
          { accountId: 'u2', nickname: '迪莫爱好者', avatarUrl: null },
          { accountId: 'u5', nickname: '普通玩家', avatarUrl: null },
          { accountId: 'u6', nickname: '洛克攻略组', avatarUrl: null },
        ],
        latestCreatedAt: iso(45),
        isRead: false,
      },
      {
        sourceType: 'article',
        sourceId: 'a2',
        sourceTitle: '三系配队思路详解',
        likeCount: 1,
        representativeUsers: [{ accountId: 'u7', nickname: '对战大师', avatarUrl: null }],
        latestCreatedAt: iso(800),
        isRead: false,
      },
    ],
    followers: [
      {
        notificationId: 'f1',
        followerId: 'u2',
        followerName: '迪莫爱好者',
        followerAvatarUrl: null,
        createdAt: iso(30),
        isRead: false,
        isMutual: false,
      },
      {
        notificationId: 'f2',
        followerId: 'u5',
        followerName: '普通玩家',
        followerAvatarUrl: null,
        createdAt: iso(600),
        isRead: false,
        isMutual: true,
      },
    ],
    officialMessages: [
      {
        id: 'o1',
        type: 'system',
        title: '欢迎使用洛奕对战平台',
        content:
          '欢迎加入洛奕对战！你可以在这里组建队伍、体验左右互搏与 AI 对战。\n更多功能正在开发中，敬请期待。',
        createdAt: iso(60 * 24 * 2),
        isRead: true,
        coinGrantAmount: null,
        coinClaimedAt: null,
      },
      {
        id: 'o2',
        type: 'system',
        title: '赛季即将结算',
        content:
          '本赛季排行榜即将结算，请及时完成对局。结算后将对排名靠前的玩家发放奖励，祝大家好运！',
        createdAt: iso(60 * 24 * 5),
        isRead: false,
        coinGrantAmount: null,
        coinClaimedAt: null,
      },
    ],
    conversations: [
      {
        id: 'c1',
        peerAccountId: 'u2',
        peerNickname: '迪莫爱好者',
        peerAvatarUrl: null,
        lastMessagePreview: '这把怎么打？',
        lastMessageAt: iso(10),
        unreadCount: 2,
        isPinned: true,
        isLastMessageFromMe: false,
      },
      {
        id: 'c2',
        peerAccountId: 'u3',
        peerNickname: '水系之王',
        peerAvatarUrl: null,
        lastMessagePreview: '周末来一局',
        lastMessageAt: iso(60 * 26),
        unreadCount: 0,
        isPinned: false,
        isLastMessageFromMe: false,
      },
    ],
    messages: {
      c1: [
        { id: 'm101', conversationId: 'c1', senderId: 'u2', content: '嗨，你的快速进攻队最近战绩如何？', createdAt: iso(120), isRecalled: false },
        { id: 'm102', conversationId: 'c1', senderId: ME, content: '还不错，胜率六成左右', createdAt: iso(115), isRecalled: false },
        { id: 'm103', conversationId: 'c1', senderId: 'u2', content: '要不要切磋一把？', createdAt: iso(30), isRecalled: false },
        { id: 'm104', conversationId: 'c1', senderId: 'u2', content: '这把怎么打？', createdAt: iso(10), isRecalled: false },
      ],
      c2: [
        { id: 'm201', conversationId: 'c2', senderId: 'u3', content: '好久不见，最近有新阵容吗', createdAt: iso(60 * 30), isRecalled: false },
        { id: 'm202', conversationId: 'c2', senderId: ME, content: '在研究草系队伍', createdAt: iso(60 * 29), isRecalled: false },
        { id: 'm203', conversationId: 'c2', senderId: 'u3', content: '周末来一局', createdAt: iso(60 * 26), isRecalled: false },
      ],
    },
    contacts: [
      { accountId: 'u2', username: '迪莫爱好者', avatarUrl: null, followedAt: iso(60 * 24 * 10) },
      { accountId: 'u3', username: '水系之王', avatarUrl: null, followedAt: iso(60 * 24 * 8) },
      { accountId: 'u5', username: '普通玩家', avatarUrl: null, followedAt: iso(60 * 24 * 5) },
      { accountId: 'u6', username: '洛克攻略组', avatarUrl: null, followedAt: iso(60 * 24 * 3) },
    ],
    messageSettings: {
      replyMentionNotify: 'all',
      likeNotify: 'all',
      followerNotify: 'receive',
      officialNotify: true,
      strangerMsgNotify: false,
      badgeAlert: true,
      smartFilter: false,
      blockWords: ['广告', '加群'],
    },
    interactionSettings: {
      oneClickAntiHarassment: false,
      oneClickExpiresAt: null,
      oneClickAudience: 'following',
      whoCanComment: 'all',
      whoCanMessage: 'all',
    },
    blacklist: [
      { blockedAccountId: 'u99', createdAt: iso(60 * 24 * 4) },
    ],
  };
  return cached;
}
