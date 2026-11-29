/**
 * 互动通知 API 封装（C6 通知中心）
 *
 * 服务端契约（core/battle-server/src/routes/notifications.rs）：
 * - GET /social/notifications?type=&page=&page_size= → Notification[]（含 sender_name）
 * - GET /social/notifications/unread-count → {total, reply, mention, like, follow}
 * - POST /social/notifications/{id}/read / read-all / read-by-type
 *
 * ✅ 符合 L1-013（网络 IO 收敛 API 层）
 */
import client from './client';

/** 通知记录（对齐服务端 Notification） */
export interface ServerNotification {
  id: number;
  recipient_id: string;
  sender_id: string | null;
  sender_name: string | null;
  /** 发送者头像 URL（ADR-049 AD-4：reply / mention / follow 端点经作者信息单一取数入口回填，
   *  替换原 SQL 字面量 NULL）。**可空** = 发送者无账号 / 未设置头像 → UI 首字符占位，禁止伪造。 */
  sender_avatar_url: string | null;
  type: string;
  source_type: string;
  source_id: string;
  source_title: string;
  content_preview: string | null;
  extra_json: string | null;
  is_read: boolean;
  created_at: string;
  read_at: string | null;
}

/** 未读计数汇总（对齐 Dart UnreadSummary） */
export interface ServerUnreadSummary {
  total: number;
  reply: number;
  mention: number;
  like: number;
  follow: number;
}

/**
 * 通知列表（S11：补 page/page_size，对齐 Flutter 契约 message_api_client.dart:87-111）。
 * 服务端返回裸数组（无 total），hasMore 由「当前页条数 == pageSize」推断。
 * @param type 可选筛选（reply/mention/like/follow），缺省返回全部
 */
export async function listNotifications(type?: string, page = 1, pageSize = 20): Promise<ServerNotification[]> {
  const { data } = await client.get<ServerNotification[]>('/social/notifications', {
    params: { page, page_size: pageSize, ...(type ? { type } : {}) },
  });
  return data;
}

/** 新增粉丝通知条目（专用端点 GET /social/notifications/followers 的 items 元素）。
 *  与通用 /social/notifications 的差别：**只有本端点下发 `is_mutual`**（我是否已回关对方）。 */
export interface ServerFollowerNotification {
  id: number;
  sender_id: string | null;
  sender_name: string | null;
  sender_avatar_url: string | null;
  created_at: string;
  is_read: boolean;
  /** 我（recipient）是否已回关对方 → true = 已互相关注，回关按钮应显示「已互粉」 */
  is_mutual: boolean;
}

/**
 * 新增粉丝列表（专用端点，分页）。
 *
 * 为什么不用通用列表：`is_mutual` 仅在专用端点计算并下发（pg_store/store.rs
 * `list_follower_notifications`），通用 `/social/notifications?type=follow` 不含该键
 * ⇒ 旧实现只能硬编码 `isMutual: false`，已互关的粉丝也会显示「回关」。
 */
export async function listFollowerNotifications(page = 1, pageSize = 20): Promise<ServerFollowerNotification[]> {
  const { data } = await client.get<{ items: ServerFollowerNotification[] }>('/social/notifications/followers', {
    params: { page, page_size: pageSize },
  });
  return data.items ?? [];
}

/** 未读计数汇总 */
export async function getUnreadSummary(): Promise<ServerUnreadSummary> {
  const { data } = await client.get<ServerUnreadSummary>('/social/notifications/unread-count');
  return data;
}

/** 标记单条已读 */
export async function markNotificationRead(id: number): Promise<void> {
  await client.post(`/social/notifications/${id}/read`);
}

// ── 收到喜欢聚合端点（对齐服务端 GET /social/notifications/likes，响应键 "groups"） ──

/** 喜欢聚合分组（服务端按 source_type|source_id 全量聚合，like_count 为真实总数；代表用户最多 3 位；
 *  is_read 为组级已读态——组内任一未读即 false，真源 notifications.is_read，客户端禁止硬编码未读态） */
export interface ServerLikeGroup {
  source_type: string;
  source_id: string;
  source_title: string;
  like_count: number;
  representative_users: { account_id: string | null; nickname: string | null; avatar_url: string | null }[];
  latest_created_at: string;
  is_read: boolean;
}

/** 收到喜欢聚合列表（无分页，服务端内存聚合全量返回；失败向上 throw 由调用方回退） */
export async function listLikeGroups(): Promise<ServerLikeGroup[]> {
  const { data } = await client.get<{ groups: ServerLikeGroup[] }>('/social/notifications/likes');
  return data.groups ?? [];
}

/** 全部标记已读 */
export async function markAllNotificationsRead(): Promise<void> {
  await client.post('/social/notifications/read-all');
}

/** 按类型标记已读 */
export async function markNotificationsReadByType(type: string): Promise<void> {
  await client.post('/social/notifications/read-by-type', { type });
}
