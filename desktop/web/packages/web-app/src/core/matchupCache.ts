/**
 * 对位分析结果缓存（ADR-096，2026-10-11 用户口径固化）：
 * 「进页先检查是否计算过——数据没变则复用上次结果，变了才重算」。
 *
 * 指纹构成（任一变化 → 整体失效重算）：
 * - 数据包版本：manifest.json 的 `pack_version` + `build_id`（图鉴/技能/属性表随包更新）；
 * - 算法版本：[MATCHUP_ALGO_VERSION] 常量（判定/排序/伤害口径或 wasm 引擎行为变化时手动 bump）；
 * - 主体形态：formId（页面按形态缓存）+ 模式（ideal/real）；
 * - 实战模式附加：我方阵容配置指纹 + 敌方常见配置指纹（内容 FNV-1a 哈希）。
 *
 * 存储双层：
 * - 模块级内存 Map：会话内页面往返同步命中（attackerForm 原对象直存）；
 * - localStorage LRU（上限 [MAX_PERSIST_ENTRIES] 条）：跨会话持久。行对象瘦身存储
 *   （剔除 attackerForm 大对象，反序列化按 familyId/attackerFormId 从图鉴目录回查回填；
 *   回查失败 = 目录结构已变 → 整条作废，防脏数据流入展示）。
 *
 * ✅ 符合 L1-003（纯逻辑层）、L1-013（localStorage 属本地展示缓存，无网络/DB）
 */

import { seedDataSource } from '../data/seedDataSource';
import type { PetFamily } from '../data/petCatalog';
import { analyzeAllMatchupsChunked, type MatchupChunkOptions, type MatchupResult, type MatchupSummary } from './matchupAnalyzer';
import type { SkillEntry } from '../data/skillCatalog';

/** 持久结构版本（序列化形状变化时 bump，旧条目自动作废） */
const SCHEMA_VERSION = 1;

/**
 * 算法版本：判定/排序/伤害口径或 wasm 引擎行为变化时手动 bump。
 * 2 = ADR-096（2026-10-11）：实战 HP 镜像修正 + 升级后重分桶重排 + 确1档内承伤 tie-break。
 * 3 = ADR-184（2026-10-23）：40 条特性补实 + 百分比威力通道实战接线（引擎语义变更）。
 */
export const MATCHUP_ALGO_VERSION = 3;

/** localStorage LRU 上限（ideal/real 各占一条；每条 ~100KB 量级） */
const MAX_PERSIST_ENTRIES = 12;
const STORAGE_KEY = 'loy.matchup.cache.v1';

export type MatchupMode = 'ideal' | 'real';

/** 缓存键（指纹的语义字段；pack 版本由 [packTag] 补齐） */
export interface MatchupCacheKey {
  formId: number;
  mode: MatchupMode;
  /** 实战：我方阵容配置指纹（无配置 = null） */
  subjectBuildFingerprint?: string | null;
  /** 实战：敌方常见配置指纹（实战缓存条目必然非空——配置不可用时无结果可缓存） */
  enemyBuildsFingerprint?: string | null;
}

// ── 内容指纹（FNV-1a 32bit；输入为稳定序列化串，碰撞率 2^-32 对缓存失效场景可接受，
//    且 packTag 变化同样触发失效兜底） ──

/** 稳定序列化（键排序，避免对象字面量顺序差导致指纹漂移） */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

export function fnv1a32(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** 内容指纹（稳定序列化 + FNV-1a） */
export function contentFingerprint(value: unknown): string {
  return fnv1a32(stableStringify(value));
}

// ── pack 版本（manifest 一次拉取，模块级缓存） ──

let packTagPromise: Promise<string> | null = null;

function packTag(): Promise<string> {
  packTagPromise ??= seedDataSource
    .loadManifest()
    .then((m) => (m ? `${m.pack_version ?? 'pv?'}+${m.build_id ?? 'bid?'}` : 'nopack'))
    .catch(() => 'nopack');
  return packTagPromise;
}

function fingerprintOf(key: MatchupCacheKey, pack: string): string {
  return [
    SCHEMA_VERSION,
    MATCHUP_ALGO_VERSION,
    pack,
    key.mode,
    key.formId,
    key.subjectBuildFingerprint ?? '-',
    key.enemyBuildsFingerprint ?? '-',
  ].join('|');
}

// ── 持久层（瘦身行 + LRU） ──

/** 瘦身行：剔除 attackerForm（展示用大对象，反序列化回查）与 familyName（可回查） */
type MatchupRowLite = Omit<MatchupResult, 'attackerForm' | 'familyName'>;

interface PersistEntry {
  fp: string;
  at: number;
  predators: MatchupRowLite[];
  preys: MatchupRowLite[];
  neutrals: MatchupRowLite[];
}

interface PersistShape {
  schema: number;
  entries: PersistEntry[];
}

/** localStorage 读写（全量单键；解析失败/形状不符 → 视为空） */
function readPersist(): PersistShape | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistShape;
    if (parsed.schema !== SCHEMA_VERSION || !Array.isArray(parsed.entries)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writePersist(shape: PersistShape): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(shape));
  } catch {
    // 容量满：砍半重试一次，再失败放弃本次持久化（内存层仍有效）
    try {
      shape.entries = shape.entries.slice(0, Math.ceil(shape.entries.length / 2));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(shape));
    } catch {
      /* 放弃 */
    }
  }
}

/** 内存层（会话内同步命中；值含原始 attackerForm 对象，直接可渲染） */
const memoryCache = new Map<string, MatchupSummary>();

/** 淘汰序（LRU by at）：内存按插入序近似 LRU（重写即删旧插新）；持久按 at 排序 */
function toLite(r: MatchupResult): MatchupRowLite {
  const { attackerForm: _form, familyName: _name, ...rest } = r;
  return rest;
}

/** 瘦身行回填（familyId/attackerFormId 回查图鉴目录；查不到 = 目录已变 → null） */
function fromLite(lite: MatchupRowLite, catalog: PetFamily[]): MatchupResult | null {
  const family = catalog.find((f) => f.id === lite.familyId);
  if (!family) return null;
  const form =
    lite.attackerFormId != null
      ? family.forms.find((f) => f.formId === lite.attackerFormId)
      : undefined;
  return { ...lite, familyName: family.name, attackerForm: form ?? family.mainForm };
}

function entryToSummary(entry: PersistEntry, catalog: PetFamily[]): MatchupSummary | null {
  const revive = (rows: MatchupRowLite[]): MatchupResult[] => {
    const out: MatchupResult[] = [];
    for (const lite of rows) {
      const r = fromLite(lite, catalog);
      if (r) out.push(r);
    }
    return out;
  };
  // 任一行回查失败比例异常（目录变更）→ 整条作废，防止部分行丢失造成列表残缺
  const predators = revive(entry.predators);
  const preys = revive(entry.preys);
  const neutrals = revive(entry.neutrals);
  const totalIn = entry.predators.length + entry.preys.length + entry.neutrals.length;
  const totalOut = predators.length + preys.length + neutrals.length;
  if (totalIn !== totalOut) return null;
  return { predators, preys, neutrals };
}

/**
 * 读缓存：内存层同步可命中则跳过持久层；未命中读 localStorage。
 * 返回 null = 无可用缓存（调用方应计算）。
 */
export async function loadMatchupCache(key: MatchupCacheKey, catalog: PetFamily[]): Promise<MatchupSummary | null> {
  const fp = fingerprintOf(key, await packTag());
  const mem = memoryCache.get(fp);
  if (mem) return mem;
  const persist = readPersist();
  const entry = persist?.entries.find((e) => e.fp === fp);
  if (!entry) return null;
  const summary = entryToSummary(entry, catalog);
  if (!summary) return null;
  memoryCache.set(fp, summary);
  return summary;
}

/**
 * 写缓存：内存层 + 持久层 LRU。pack 基准内部取 [packTag]（与读取路径同源，
 * 杜绝「存/读指纹基不一致」的错配可能）。
 */
export async function storeMatchupCache(key: MatchupCacheKey, summary: MatchupSummary): Promise<void> {
  const fp = fingerprintOf(key, await packTag());
  memoryCache.delete(fp);
  memoryCache.set(fp, summary);
  const persist = readPersist() ?? { schema: SCHEMA_VERSION, entries: [] };
  persist.entries = persist.entries.filter((e) => e.fp !== fp);
  persist.entries.push({
    fp,
    at: Date.now(),
    predators: summary.predators.map(toLite),
    preys: summary.preys.map(toLite),
    neutrals: summary.neutrals.map(toLite),
  });
  persist.entries.sort((a, b) => b.at - a.at);
  if (persist.entries.length > MAX_PERSIST_ENTRIES) {
    persist.entries = persist.entries.slice(0, MAX_PERSIST_ENTRIES);
  }
  writePersist(persist);
}

/**
 * 理想模式结果（缓存优先封装）：命中 → 直接返回上次结果；
 * 未命中 → 经 [analyzeAllMatchupsChunked] 分帧计算（链间让出主线程 + 进度回调，
 * 首次全量计算不再冻结页面）→ 落缓存 → 返回。
 * 供 PetDetailPage 使用（原为每次挂载 useMemo 全量同步重算）。
 */
export async function getIdealMatchupSummary(
  family: PetFamily,
  form: PetFamily['forms'][number],
  catalog: PetFamily[],
  skillMap: Map<number, SkillEntry>,
  opts?: MatchupChunkOptions,
): Promise<MatchupSummary> {
  const key: MatchupCacheKey = { formId: form.formId, mode: 'ideal' };
  const cached = await loadMatchupCache(key, catalog);
  if (cached) return cached;
  const computed = await analyzeAllMatchupsChunked(family, form, catalog, skillMap, opts);
  await storeMatchupCache(key, computed);
  return computed;
}
