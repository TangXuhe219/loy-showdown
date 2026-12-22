/**
 * 私信消息 API 封装（C6 消息系统服务端接入）
 *
 * 服务端契约（core/battle-server/src/routes/messages.rs + models/message.rs）：
 * - GET /messages/conversations → Conversation[]（id=UUID、other_user_id/name、last_message、unread_count）
 * - GET /messages?conversation_id= → Message[]（id、conversation_id、sender_id、content、created_at、is_read）
 * - 发送走 V2：POST /social/messages/{cid}/messages（见文件尾 /social/messages 契约区）
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）、L1-005（UI 经 store 调用）
 */
import client from './client';

/** 会话摘要（对齐服务端 Conversation） */
export interface ServerConversation {
  id: string;
  other_user_id: string;
  other_username: string;
  other_avatar_url: string | null;
  last_message: string | null;
  last_message_at: string | null;
  unread_count: number;
  is_online: boolean;
}

/** 消息条目（对齐服务端 Message） */
export interface ServerMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  created_at: string;
  is_read: boolean;
}

/** 拉取会话列表 */
export async function listConversations(): Promise<ServerConversation[]> {
  const { data } = await client.get<ServerConversation[]>('/messages/conversations');
  return data;
}

/** 拉取某会话历史消息（当前服务端全量返回，page 保留契约） */
export async function getMessageHistory(conversationId: string): Promise<ServerMessage[]> {
  const { data } = await client.get<ServerMessage[]>('/messages', {
    params: { conversation_id: conversationId },
  });
  return data;
}

/** 发送会话消息（BS-P2：V2 端点 POST /social/messages/{cid}/messages，body {content}；201 → {message}）。
 * 替代 legacy POST /messages/send（后者只更 last 不带 sender，快照拉回后列表丢「我:」前缀；
 * V2 走 update_conversation_snapshot 全量快照）。错误契约（Rust routes/private_messages.rs send_message）：
 * 400 = 内容为空/超 5000 字；403 = 双向拉黑拦截（裸状态码无 body）。 */
export async function sendConversationMessageApi(conversationId: string, content: string): Promise<MessageV2> {
  const { data } = await client.post<{ message: MessageV2 }>(`/social/messages/${conversationId}/messages`, {
    content,
  });
  return data.message;
}

/** 官方消息（对齐服务端 OfficialMessage） */
export interface ServerOfficialMessage {
  id: string;
  title: string;
  content: string;
  category: string;
  is_read: boolean;
  created_at: string;
  /** 币附件（2026-10-13 管理端补偿发放）：可空字段，null/缺省=普通消息。 */
  coin_grant_amount?: number | null;
  coin_claimed_at?: string | null;
  /** ADR-523：结构化跳转关联（可空；当前 link_type='feedback' + link_id=反馈 id）。 */
  link_type?: string | null;
  link_id?: string | null;
}

/** 领取消息币附件结果。 */
export interface ClaimCoinResult {
  amount: number;
  balance: number;
}

/** 拉取官方消息列表（管理端发布的数据源；分页契约 GET /messages?page=&page_size=，服务端默认 20/页） */
export async function listOfficialMessages(page = 1, pageSize = 20): Promise<ServerOfficialMessage[]> {
  const { data } = await client.get<ServerOfficialMessage[]>('/messages/official', {
    params: { page, page_size: pageSize },
  });
  return data;
}

/** 标记单条官方消息已读 */
export async function markOfficialMessageRead(id: string): Promise<void> {
  await client.post(`/messages/official/${id}/read`);
}

/** 领取消息币附件（2026-10-13 补偿发放；409=已领取、400=无附件、404=非本人——
 * 409 视作已领取成功幂等处理，其余抛错由调用方提示）。 */
export async function claimOfficialMessageCoin(id: string): Promise<ClaimCoinResult> {
  const { data } = await client.post<ClaimCoinResult>(`/messages/official/${id}/claim`);
  return data;
}

/** 批量标记全部官方消息已读（POST /messages/official/read-all，幂等；对齐 Flutter markAllOfficialMessagesRead，
 * 服务端 SQL 按 recipient_id 限本人。注意路径以本仓服务端 messages.rs:323 为准，非参考端注释的 /messages/read-all） */
export async function markAllOfficialMessagesReadApi(): Promise<void> {
  await client.post('/messages/official/read-all');
}

// ── 私信服务端化（S6 · 对齐 Flutter 契约 message_api_client.dart:29-38，/social/messages/* 端点族） ──
// 注：/messages/* 与 /social/messages/* 共用同一张 conversations/messages 表（store.insert_conversation 同源），
// 会话 ID（UUID 字符串）两族通用。

/** 会话条目（对齐服务端 ConversationV2，/social/messages 契约） */
export interface ConversationV2 {
  id: string;
  participant_a_id: string;
  participant_b_id: string;
  last_message_preview: string | null;
  last_message_sender_id: string | null;
  last_message_at: string | null;
  unread_count_a: number;
  unread_count_b: number;
  pinned_a: boolean;
  pinned_b: boolean;
  deleted_a: boolean;
  deleted_b: boolean;
  created_at: string;
  updated_at: string | null;
  peer_account_id: string | null;
  peer_nickname: string | null;
  peer_avatar_url: string | null;
}

/** 会话消息条目（对齐服务端 MessageV2，含撤回标记） */
export interface MessageV2 {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  message_type: string;
  is_recalled: boolean;
  recalled_at: string | null;
  created_at: string;
}

/** 拉取会话列表（GET /social/messages，置顶优先 + 最后消息倒序；服务端分页上限 100） */
export async function listConversationsV2(page = 1, pageSize = 100): Promise<ConversationV2[]> {
  const { data } = await client.get<{ conversations: ConversationV2[]; page: number; page_size: number }>(
    '/social/messages',
    { params: { page, page_size: pageSize } },
  );
  return data.conversations ?? [];
}

/** 创建/获取会话（POST /social/messages，body {peerAccountId}；201 → {conversation}）。
 * 对齐 Flutter message_api_client.startConversation；错误契约（Rust routes/private_messages.rs）：
 * 400 = 参数缺失/指向自己；403 = 双向拉黑拦截（裸状态码无 body）；其余按网络错误处理。 */
export async function startConversationApi(peerAccountId: string): Promise<ConversationV2> {
  const { data } = await client.post<{ conversation: ConversationV2 }>('/social/messages', {
    peerAccountId,
  });
  return data.conversation;
}

/** 拉取会话消息列表（GET /social/messages/{cid}/messages，服务端 DESC 最新在前，客户端反转；上限 100） */
export async function listConversationMessagesV2(
  conversationId: string,
  page = 1,
  pageSize = 20,
): Promise<MessageV2[]> {
  const { data } = await client.get<{ messages: MessageV2[] } | MessageV2[]>(
    `/social/messages/${conversationId}/messages`,
    { params: { page, page_size: pageSize } },
  );
  // 服务端兼容两种响应：包装对象 {messages:[...]} 或裸数组 [...]
  return Array.isArray(data) ? data : (data.messages ?? []);
}

/** 标记会话已读（POST /social/messages/{cid}/read，幂等） */
export async function markConversationReadApi(conversationId: string): Promise<void> {
  await client.post(`/social/messages/${conversationId}/read`);
}

/** 切换会话置顶（POST /social/messages/{cid}/pin，body {pinned}） */
export async function pinConversationApi(conversationId: string, pinned: boolean): Promise<void> {
  await client.post(`/social/messages/${conversationId}/pin`, { pinned });
}

/** 软删除会话（DELETE /social/messages/{cid}，仅删除当前用户视角；204） */
export async function deleteConversationApi(conversationId: string): Promise<void> {
  await client.delete(`/social/messages/${conversationId}`);
}

/** 撤回消息（POST /social/messages/messages/{mid}/recall，2 分钟内且仅发送者；400 超时 / 403 非发送者） */
export async function recallMessageApi(messageId: string): Promise<MessageV2> {
  const { data } = await client.post<{ message: MessageV2 }>(
    `/social/messages/messages/${messageId}/recall`,
  );
  return data.message;
}
