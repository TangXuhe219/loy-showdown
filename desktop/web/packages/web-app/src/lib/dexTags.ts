/**
 * 图鉴标签/引用卡纯函数（ADR-463 S3）。
 *
 * 从 UI 与 API 层抽出的可单测逻辑（L2-004 / F12 无状态 reducer）：
 * - source 分段（auto/derived/community）：**不按 id 去重**，同一 id 可在两段出现（S2 有意）；
 *   段内按 id 去重（同源重复只保留首条），跨段各自保留；
 * - 目标键口径：pet = familyId（空则 pokedexNo 兜底）、skill = skillUid（空则 gameSkillId 兜底）；
 * - 特性评级页代表精灵 → 家族键解析（与 `TraitRatingPage.findPetForm` 同语义，抽出来可测）；
 * - 贡献表单词表自动补全（facet + applies_to 过滤 + 名称/id/别名包含匹配）。
 *
 * ✅ 符合 L1-003 / L2-004（纯逻辑，无 IO）
 */

import type { TagSuggestResponse } from '../api/dexTags';

/** 标签来源（服务端 DexTag.source；仅用于合并优先级，不再展示）。 */
export interface DexTagLike {
  id: string;
  name: string;
  facet: string;
  source: string;
  confidence?: number | null;
  support?: number | null;
  vocab_version?: number | null;
}

/**
 * 扁平化标签：**同 id 只保留一条**（2026-12-12 用户反馈：标签用于简化呈现，
 * 不再展示来源分组；同 id 跨来源重复时优先保留社区条目，其次 auto，最后 derived）。
 *
 * 注意：服务端 `tags[]` 仍按来源并存（S2 有意，不改变契约）；这里是**展示层**收敛。
 */
const SOURCE_PRIORITY: Record<string, number> = { community: 3, auto: 2, derived: 1 };

export function flattenTags<T extends DexTagLike>(tags: T[]): T[] {
  const byId = new Map<string, T>();
  for (const tag of tags) {
    const prev = byId.get(tag.id);
    const prevPriority = prev ? (SOURCE_PRIORITY[prev.source] ?? 0) : -1;
    const nextPriority = SOURCE_PRIORITY[tag.source] ?? 0;
    if (!prev || nextPriority > prevPriority) byId.set(tag.id, tag);
  }
  return [...byId.values()];
}

/** 宠物评论/标签目标键：familyId 优先，空则 pokedexNo 兜底（沿用既有评论区口径）。 */
export function petTargetId(
  familyId: string | null | undefined,
  pokedexNo: number | string | null | undefined,
): string {
  const family = (familyId ?? '').trim();
  if (family) return family;
  return pokedexNo == null ? '' : String(pokedexNo);
}

/** 技能评论/标签目标键：skillUid 优先，空则 gameSkillId 兜底（稳定键口径）。 */
export function skillTargetId(
  skillUid: string | null | undefined,
  gameSkillId: number | string | null | undefined,
): string {
  const uid = (skillUid ?? '').trim();
  if (uid) return uid;
  return gameSkillId == null ? '' : String(gameSkillId);
}

/** 家族结构的最小投影（PetFamily 结构兼容；避免纯函数依赖 catalog 模块）。 */
export interface RepFamilyLike {
  familyId?: string | null;
  mainForm?: { pokedexNo?: number | null } | null;
  forms: Array<{ petName?: string | null; formName?: string | null }>;
}

/** 代表精灵（pet_name/form_name）→ 家族目标键；解析不到 = null（调用方不渲染引用）。 */
export function resolveRepFamilyTargetId(
  rep: { pet_name?: string | null; form_name?: string | null } | null | undefined,
  catalog: RepFamilyLike[],
): string | null {
  const petName = rep?.pet_name;
  if (!petName) return null;
  const formName = rep?.form_name ?? null;
  for (const family of catalog) {
    const hit = family.forms.find(
      (fm) => fm.petName === petName && (!formName || fm.formName === formName),
    );
    if (hit) return petTargetId(family.familyId, family.mainForm?.pokedexNo);
  }
  return null;
}

/** 词表条目最小投影（贡献表单自动补全用）。 */
export interface VocabEntryLike {
  id: string;
  name: string;
  applies_to?: string | null;
  facet?: string | null;
  aliases?: string[] | null;
}

/** 归一化：去全部空白 + 小写（与服务端 normalize_tag_text 同口径）。 */
export function normalizeTagQuery(raw: string): string {
  return raw.replace(/\s+/g, '').toLowerCase();
}

/**
 * 词表自动补全：facet 可选（不传 = 全 facet）+ applies_to 兼容目标实体 +
 * name/id/aliases 包含查询。
 *
 * - 空查询返回 `[]`（不主动塞全量词表，避免下拉遮挡表单）；
 * - 排序：名称前缀命中优先 → 名称短优先 → 名称字典序（确定性）；
 * - `limit` 截断（默认 8）。
 */
export function filterVocabAutocomplete<T extends VocabEntryLike>(
  entries: T[],
  params: { facet?: string; targetType: 'pet' | 'skill'; query: string; limit?: number },
): T[] {
  const q = normalizeTagQuery(params.query);
  if (!q) return [];
  const limit = params.limit ?? 8;
  const scored: Array<{ entry: T; prefix: boolean }> = [];
  for (const entry of entries) {
    if (params.facet && entry.facet && entry.facet !== params.facet) continue;
    const applies = entry.applies_to ?? 'both';
    if (applies !== 'both' && applies !== params.targetType) continue;
    const keys = [entry.name, entry.id, ...(entry.aliases ?? [])];
    const hit = keys.some((key) => normalizeTagQuery(key ?? '').includes(q));
    if (!hit) continue;
    const normName = normalizeTagQuery(entry.name);
    scored.push({ entry, prefix: normName.startsWith(q) });
  }
  scored.sort((a, b) => {
    if (a.prefix !== b.prefix) return a.prefix ? -1 : 1;
    const an = a.entry.name;
    const bn = b.entry.name;
    if (an.length !== bn.length) return an.length - bn.length;
    return an.localeCompare(bn, 'zh-Hans-CN');
  });
  return scored.slice(0, limit).map((s) => s.entry);
}

/** 引用卡显示态（组件据此分支；`hidden` 用于特性评级页「无引用不渲染」）。 */
export type QuoteDisplayState = 'loading' | 'hidden' | 'empty' | 'quote';

/**
 * 引用卡显示态判定。
 *
 * - `loading` 优先（不闪空态）；
 * - 无引用且 `hideWhenEmpty` → `hidden`（不占位、不伪造）；
 * - 无引用 → `empty`（「暂无评论，来写第一条」）；
 * - 有引用 → `quote`。服务端 top-comment 已选出一条，即使原评论区有多条/有回复，
 *   这里也只渲染该条（引用选择在服务端，客户端不排序、不合并）。
 */
export function quoteDisplayState(params: {
  loading: boolean;
  hasComment: boolean;
  hideWhenEmpty?: boolean;
}): QuoteDisplayState {
  if (params.loading) return 'loading';
  if (!params.hasComment) return params.hideWhenEmpty ? 'hidden' : 'empty';
  return 'quote';
}

/** 四格表单单格反馈（成功/失败统一形态）。 */
export type SuggestCellFeedback =
  | { kind: 'ok'; messageKey: string; params?: Record<string, unknown>; warn?: boolean }
  | { kind: 'error'; messageKey: string };

/** matched / candidate → 文案（duplicate 区分「重复支持」）。 */
export function suggestSuccessFeedback(res: TagSuggestResponse): SuggestCellFeedback {
  if (res.result === 'matched') {
    return {
      kind: 'ok',
      messageKey: res.duplicate ? 'dex_tag_submitted_duplicate' : 'dex_tag_submitted_matched',
      params: { count: res.remaining_today },
    };
  }
  return {
    kind: 'ok',
    messageKey: 'dex_tag_submitted_candidate',
    params: { count: res.remaining_today },
    warn: true,
  };
}

/** HTTP 状态 → 错误文案键（400/401/403/429 按 S2 契约如实映射，不自动重试）。 */
export function suggestErrorFeedback(status: number | null): SuggestCellFeedback {
  const messageKey =
    status === 400
      ? 'dex_tag_error_invalid'
      : status === 401
        ? 'dex_tag_error_auth'
        : status === 403
          ? 'dex_tag_error_forbidden'
          : status === 429
            ? 'dex_tag_error_quota'
            : 'dex_tag_error_generic';
  return { kind: 'error', messageKey };
}
