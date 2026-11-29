/**
 * 社群链接 API（2026-10-25 社群入口批，对齐服务端 routes/community.rs 契约）
 *
 * 端点映射（battle-server，公开端无需登录）：
 * - GET /community-links — 加群渠道配置（QQ/微信/Telegram/Discord，sort 升序）
 *
 * 契约说明：
 * - channels[].id 受控词表：qq | wechat | telegram | discord（服务端迁移播种固定 4 条）
 * - title/description 为 null = 服务端未自定义，客户端按 id 兜底 i18n 文案
 * - join_url：QQ/TG/Discord 一键加群链接；微信恒 null（扫码语义）
 * - qr_url：微信群二维码图片 URL（7 天过期，运营服务端换图，客户端不发版）
 * - enabled=false 的渠道客户端过滤不渲染（服务端全量返回供管理端复用）
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调用 API）、L1-007（配置不硬编码）
 */
import client from './client';

/** 受控渠道 id 词表（服务端播种固定 4 条；未知 id 客户端仍渲染，兜底文案用原名） */
export type CommunityChannelId = 'qq' | 'wechat' | 'telegram' | 'discord';

/** 社群渠道条目（对齐服务端 community_links 表字段） */
export interface CommunityChannel {
  id: string;
  sort: number;
  enabled: boolean;
  /** null = 服务端未自定义，客户端按 id 兜底 i18n */
  title: string | null;
  /** null = 未上传社群图标，客户端回退内置渠道图标 */
  icon_url: string | null;
  /** null = 无一键加群链接 */
  join_url: string | null;
  /** null = 无二维码（服务端上传后自动归一化为纯净白底单码） */
  qr_url: string | null;
  /** null = 服务端未自定义，客户端按 id 兜底 i18n */
  description: string | null;
  updated_at: string;
}

export const communityLinksApi = {
  /** GET /community-links — 渠道配置（公开端；仅保留 enabled 渠道） */
  list: async (): Promise<CommunityChannel[]> => {
    const { data } = await client.get('/community-links');
    const channels: CommunityChannel[] = Array.isArray(data?.channels)
      ? (data.channels as CommunityChannel[])
      : [];
    return channels.filter((c) => c.enabled);
  },
};
