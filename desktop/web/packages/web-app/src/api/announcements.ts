/**
 * 更新公告 API（对齐 Flutter announcement_api_client + 服务端 /announcements 契约）
 *
 * 端点映射（battle-server routes/announcements.rs，公开端无需登录）：
 * - GET /announcements      — 公告列表（is_important DESC + created_at DESC，全量返回）
 * - GET /announcements/{id} — 公告详情
 *
 * 契约说明：服务端公告为简化模型（无 level/target_type/tags/url/published_at、
 * 无服务端分页），与 Flutter 版本更新公告系统的富模型不同；Web 端按实际契约适配，
 * 分页在 UI 层做客户端切片（见 AnnouncementListPage）。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调用 API）
 */
import client from './client';

/** 公告条目（2026-09-29 条目级标签批：单条公告拆为逐条小公告，每条独立标签） */
export interface AnnouncementItemData {
  content: string;
  tags: string[];
}

/** 公告条目（对齐服务端 models/announcement.rs 字段） */
export interface AnnouncementItem {
  id: string;
  title: string;
  content: string;
  /** "system" | "update" | "event" | "maintenance"（未知值 UI 兜底原样展示） */
  category: string;
  is_important: boolean;
  created_at: string;
  /** 标签数组（公告级粗粒度，受控词表，对齐服务端 ANNOUNCEMENT_TAGS；旧响应无此字段 → []） */
  tags?: string[];
  /** 条目列表（细粒度；空数组/缺失 = 旧形态公告，回退整段渲染） */
  items?: AnnouncementItemData[];
}

export const announcementsApi = {
  /** GET /announcements — 公告列表（公开端，服务端已按重要级+时间倒序） */
  list: async (): Promise<AnnouncementItem[]> => {
    const { data } = await client.get('/announcements');
    return Array.isArray(data) ? (data as AnnouncementItem[]) : [];
  },

  /** GET /announcements/{id} — 公告详情 */
  getById: async (id: string): Promise<AnnouncementItem> => {
    const { data } = await client.get(`/announcements/${id}`);
    return data as AnnouncementItem;
  },
};
