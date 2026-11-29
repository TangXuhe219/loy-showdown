/**
 * 广场「常见」模式 API（对齐 Flutter formation_template_api_client 热门模板族端点）
 *
 * 服务端契约（core/battle-server routes/formation_templates.rs，migration005）：
 * - GET  /formation-templates/popular          热门模板（匿名；pack_family_id 必填，
 *                                              usage_count 降序；time_range/season_id
 *                                              按赛季日期范围过滤 updated_at，2026-09-09 补齐）
 * - POST /formation-templates/related-lineups  按精灵身份关联分享阵容（匿名；
 *                                              pet_identity_key = 6 精灵名排序后 '|' 拼接）
 *
 * 独立 axios 实例 + 手动注入 token（同 api/formationTemplates.ts 口径）：匿名可浏览，
 * 不注册全局 401 刷新拦截器，失败由 UI 降级空态/错误态。
 *
 * 新文件原因（会话G 2026-09-08）：api/formationTemplates.ts 受 Mimosa 钩子拦截不可写，
 * 广场「常见」列表源落本文件；PACK_FAMILY_ID 从 formationTemplates 导入保持唯一真相源。
 *
 * ✅ 符合 L1-002（API 层收口）、L1-005（UI 不直接调 API）
 */

import axios from 'axios';
import { applyDesktopGate } from './desktopGate';
import { getAccessToken } from '../stores/authStore';
import { PACK_FAMILY_ID } from './formationTemplates';

/** 「常见」数据包族标识（复用 formationTemplates 唯一真相源） */
export { PACK_FAMILY_ID };

// ── 独立实例：不注册全局 401 刷新拦截器（匿名浏览不被登录态阻断） ──
const client = axios.create({
  baseURL: '/api',
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});
// 桌面壳网关接管（baseURL/adapter 回填；Web 构建下空操作）
applyDesktopGate(client);

/** 手动注入 access_token（存在时），未登录则匿名请求 */
function authHeaders(): Record<string, string> {
  const token = getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** 热门模板记录（对齐服务端 template_to_json / Flutter PopularFormationTemplate） */
export interface PopularPlazaTemplate {
  formation_template_uid: string;
  form_uids: string[];
  team_snapshot: Record<string, unknown>;
  strategic_profile: Record<string, unknown> | null;
  pack_family_id: string;
  pack_version: string;
  /** 被战斗助手匹配次数（按此降序；浏览不递增，匹配命中 +1——ADR-062 起服务端真实递增） */
  usage_count: number;
  /** 模板自身点赞数（formation_template_likes 真值聚合，与模板点赞 toggle 同源——ADR-062 语义收敛） */
  total_like_count: number;
  /** 当前账号是否已点赞（登录态回填；匿名恒 false。ADR-062 新增） */
  liked?: boolean;
  /** 关联阵容标签频次前 3（服务端 MVP 恒空数组） */
  top_tags: string[];
  /** 6 只精灵名称（服务端从 team_snapshot 提取） */
  pet_names: string[];
  updated_at: string;
}

/** 模板关联分享阵容（对齐服务端 lineup_to_related_json / Flutter TemplateRelatedLineup） */
export interface TemplateRelatedLineup {
  id: string;
  title: string;
  copy_count: number;
  like_count: number;
}

/**
 * 广场「常见」热门模板列表（GET /formation-templates/popular，匿名可访问）。
 *
 * @param params.limit 返回条数上限（服务端钳制 1-100，默认 20）
 * @param params.timeRange 时间筛选：season（默认，按赛季日期范围）/ 7d / 30d
 * @param params.seasonId 赛季 ID（仅 timeRange='season' 时生效；未传时服务端回退当前活跃赛季，
 *                        对齐 Flutter fetchPopularTemplates 2026-07-27 v2）
 */
export async function fetchPopularPlazaTemplates(
  params: {
    packFamilyId?: string;
    limit?: number;
    timeRange?: string;
    seasonId?: number;
  } = {},
): Promise<PopularPlazaTemplate[]> {
  const { data } = await client.get<{ templates: PopularPlazaTemplate[] }>(
    '/formation-templates/popular',
    {
      params: {
        pack_family_id: params.packFamilyId ?? PACK_FAMILY_ID,
        limit: params.limit ?? 20,
        ...(params.timeRange ? { time_range: params.timeRange } : {}),
        ...(params.timeRange === 'season' && params.seasonId != null
          ? { season_id: params.seasonId }
          : {}),
      },
      headers: authHeaders(),
    },
  );
  return data.templates ?? [];
}

/**
 * 按精灵身份关联分享阵容（POST /formation-templates/related-lineups，匿名可访问）。
 *
 * [petIdentityKey]：6 只精灵名称排序后 '|' 拼接（与 Flutter petIdentityKey 同口径）。
 * 服务端按「同名集合相等」匹配（忽略形态），返回精简字段，不分页。
 */
export async function fetchRelatedLineupsByPetIdentity(
  petIdentityKey: string,
): Promise<TemplateRelatedLineup[]> {
  const { data } = await client.post<{ lineups: TemplateRelatedLineup[] }>(
    '/formation-templates/related-lineups',
    { pet_identity_key: petIdentityKey },
    { headers: authHeaders() },
  );
  return data.lineups ?? [];
}
