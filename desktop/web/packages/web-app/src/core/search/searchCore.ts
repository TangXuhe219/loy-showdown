/**
 * 统一搜索核心（SearchCore）—— 全应用唯一的「模糊搜索」契约实现（ADR-121）。
 *
 * # 为什么
 * 此前每个搜索栏各写一套判据：有的只 `toLowerCase().includes`（无归一化、无拼音），
 * 有的用 `multiConditionSearch.matchesField`（全角归一 + 拼音），同一查询在不同页面
 * 结果不同。本模块把「归一化 + 多关键词口径 + 拼音」收敛为一处实现，各站点只声明
 * 「搜哪些字段」，不再写匹配逻辑（L1-016 隔离变化点，收敛不变量）。
 *
 * # 契约（与 Android `SearchCore.kt` 同名同义，双端单测执行同一份契约向量）
 * 1. **归一化 `normalizeText`**（比对双方都做）：
 *    全角 ASCII（U+FF01–FF5E）与全角空格 → 半角 → 删除零宽与全部空白
 *    → 繁体折简体（表源自 Rust 唯一真相源）→ 拉丁小写（'ü' 折 'v'）。
 * 2. **关键词分割 `parseKeywords`**：全/半角逗号、全/半角分号、顿号、空白；
 *    trim + 归一化 + 去重（保序）。
 * 3. **单字段匹配 `matchField`**：归一化子串命中 **或** 拼音命中
 *    （关键词全为拉丁/数字时启用）：逐字读音对齐行走，支持全拼（`huolong`）、
 *    首字母（`hl`）、多音字任一读音（`zhang` 命中「长耳兔」）、末音节半截（`huolo`）。
 * 4. **多关键词口径 `filterItems`**：AND 优先（每个词都要命中该条），AND 空且词数 >1
 *    回退 OR（命中词数降序、同数保持原序）；空查询返回原列表引用（React 记忆化友好）。
 * 5. **排序口径 `rankItems`**：匹配等级（0 精确 / 1 前缀 / 2 包含或拼音）×10 + 字段优先级，
 *    多关键词求和，越小越靠前（稳定排序）。
 *
 * # 已知取舍（登记于 ADR-121）
 * - 不再支持「音节中间截断」查询（如 `ong` 命中「龙」）：拼音按音节/首字母对齐，
 *   这类乱序片段既噪音又无用户价值。
 * - 未收录字符（不在生成表内）不产出拼音，中文子串匹配不受影响。
 *
 * ✅ 符合 L1-001（纯逻辑层，无 UI/平台依赖）、L2-004（可独立单测）、L2-011（唯一实现）
 */
import { PINYIN_TABLE, TRAD_SIMP_TABLE } from './searchTables.generated';

/** 单字符繁→简折叠函数（默认用生成表；测试可注入小表） */
export type FoldFn = (ch: string) => string;

/** 可参与匹配的字段值（缺席字段容错） */
export type FieldInput = string | null | undefined;

// ─────────────────────────────── 数据表 ───────────────────────────────

let pinyinMap: Map<string, string> | null = null;
let tradMap: Map<string, string> | null = null;

function readTable(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of raw.split(';')) {
    const i = entry.indexOf(':');
    if (i > 0) map.set(entry.slice(0, i), entry.slice(i + 1));
  }
  return map;
}

/** 字符读音列表（未收录返回 null；空串读音 = 无拼音） */
function readingsOf(ch: string): string[] | null {
  if (pinyinMap === null) pinyinMap = readTable(PINYIN_TABLE);
  const readings = pinyinMap.get(ch);
  if (readings === undefined || readings === '') return null;
  return readings.split(' ');
}

/** 默认繁→简折叠（生成表源自 `core/battle-ai/src/text_normalize.rs`，与 Android UniFFI 同源） */
export function foldTradChar(ch: string): string {
  if (tradMap === null) tradMap = readTable(TRAD_SIMP_TABLE);
  return tradMap.get(ch) ?? ch;
}

// ─────────────────────────────── 归一化 ───────────────────────────────

/** 需删除的空白与零宽字符（U+2000–U+200F 覆盖 EN QUAD…HAIR SPACE 与零宽族） */
// eslint-disable-next-line no-control-regex
const BLANK = /[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]/;

const FULLWIDTH_OFFSET = 0xfee0;

/**
 * 搜索归一化（比对双方都做；幂等）。
 * 全角→半角 → 去零宽/空白 → 繁折简 → 小写（'ü' 折 'v'）。
 */
export function normalizeText(text: string, fold: FoldFn = foldTradChar): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    // 全角 ASCII（FF01–FF5E）与全角空格（3000）→ 半角
    const half =
      code >= 0xff01 && code <= 0xff5e
        ? String.fromCharCode(code - FULLWIDTH_OFFSET)
        : code === 0x3000
          ? ' '
          : ch;
    if (BLANK.test(half)) continue;
    out += fold(half);
  }
  return out.toLowerCase().replace(/[üǖǘǚǜ]/g, 'v');
}

/** 关键词分割：全/半角逗号、全/半角分号、顿号、空白（trim + 归一化 + 去重保序） */
export function parseKeywords(query: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of query.split(/[,，;；、\s\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]+/u)) {
    const kw = normalizeText(raw);
    if (kw && !seen.has(kw)) {
      seen.add(kw);
      result.push(kw);
    }
  }
  return result;
}

// ─────────────────────────────── 字段编译 ───────────────────────────────

interface CompiledField {
  norm: string;
  /** 拼音行走片段：拉丁/数字字符自成一节，汉字按读音成节，标点跳过（惰性构建） */
  segments: Array<string[]> | null;
}

const compileCache = new Map<string, CompiledField>();
const COMPILE_CACHE_LIMIT = 20000;

function compile(raw: string): CompiledField {
  let entry = compileCache.get(raw);
  if (entry === undefined) {
    if (compileCache.size >= COMPILE_CACHE_LIMIT) compileCache.clear();
    entry = { norm: normalizeText(raw), segments: null };
    compileCache.set(raw, entry);
  }
  return entry;
}

/** 拼音行走片段（只有需要拼音匹配时才构建） */
function segmentsOf(entry: CompiledField): Array<string[]> {
  if (entry.segments === null) {
    const segments: Array<string[]> = [];
    for (const ch of entry.norm) {
      if (isLatinOrDigit(ch)) {
        segments.push([ch]);
      } else {
        const readings = readingsOf(ch);
        if (readings) segments.push(readings);
      }
    }
    entry.segments = segments;
  }
  return entry.segments;
}

function isLatinOrDigit(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
}

const LATIN_ONLY = /^[a-z0-9]+$/;

/** 拼音行走：逐节消费关键词（整读音 / 首字母 / 末音节半截） */
function walk(segments: Array<string[]>, fi: number, kw: string, ki: number): boolean {
  if (ki === kw.length) return true;
  if (fi === segments.length) return false;
  const remaining = kw.slice(ki);
  for (const reading of segments[fi]) {
    if (remaining.startsWith(reading)) {
      const next = ki + reading.length;
      if (next === kw.length) return true;
      if (walk(segments, fi + 1, kw, next)) return true;
    } else if (reading.startsWith(remaining)) {
      // 关键词在音节中间结束（打字过程：huolo → huolong）
      return true;
    }
    if (reading[0] === kw[ki] && walk(segments, fi + 1, kw, ki + 1)) return true;
  }
  return false;
}

/** 仅拼音通道匹配（关键词须全为拉丁/数字；中文关键词恒 false） */
export function pinyinMatch(field: FieldInput, keyword: string): boolean {
  if (!field) return false;
  const kw = normalizeText(keyword);
  if (!LATIN_ONLY.test(kw)) return false;
  const segments = segmentsOf(compile(field));
  if (segments.length === 0) return false;
  for (let start = 0; start < segments.length; start += 1) {
    if (walk(segments, start, kw, 0)) return true;
  }
  return false;
}

/** 匹配等级（关键词须已归一化）：0 精确 / 1 前缀 / 2 包含或拼音 / null 不匹配 */
function levelOf(entry: CompiledField, normalizedKeyword: string): number | null {
  const k = normalizedKeyword;
  if (k === '' || entry.norm === '') return null;
  if (entry.norm === k) return 0;
  if (entry.norm.startsWith(k)) return 1;
  if (entry.norm.includes(k)) return 2;
  if (LATIN_ONLY.test(k) && pinyinMatchEntry(entry, k)) return 2;
  return null;
}

function pinyinMatchEntry(entry: CompiledField, kw: string): boolean {
  const segments = segmentsOf(entry);
  for (let start = 0; start < segments.length; start += 1) {
    if (walk(segments, start, kw, 0)) return true;
  }
  return false;
}

/** 单字段模糊匹配（归一化子串 + 拼音） */
export function matchField(field: FieldInput, keyword: string): boolean {
  return matchLevel(field, keyword) !== null;
}

/** 单字段匹配等级（0 精确 / 1 前缀 / 2 包含或拼音 / null 不匹配） */
export function matchLevel(field: FieldInput, keyword: string): number | null {
  if (!field) return null;
  return levelOf(compile(field), normalizeText(keyword));
}

/** 任一字段命中即真 */
export function matchAnyField(fields: readonly FieldInput[], keyword: string): boolean {
  const kw = normalizeText(keyword);
  return fields.some((f) => (f ? levelOf(compile(f), kw) !== null : false));
}

// ─────────────────────────────── 多字段/多关键词 ───────────────────────────────

/** 字段 + 优先级（0 = 最重要，如名称；数字越大越次要） */
export type ScoredField = readonly [FieldInput, number];

/** 多关键词组合模式：`and` = 每个词都要命中；`or` = 任一词命中即可 */
export type KeywordMode = 'and' | 'or';

/** 匹配结果（score 越小越靠前；matchedCount = 命中关键词数） */
export interface MatchScore {
  score: number;
  matchedCount: number;
  matchedKeywords: string[];
}

/** 单条记录打分（关键词须已归一化） */
function scoreItemNormalized(
  fields: readonly ScoredField[],
  keywords: readonly string[],
  mode: KeywordMode,
): MatchScore | null {
  let total = 0;
  let matchedCount = 0;
  const matchedKeywords: string[] = [];
  for (const kw of keywords) {
    let best: number | null = null;
    for (const [text, priority] of fields) {
      if (!text) continue;
      const level = levelOf(compile(text), kw);
      if (level === null) continue;
      const score = level * 10 + priority;
      if (best === null || score < best) best = score;
    }
    if (best === null) {
      if (mode === 'and') return null;
      continue;
    }
    total += best;
    matchedCount += 1;
    matchedKeywords.push(kw);
  }
  return matchedCount > 0 ? { score: total, matchedCount, matchedKeywords } : null;
}

/**
 * 单条记录多关键词打分（`and` 模式任一关键词全字段未命中即 null）。
 * 供需要「命中了几词 / 命中哪些词」的调用方（图鉴多条件、分组展示）使用。
 */
export function scoreItem(
  fields: readonly ScoredField[],
  keywords: readonly string[],
  mode: KeywordMode = 'and',
): MatchScore | null {
  return scoreItemNormalized(fields, keywords.map((kw) => normalizeText(kw)), mode);
}

/** 排序命中项 */
export interface RankedHit<T> {
  item: T;
  score: number;
  matchedCount: number;
}

/**
 * 列表过滤（**全应用默认搜索口径**）：AND 优先 → OR 回退（命中词数降序、同数保持原序）。
 * 空查询返回原列表引用（不复制，便于 React 记忆化）。
 */
export function filterItems<T>(
  items: readonly T[],
  query: string,
  fieldsOf: (item: T) => readonly FieldInput[],
): readonly T[] {
  const keywords = parseKeywords(query);
  if (keywords.length === 0) return items;
  const scored = items.map((item) => {
    const fields = fieldsOf(item);
    let hitCount = 0;
    for (const kw of keywords) {
      if (fields.some((f) => (f ? levelOf(compile(f), kw) !== null : false))) hitCount += 1;
    }
    return { item, hitCount };
  });
  if (keywords.length > 1) {
    const andHits = scored.filter((s) => s.hitCount === keywords.length);
    if (andHits.length > 0) return andHits.map((s) => s.item);
  }
  return scored
    .filter((s) => s.hitCount > 0)
    .sort((a, b) => b.hitCount - a.hitCount)
    .map((s) => s.item);
}

/** 条件词归一化（显式条件）：拆分隔符 → 归一化 → 去空 → 去重（保序） */
export function normalizeTermList(terms: readonly string[]): string[] {
  const out: string[] = [];
  for (const term of terms) {
    for (const kw of parseKeywords(term)) {
      const norm = normalizeText(kw);
      if (norm && !out.includes(norm)) out.push(norm);
    }
  }
  return out;
}

/**
 * 显式条件过滤（ADR-382）：**严格交集**——每个条件词都必须命中该条记录；
 * 不再 AND 全空回退 OR。空条件返回原列表引用（便于 React 记忆化）。
 *
 * 用于「条件行」页面（工具 Hub / 图鉴 / 技能图鉴）；旧的符号分词单框搜索仍走 [filterItems]。
 */
export function filterItemsAll<T>(
  items: readonly T[],
  terms: readonly string[],
  fieldsOf: (item: T) => readonly FieldInput[],
): readonly T[] {
  const keywords = normalizeTermList(terms);
  if (keywords.length === 0) return items;
  return items.filter((item) => {
    const fields = fieldsOf(item);
    return keywords.every((kw) => fields.some((f) => (f ? matchField(f, kw) : false)));
  });
}

/** 显式条件过滤的并集模式（仅 UI 显式「放宽」时使用）：任一条件词命中即入选。 */
export function filterItemsAny<T>(
  items: readonly T[],
  terms: readonly string[],
  fieldsOf: (item: T) => readonly FieldInput[],
): readonly T[] {
  const keywords = normalizeTermList(terms);
  if (keywords.length === 0) return items;
  return items.filter((item) => {
    const fields = fieldsOf(item);
    return keywords.some((kw) => fields.some((f) => (f ? matchField(f, kw) : false)));
  });
}

/**
 * 列表相关性排序（全局搜索等需要「最相关在前」的场景）：
 * AND 模式（默认 `auto`：AND 空且多词时回退 OR），score 升序稳定排序。
 */
export function rankItems<T>(
  items: readonly T[],
  query: string,
  fieldsOf: (item: T) => readonly ScoredField[],
  options: { mode?: KeywordMode | 'auto' } = {},
): RankedHit<T>[] {
  const keywords = parseKeywords(query);
  if (keywords.length === 0) return [];
  const mode = options.mode ?? 'auto';
  const collect = (m: KeywordMode): RankedHit<T>[] => {
    const hits: RankedHit<T>[] = [];
    for (const item of items) {
      const result = scoreItemNormalized(fieldsOf(item), keywords, m);
      if (result) hits.push({ item, score: result.score, matchedCount: result.matchedCount });
    }
    hits.sort((a, b) => a.score - b.score);
    return hits;
  };
  if (mode === 'auto') {
    const andHits = collect('and');
    if (andHits.length > 0 || keywords.length === 1) return andHits;
    return collect('or');
  }
  return collect(mode);
}

/**
 * 列表过滤 + **别名兜底**（ADR-129 核心规则）：主字段零命中时才用别名字段重跑。
 *
 * 两条约束（缺一不可，2026-10-15 实测校准）：
 * 1. **只在零命中时参与**：别名（俗称）是松散语义，与主字段同轮参与会让搜「火」因别名
 *    「火狗」带出音速犬；两轮制保证**现有搜索结果一字不变**（与服务端 `/social/lineups`
 *    的 alias-aware 兜底同口径）。
 * 2. **查询词至少 2 字**（归一化后总长 ≥2）：单字查询即使主字段零命中也不走别名——
 *    否则「火」「狗」这类探索性/属性式单字会把一堆俗称捞出来。
 *
 * [aliasFieldsOf]：为某条记录返回其俗称列表（由别名缓存注入）。空查询/主字段有命中 → 第一轮结果。
 */
export function filterItemsWithAlias<T>(
  items: readonly T[],
  query: string,
  fieldsOf: (item: T) => readonly FieldInput[],
  aliasFieldsOf: (item: T) => readonly FieldInput[],
): readonly T[] {
  const primary = filterItems(items, query, fieldsOf);
  if (primary.length > 0) return primary;
  if (normalizeText(query).length < ALIAS_MIN_QUERY_CHARS) return primary;
  return filterItems(items, query, aliasFieldsOf);
}

/** 别名兜底的最小查询长度（归一化后字符数）：单字查询不触发别名（ADR-129 §2.5） */
export const ALIAS_MIN_QUERY_CHARS = 2;

/** 名称相似度（对齐服务端 `ai_tools::pokedex::name_similarity`，ADR-129 D4）：
 * 包含关系 → `1000 + min(字符数)`；否则**字符集 Jaccard ×100**（交集/并集）。 */
export function nameSimilarity(name: string, needle: string): number {
  const a = normalizeText(name);
  const b = normalizeText(needle);
  if (!a || !b) return 0;
  if (a.includes(b) || b.includes(a)) return 1000 + Math.min([...a].length, [...b].length);
  const setA = new Set([...a]);
  const setB = new Set([...b]);
  let intersection = 0;
  for (const ch of setA) if (setB.has(ch)) intersection += 1;
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : Math.floor((intersection * 100) / union);
}

/** 「你是不是要找」最低分（对齐服务端 `NEAR_NAME_MIN_SCORE`）。 */
export const SUGGEST_MIN_SCORE = 34;

/** 建议条数上限（对齐服务端 `NEAR_NAME_LIMIT`）。 */
export const SUGGEST_LIMIT = 5;

/**
 * 未命中时的近似名称建议（ADR-129 D4，本地计算，离线可用）。
 * 排序：分数降序 → 同分按名称升序；过滤低于 [`SUGGEST_MIN_SCORE`]。
 */
export function suggestNames(
  candidates: readonly string[],
  query: string,
  limit: number = SUGGEST_LIMIT,
): string[] {
  const needle = normalizeText(query);
  if (!needle) return [];
  const hits: Array<{ name: string; score: number }> = [];
  const seen = new Set<string>();
  for (const name of candidates) {
    if (!name || seen.has(name)) continue;
    const score = nameSimilarity(name, needle);
    if (score < SUGGEST_MIN_SCORE) continue;
    seen.add(name);
    hits.push({ name, score });
  }
  hits.sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return hits.slice(0, limit).map((h) => h.name);
}

/** 清空字段编译缓存（测试用；生产无需调用） */
export function clearSearchCache(): void {
  compileCache.clear();
  pinyinMap = null;
  tradMap = null;
}
