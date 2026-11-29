/**
 * 版本调整公告 API（ADR-056）
 *
 * 对齐 Rust battle-server /patch-notes/entries 端点：
 * - GET /patch-notes/entries — 已发布公告的 visible 条目扁平列表（匿名公开）
 *
 * 呈现口径（两条用户拍板规则，本模块提供纯函数实现，Web/Android 同语义）：
 * ① 技能条目分散规则：技能改动条目按学习面归属分散——精灵（任一形态）只要能学该技能
 *    （既有学习面或公告新增均可），其版本调整区块即呈现该条目；
 * ② 精灵级汇总 + 形态备注：同精灵多形态条目汇总呈现，完全相同的改动合并一行、
 *    形态名并列备注（[aggregateRows]）。
 *
 * ✅ 符合 L1-005（UI 不直接调用 API）、L1-013（网络 IO 收口 API 层）、L1-016（呈现规则单一实现）
 */
import client from './client';

export type PatchDirection = 'buff' | 'nerf' | 'mixed' | 'new' | 'neutral';
export type PatchEntryType = 'stat' | 'trait' | 'skill' | 'learnset' | 'bloodline' | 'mechanism';

/** 单条版本调整（存储粒度 = 逐形态行） */
export interface PatchEntry {
  id: string;
  note_id: string;
  version: string;
  effective_date: string;
  entry_type: PatchEntryType;
  pet_uid: string;
  pet_name: string;
  /** 公告未指明形态时为空串 */
  form_name: string;
  skill_name: string;
  trait_name: string;
  /** stat 条目字段键：hp / attack / magic_attack / defense / magic_defense / speed */
  field: string;
  old_value: string;
  new_value: string;
  content: string;
  direction: PatchDirection;
  /** auto（自动判定）| manual（人工改判） */
  direction_source: string;
  source_text: string;
  review_status: string;
  sort_order: number;
  created_at: string;
  /** 归属赛季 id（null = 批次未归属） */
  season_id: number | null;
  /** 归属赛季名（LEFT JOIN seasons；null = 未归属） */
  season_name: string | null;
  /** 批次标题（公告标题） */
  note_title: string;
  /** 公告原文外链（空 = 无链接） */
  source_url: string;
}

let cache: PatchEntry[] | null = null;
let cachePromise: Promise<PatchEntry[]> | null = null;

export const patchNotesApi = {
  /** 已发布公告条目（模块级内存缓存：详情页区块与时间线页共用，重复挂载零开销） */
  listEntries: async (force = false): Promise<PatchEntry[]> => {
    if (cache && !force) return cache;
    if (cachePromise && !force) return cachePromise;
    cachePromise = client
      .get('/patch-notes/entries')
      .then(({ data }) => {
        cache = (data as PatchEntry[]) ?? [];
        return cache;
      })
      .finally(() => {
        cachePromise = null;
      });
    return cachePromise;
  },
};

// ── 规则①：技能条目按学习面归属分散（家族命中判定） ──

/** 家族命中键：形态名集合（公告 pet_name 命中用）+ 技能名集合（学习者分散命中用） */
export interface FamilyMatcherKeys {
  formNames: Set<string>;
  skillNames: Set<string>;
}

/**
 * 判断条目是否归属该家族：
 * - pet_name 命中任一形态名（learnset / stat / trait 条目路径）；
 * - 或 skill_name 命中家族技能池并集（skill 条目 → 全部可习得精灵分散，规则①）；
 * - mechanism 条目无归属，只在全局时间线展示。
 */
export function entryMatchesFamily(entry: PatchEntry, keys: FamilyMatcherKeys): boolean {
  if (entry.entry_type === 'mechanism') return false;
  if (entry.pet_name && keys.formNames.has(entry.pet_name)) return true;
  if (entry.skill_name && keys.skillNames.has(entry.skill_name)) return true;
  return false;
}

// ── 规则②：精灵级汇总（相同改动跨形态合并，形态名并列备注） ──

export interface AggregatedPatchRow {
  key: string;
  /** 代表条目（合并组的第一个） */
  entry: PatchEntry;
  /** 合并组覆盖的非空形态名列表（并列备注用；空 = 不区分形态） */
  forms: string[];
}

/** 同精灵条目聚合：entry_type/skill/trait/field/old/new/content/direction 全同 → 合并一行 */
export function aggregateRows(entries: PatchEntry[]): AggregatedPatchRow[] {
  const map = new Map<string, AggregatedPatchRow>();
  for (const e of entries) {
    const key = [e.entry_type, e.skill_name, e.trait_name, e.field, e.old_value, e.new_value, e.content, e.direction].join('\u0001');
    const hit = map.get(key);
    if (hit) {
      if (e.form_name && !hit.forms.includes(e.form_name)) hit.forms.push(e.form_name);
    } else {
      map.set(key, { key, entry: e, forms: e.form_name ? [e.form_name] : [] });
    }
  }
  return [...map.values()];
}

/** 按版本分组（服务端已按 effective_date/version 倒序，保持首见顺序即新版本在前） */
export interface PatchVersionGroup {
  version: string;
  date: string;
  rows: AggregatedPatchRow[];
}

export function groupByVersion(entries: PatchEntry[]): PatchVersionGroup[] {
  const groups: PatchVersionGroup[] = [];
  const index = new Map<string, PatchVersionGroup>();
  for (const e of entries) {
    let g = index.get(e.version);
    if (!g) {
      g = { version: e.version, date: e.effective_date, rows: [] };
      index.set(e.version, g);
      groups.push(g);
    }
    g.rows.push({
      key: e.id,
      entry: e,
      forms: e.form_name ? [e.form_name] : [],
    });
  }
  // 组内做规则②聚合（同版本内合并相同改动）
  return groups.map((g) => ({ ...g, rows: aggregateRows(g.rows.map((r) => r.entry)) }));
}

// ── 展示分层：赛季段（S{ id } 赛季名）→ 批次引用（标题 + 原文超链接）→ 版本组 ──

/** 批次分组（引用层：标题可作超链接跳公告原文） */
export interface PatchBatchGroup {
  key: string;
  /** 批次标题（公告标题） */
  noteTitle: string;
  /** 公告原文外链（空 = 无链接） */
  sourceUrl: string;
  version: string;
  date: string;
  /** 批次内原始条目（保序；供时间线页做精灵分组等二次消费） */
  entries: PatchEntry[];
  /** 规则②聚合后的展示行（区块直渲用） */
  rows: AggregatedPatchRow[];
}

/** 赛季分段（展示顶层：标题 = S{ id } 赛季名） */
export interface PatchSeasonGroup {
  /** null = 未归属赛季（尾部兜底分组） */
  seasonId: number | null;
  seasonName: string | null;
  batches: PatchBatchGroup[];
}

/**
 * 三级展示分组：赛季 → 批次 → 版本组（组内规则②聚合）。
 * 保序：按服务端排序（effective_date/version 倒序）的首见顺序，新内容在前；
 * 未归属赛季的条目收进尾部兜底分组。
 */
export function groupForDisplay(entries: PatchEntry[]): PatchSeasonGroup[] {
  const seasonIndex = new Map<string, PatchSeasonGroup>();
  const seasons: PatchSeasonGroup[] = [];
  for (const e of entries) {
    const seasonKey = String(e.season_id ?? '');
    let season = seasonIndex.get(seasonKey);
    if (!season) {
      season = { seasonId: e.season_id, seasonName: e.season_name, batches: [] };
      seasonIndex.set(seasonKey, season);
      seasons.push(season);
    }
    let batch = season.batches.find((b) => b.key === e.note_id);
    if (!batch) {
      batch = {
        key: e.note_id,
        noteTitle: e.note_title,
        sourceUrl: e.source_url,
        version: e.version,
        date: e.effective_date,
        entries: [],
        rows: [],
      };
      season.batches.push(batch);
    }
    batch.entries.push(e);
    batch.rows.push({ key: e.id, entry: e, forms: e.form_name ? [e.form_name] : [] });
  }
  // 批次内规则②聚合（同批次合并相同改动）
  for (const season of seasons) {
    for (const batch of season.batches) {
      batch.rows = aggregateRows(batch.rows.map((r) => r.entry));
    }
  }
  // 未归属赛季兜底分组排尾部
  const assigned = seasons.filter((s) => s.seasonId != null);
  const unassigned = seasons.filter((s) => s.seasonId == null);
  return [...assigned, ...unassigned];
}
