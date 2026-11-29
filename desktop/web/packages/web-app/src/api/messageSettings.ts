/**
 * 消息设置 / 防骚扰设置 API 封装（S9 · 对齐 Flutter 契约 message_api_client.dart:24-28）
 *
 * 服务端契约（core/battle-server/src/routes/message_settings.rs + models/user_settings.rs）：
 * - GET /social/message-settings     → MessageSettingsRow（服务端懒创建默认行）
 * - PUT /social/message-settings     ← 全量回传（缺失字段回落默认值），返回更新后行
 * - GET /social/interaction-settings → InteractionSettingsRow（懒创建默认行）
 * - PUT /social/interaction-settings ← 全量回传，返回更新后行
 *
 * wire 值映射（对齐 Flutter message_settings_data.dart / interaction_settings_data.dart）：
 * - NotifyScope：all/following/none 直传
 * - FollowerNotifyScope：本地 receive/never ↔ wire on/off
 * - blockWords：本地 string[] ↔ wire 逗号分隔 string（Flutter blockWords.join(',')）
 * - AudienceScope：all/following/mutual/none 直传（one_click_audience 仅 following/mutual）
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）
 */
import client from './client';
import type { MessageSettings, InteractionSettings } from '../data/messageStore';

/** 服务端 MessageSettingsRow（snake_case，含 account_id/updated_at 只读字段） */
interface MessageSettingsRow {
  account_id: string;
  reply_mention_notify: string;
  like_notify: string;
  follower_notify: string;
  official_notify: boolean;
  stranger_msg_notify: boolean;
  badge_alert: boolean;
  smart_filter: boolean;
  block_words: string;
  updated_at: string;
}

/** 服务端 InteractionSettingsRow */
interface InteractionSettingsRow {
  account_id: string;
  who_can_comment: string;
  who_can_message: string;
  one_click_anti_harassment: boolean;
  one_click_expires_at: string | null;
  one_click_audience: string;
  updated_at: string;
}

/** wire follower_notify ↔ 本地 FollowerNotifyScope（receive↔on / never↔off） */
function followerNotifyFromWire(value: string | undefined): MessageSettings['followerNotify'] {
  return value === 'off' ? 'never' : 'receive';
}

function followerNotifyToWire(value: MessageSettings['followerNotify']): string {
  return value === 'never' ? 'off' : 'on';
}

/** wire block_words（逗号分隔字符串）→ 本地 string[]（对齐 Flutter fromJson 解析） */
function blockWordsFromWire(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((w) => w.trim())
    .filter((w) => w.length > 0);
}

/** GET /social/message-settings → 本地 MessageSettings 结构 */
export async function fetchMessageSettings(): Promise<MessageSettings> {
  const { data } = await client.get<MessageSettingsRow>('/social/message-settings');
  return {
    replyMentionNotify: (data.reply_mention_notify as MessageSettings['replyMentionNotify']) || 'all',
    likeNotify: (data.like_notify as MessageSettings['likeNotify']) || 'all',
    followerNotify: followerNotifyFromWire(data.follower_notify),
    officialNotify: data.official_notify,
    strangerMsgNotify: data.stranger_msg_notify,
    badgeAlert: data.badge_alert,
    smartFilter: data.smart_filter,
    blockWords: blockWordsFromWire(data.block_words),
  };
}

/** PUT /social/message-settings（全量回传，对齐 Flutter MessageSettings.toJson） */
export async function pushMessageSettings(settings: MessageSettings): Promise<void> {
  await client.put('/social/message-settings', {
    reply_mention_notify: settings.replyMentionNotify,
    like_notify: settings.likeNotify,
    follower_notify: followerNotifyToWire(settings.followerNotify),
    official_notify: settings.officialNotify,
    stranger_msg_notify: settings.strangerMsgNotify,
    badge_alert: settings.badgeAlert,
    smart_filter: settings.smartFilter,
    block_words: settings.blockWords.join(','),
  });
}

/** GET /social/interaction-settings → 本地 InteractionSettings 结构 */
export async function fetchInteractionSettings(): Promise<InteractionSettings> {
  const { data } = await client.get<InteractionSettingsRow>('/social/interaction-settings');
  return {
    whoCanComment: (data.who_can_comment as InteractionSettings['whoCanComment']) || 'all',
    whoCanMessage: (data.who_can_message as InteractionSettings['whoCanMessage']) || 'all',
    oneClickAntiHarassment: data.one_click_anti_harassment,
    oneClickExpiresAt: data.one_click_expires_at,
    oneClickAudience: data.one_click_audience === 'mutual' ? 'mutual' : 'following',
  };
}

/** PUT /social/interaction-settings（全量回传，对齐 Flutter InteractionSettings.toJson） */
export async function pushInteractionSettings(settings: InteractionSettings): Promise<void> {
  await client.put('/social/interaction-settings', {
    who_can_comment: settings.whoCanComment,
    who_can_message: settings.whoCanMessage,
    one_click_anti_harassment: settings.oneClickAntiHarassment,
    one_click_expires_at: settings.oneClickExpiresAt,
    one_click_audience: settings.oneClickAudience,
  });
}
