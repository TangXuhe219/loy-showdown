/**
 * 图鉴标签 / 引用卡 API（ADR-463 S3 消费面）。
 *
 * 端点（S2，`core/battle-server/src/routes/dex_tags.rs`）：
 * - GET  /social/tags/{pet|skill}/{target_id}              标签读（公开；S1 auto/derived + DB community）
 * - GET  /social/tags/vocab                                生效词表（公开；S3 补的只读端点，自动补全用）
 * - POST /social/tags/suggest                              标签建议（登录；归一 / 候选池 / 日限流）
 * - GET  /social/dex/{pet|skill}/{target_id}/top-comment   引用卡（公开；窗口内最高赞，无达标 null）
 *
 * 口径：
 * - target_id：pet = familyId（空则 pokedexNo 兜底）；skill = skillUid（空则 gameSkillId 兜底）。
 *   页面侧统一经 `lib/dexTags.ts` 的 `petTargetId` / `skillTargetId` 取值。
 * - 服务端 `tags[]` 同一 id 可同时出现 asset 与 community 两条（S2 有意），展示层按 source 分段，
 *   不在这里按 id 去重。
 * - 400（含词表 applies_to 不匹配，S2 有意计额度）/ 429（北京日 20 条）原样上抛状态码给 UI 呈现，
 *   本层不自动重试。
 *
 * ✅ 符合 L1-005（UI 不直接 fetch，API 收口 service）
 */
import client from './client';
import type { DexCommentNode } from './social';

export type DexTargetType = 'pet' | 'skill';

/** 展示标签（服务端 DexTag；字段 snake_case 与 S2 契约一致）。 */
export interface DexTagDto {
  id: string;
  name: string;
  /** role|trigger|pairing|counter|effect|timing；词表缺失时可能为空串（降级）。 */
  facet: string;
  /** auto|derived|community。 */
  source: string;
  /** auto=0.9 / derived=0.5 / community=null。 */
  confidence: number | null;
  /** 社区支持数（仅 community）。 */
  support: number | null;
  /** 词条生效版本（词表缺失 = null）。 */
  vocab_version: number | null;
}

/** pet 端点的特性标签组（特性不单开 target_type，ADR-463 D1）。 */
export interface DexTraitTagGroupDto {
  trait_uid: string;
  trait_id: number | null;
  trait_name: string;
  vocab_version: number | null;
  tags: DexTagDto[];
}

/** GET /social/tags/{type}/{id} 响应。 */
export interface DexTagsResponse {
  target_type: DexTargetType;
  target_id: string;
  /** null = S1 词表资产缺失（显式降级哨兵，不是「版本 0」）。 */
  vocab_version: number | null;
  tags: DexTagDto[];
  /** 仅 pet 端点返回（skill 无此键）。 */
  trait_groups?: DexTraitTagGroupDto[];
}

/** GET /social/tags/vocab 响应（S3 新增只读端点）。 */
export interface TagVocabEntryDto {
  id: string;
  name: string;
  definition: string;
  /** both|skill|pet。 */
  applies_to: string;
  facet: string;
  aliases: string[];
  version: number;
}

export interface TagVocabResponse {
  vocab_version: number | null;
  tags: TagVocabEntryDto[];
}

/** GET /social/dex/{type}/{id}/top-comment 响应（无达标 = comment:null，不伪造）。 */
export interface TopCommentResponse {
  comment: DexCommentNode | null;
  window_days: number;
  min_likes: number;
}

/** POST /social/tags/suggest 响应（S2 两种结果）。 */
export type TagSuggestResponse =
  | { result: 'matched'; tag_id: string; duplicate: boolean; remaining_today: number }
  | { result: 'candidate'; candidate_id: string; remaining_today: number };

/** 建议提交参数（facet 限四格：role/trigger/pairing/counter）。 */
export interface TagSuggestParams {
  targetType: DexTargetType;
  targetId: string;
  facet: string;
  rawText: string;
}

/** 读取 axios 错误状态码（非 axios 错误 = null）。 */
export function httpStatusOf(error: unknown): number | null {
  const maybe = error as { response?: { status?: unknown } } | null;
  const status = maybe?.response?.status;
  return typeof status === 'number' ? status : null;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export const dexTagsApi = {
  /** 通用标签读（匿名可访问）。 */
  listTags: async (targetType: DexTargetType, targetId: string): Promise<DexTagsResponse> => {
    const { data } = await client.get(`/social/tags/${targetType}/${encodeURIComponent(targetId)}`);
    return {
      target_type: data?.target_type ?? targetType,
      target_id: data?.target_id ?? targetId,
      vocab_version: typeof data?.vocab_version === 'number' ? data.vocab_version : null,
      tags: asArray<DexTagDto>(data?.tags),
      ...(Array.isArray(data?.trait_groups)
        ? { trait_groups: asArray<DexTraitTagGroupDto>(data.trait_groups) }
        : {}),
    };
  },

  /** 生效词表（匿名可访问；词表缺失 = vocab_version:null + 空数组）。 */
  getVocab: async (): Promise<TagVocabResponse> => {
    const { data } = await client.get('/social/tags/vocab');
    return {
      vocab_version: typeof data?.vocab_version === 'number' ? data.vocab_version : null,
      tags: asArray<TagVocabEntryDto>(data?.tags),
    };
  },

  /** 引用卡数据（匿名可访问；窗口内最高赞 + 最低赞阈值，无达标 null）。 */
  getTopComment: async (
    targetType: DexTargetType,
    targetId: string,
    params: { windowDays?: number; minLikes?: number } = {},
  ): Promise<TopCommentResponse> => {
    const { data } = await client.get(
      `/social/dex/${targetType}/${encodeURIComponent(targetId)}/top-comment`,
      {
        params: {
          window_days: params.windowDays ?? 30,
          min_likes: params.minLikes ?? 1,
        },
      },
    );
    return {
      comment: (data?.comment ?? null) as DexCommentNode | null,
      window_days: typeof data?.window_days === 'number' ? data.window_days : 30,
      min_likes: typeof data?.min_likes === 'number' ? data.min_likes : 1,
    };
  },

  /** 标签建议（登录；400/429 原样上抛，不自动重试）。 */
  suggestTag: async (params: TagSuggestParams): Promise<TagSuggestResponse> => {
    const { data } = await client.post('/social/tags/suggest', {
      target_type: params.targetType,
      target_id: params.targetId,
      facet: params.facet,
      raw_text: params.rawText,
    });
    return data as TagSuggestResponse;
  },
};
