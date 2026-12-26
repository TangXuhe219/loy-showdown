/**
 * 点亮许愿瓶 API（ADR-566，对齐服务端 routes/wish_bottle.rs 契约）
 *
 * 端点映射（battle-server）：
 * - GET  /wish-bottle          — 当月汇总（公开，可选登录：my_pending 驱动悬星）
 * - POST /wish-bottle/register — 登记捐赠意愿（JWT；每账号每月至多 1 条 pending，409 拒重）
 *
 * 契约说明：
 * - total_stars / lighter_count / target_stars 一律服务端单源（L1-018 投影：客户端不硬编码标的）
 * - lighters = 署名墙（去重点灯人；匿名行不进列表但计入 lighter_count）
 * - my_pending：登录时为 boolean，未登录为 null
 * - prev_month：翻月小结卡数据源（服务端恒给上月汇总）
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调用 API）
 */
import client from './client';

/** 署名墙条目（服务端已滤掉匿名行；anonymous 字段恒 false，保留契约位） */
export interface WishLighter {
  nickname: string;
  anonymous: boolean;
}

/** 上月/当月汇总切片 */
export interface WishMonthSlice {
  month: string;
  total_stars: number;
  lighter_count: number;
}

/** GET /wish-bottle 响应 */
export interface WishSummary {
  month: string;
  total_stars: number;
  lighter_count: number;
  /** 本月服务器成本标的（颗）——服务端常量，改标的不发版 */
  target_stars: number;
  lighters: WishLighter[];
  /** 登记态（驱动半透明星悬瓶口）；未登录 = null */
  my_pending: boolean | null;
  prev_month: WishMonthSlice | null;
}

export const wishBottleApi = {
  /** GET /wish-bottle — 当月汇总（公开端；登录时附 my_pending） */
  summary: async (): Promise<WishSummary> => {
    const { data } = await client.get('/wish-bottle');
    return {
      month: String(data?.month ?? ''),
      total_stars: Number(data?.total_stars ?? 0),
      lighter_count: Number(data?.lighter_count ?? 0),
      target_stars: Number(data?.target_stars ?? 0),
      lighters: Array.isArray(data?.lighters) ? data.lighters : [],
      my_pending:
        typeof data?.my_pending === 'boolean' ? data.my_pending : null,
      prev_month:
        data?.prev_month && typeof data.prev_month === 'object'
          ? {
              month: String(data.prev_month.month ?? ''),
              total_stars: Number(data.prev_month.total_stars ?? 0),
              lighter_count: Number(data.prev_month.lighter_count ?? 0),
            }
          : null,
    };
  },

  /** POST /wish-bottle/register — 登记（409 already_pending 由调用方按已登记处理） */
  register: async (anonymous: boolean): Promise<void> => {
    await client.post('/wish-bottle/register', { anonymous });
  },
};
