/**
 * 精灵综合评价数据层（对齐 Flutter evaluation_provider + models/evaluation.dart）
 *
 * 数据源（v2 优先，旧链路兜底）：
 * 1. **v2 引擎产物** `public/data/evaluation_engine_ranking.json`（2026-10-14 综合评价
 *    引擎化重建）：Rust 生成器 `pet_rating_gen` 按 ADR-111 §4.2 双轴分池公式离线产出，
 *    覆盖全量 621 形态，带 `fingerprint`（seed 输入 sha256 前 16 位）。五维映射到既有
 *    PetEvaluation 模型（UI 不改）：物攻/魔攻 = 轴内 top3 伤害均值（damage）+ 轴内百分位
 *    （pct，null=该轴无伤害 → 排序垫底语义 = 排序值 -1）；物防/魔防耐久 = 生存回合
 *    （turns）+ 全形态池百分位；速度 = 标准配置速度值 + 全形态池百分位。
 *    solo/组队维度随旧口径退役（bestNature/teammate 恒 null）。
 * 2. **旧产物兜底** `public/data/evaluation_ranking.json`（由 scripts/sync-evaluation-data.mjs
 *    从退役 Dart 快照 assets/data/evaluation_results.json 裁剪，592/621 形态、solo/组队
 *    黑盒口径）：v2 缺失/解析失败时回落，行为不变 + console.warn 一次。
 *
 * 客户端只读展示，不执行任何计算（对齐 Flutter「离线计算 + 静态展示」架构原则）：
 * - loadEvaluations()：加载 + 防御性去重（按 petName|formName，保留物攻+魔攻总分更高者）
 * - 旧产物加载时归一化兜底：旧数据 normalizedScore 全 0 时执行 min-max 归一化（v2 不适用）
 * - loadEvaluationRanking(mode)：仅最高阶形态，按维度降序（对齐 evaluationRankingProvider）
 * - **指纹缓存**（2026-10-14，命中跳重算，对齐 realMatchup 的 matchupCache 指纹制）：
 *   产物解析/映射/去重结果与各维度排序结果按产物 `fingerprint` 缓存在模块级 Map；
 *   fingerprint 未变直接复用（不重新解析/排序/重算），产物变更 → 新 fingerprint →
 *   自然失效，无需手动清空。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-008（资源路径集中）、L1-003（百分位只在 Rust 算，
 *    前端仅映射展示）、L2-004（核心可独立单测）
 */

// ── 模型（对齐 PetEvaluation 排行字段子集） ──

/** 速度信息 */
export interface EvalSpeedInfo {
  value: number;
  /** 速度排名比例（0 最快 → 1 最慢） */
  rank: number;
  /** 百分制速度分（0-100） */
  score: number;
}

/** Solo（无队友）攻击结果 */
export interface EvalAttackSolo {
  finalScore: number;
  /** 百分制标准化分（0-100，全形态 min-max 归一化） */
  normalizedScore: number;
}

/** 组队攻击结果 */
export interface EvalAttackTeammate {
  teammatePetName: string;
  finalScore: number;
  normalizedScore: number;
}

/** 攻击能力评价（物攻/魔攻） */
export interface EvalAttack {
  solo: EvalAttackSolo;
  withTeammate?: EvalAttackTeammate | null;
  bestNature?: string | null;
  teammateNote?: string | null;
}

/** 耐久评分 */
export interface EvalDurability {
  raw: number;
  /** 百分制标准化分（0-100） */
  score: number;
}

/** 精灵综合评价记录（单形态一条） */
export interface PetEvaluation {
  petName: string;
  formName: string | null;
  pokedexNo: number;
  isHighestStage: boolean;
  speed: EvalSpeedInfo;
  physicalAttack: EvalAttack;
  magicAttack: EvalAttack;
  physicalDurability: EvalDurability;
  magicDurability: EvalDurability;
}

/** 原始 JSON 条目（snake_case，宽松类型仅本模块内部使用） */
interface RawEval {
  pet_name?: string;
  form_name?: string | null;
  pokedex_no?: number;
  is_highest_stage?: boolean;
  speed?: { value?: number; rank?: number; score?: number };
  physical_attack?: RawAttack;
  magic_attack?: RawAttack;
  physical_durability?: { raw?: number; score?: number };
  magic_durability?: { raw?: number; score?: number };
}

interface RawAttack {
  solo?: { final_score?: number; normalized_score?: number };
  with_teammate?: {
    teammate_pet_name?: string;
    final_score?: number;
    normalized_score?: number;
  } | null;
  best_nature?: string | null;
  teammate_note?: string | null;
}

// ── v2 引擎产物原始结构（evaluation_engine_ranking.json，snake_case 严格契约） ──

/** v2 单轴条目（damage=轴内 top-K 伤害均值；pct=池内百分位，null=该轴伤害 0） */
interface RawEngineAxis {
  damage?: number;
  pct?: number | null;
}

/** v2 单侧耐久条目（turns=生存回合；pct=全形态池百分位） */
interface RawEngineDurability {
  turns?: number;
  pct?: number | null;
}

interface RawEngineEntry {
  form_uid?: string;
  pet_name?: string;
  form_name?: string | null;
  pokedex_no?: number;
  is_highest_stage?: boolean;
  speed?: { value?: number; pct?: number | null };
  physical_attack?: RawEngineAxis;
  magic_attack?: RawEngineAxis;
  physical_durability?: RawEngineDurability;
  magic_durability?: RawEngineDurability;
}

interface RawEngineProduct {
  schema_version?: number;
  fingerprint?: string;
  formula?: string;
  entries?: RawEngineEntry[];
}

// ── 排序维度（对齐 Flutter EvaluationSortMode） ──

export type EvaluationSortMode = 'physicalAttack' | 'magicAttack' | 'physicalDurability' | 'magicDurability' | 'speed';

export const EVALUATION_SORT_MODES: Array<{ key: EvaluationSortMode; label: string }> = [
  { key: 'physicalAttack', label: '物攻输出' },
  { key: 'magicAttack', label: '魔攻输出' },
  { key: 'physicalDurability', label: '物防耐久' },
  { key: 'magicDurability', label: '魔防耐久' },
  { key: 'speed', label: '速度' },
];

/** 取指定排序维度的数值（对齐 Flutter _sortValue：攻击/速度用归一化分，耐久用百分制分） */
function sortValueOf(e: PetEvaluation, mode: EvaluationSortMode): number {
  switch (mode) {
    case 'physicalAttack':
      return e.physicalAttack.solo.normalizedScore;
    case 'magicAttack':
      return e.magicAttack.solo.normalizedScore;
    case 'physicalDurability':
      return e.physicalDurability.score;
    case 'magicDurability':
      return e.magicDurability.score;
    case 'speed':
      return e.speed.score;
  }
}

// ── 加载与归一化 ──

/** 顶层列表缓存（一次加载终身复用；clearEvaluationCatalogCache 可清） */
let cache: PetEvaluation[] | null = null;
/** 本次加载命中的产物指纹（v2 产物独有；旧产物链路为 null） */
let activeFingerprint: string | null = null;

/**
 * 指纹缓存（命中跳重算，对齐 realMatchup 的 matchupCache 指纹制）：
 * - v2ByFingerprint：fingerprint → 映射/去重结果（跳过 fromEngineEntry + dedupe 重算）；
 * - rankingByFingerprint：fingerprint → 各排序维度已排序结果（跳过 filter/sort 重算）。
 *
 * 以 fingerprint 为键 ⇒ 产物变更（seed 重算）自然换键失效，旧键不会被误命中；
 * 会话内不同 fingerprint 的条目量极小（每次重算一键），无需 LRU。
 */
const v2ByFingerprint = new Map<string, PetEvaluation[]>();
const rankingByFingerprint = new Map<string, Map<EvaluationSortMode, PetEvaluation[]>>();

/** 旧产物兜底告警只打一次（避免每次进页刷屏） */
let legacyFallbackWarned = false;

/** 原始 JSON → 模型（宽松字段兜底） */
function fromRaw(r: RawEval): PetEvaluation {
  const attack = (a: RawAttack | undefined): EvalAttack => ({
    solo: { finalScore: a?.solo?.final_score ?? 0, normalizedScore: a?.solo?.normalized_score ?? 0 },
    withTeammate: a?.with_teammate
      ? {
          teammatePetName: a.with_teammate.teammate_pet_name ?? '',
          finalScore: a.with_teammate.final_score ?? 0,
          normalizedScore: a.with_teammate.normalized_score ?? 0,
        }
      : null,
    bestNature: a?.best_nature ?? null,
    teammateNote: a?.teammate_note ?? null,
  });
  return {
    petName: r.pet_name ?? '未知精灵',
    formName: r.form_name ? r.form_name : null,
    pokedexNo: r.pokedex_no ?? 0,
    isHighestStage: r.is_highest_stage ?? false,
    speed: { value: r.speed?.value ?? 0, rank: r.speed?.rank ?? 0, score: r.speed?.score ?? 0 },
    physicalAttack: attack(r.physical_attack),
    magicAttack: attack(r.magic_attack),
    physicalDurability: { raw: r.physical_durability?.raw ?? 0, score: r.physical_durability?.score ?? 0 },
    magicDurability: { raw: r.magic_durability?.raw ?? 0, score: r.magic_durability?.score ?? 0 },
  };
}

/** 按 (petName, formName) 去重，保留物攻+魔攻总分更高者（对齐 Flutter _dedupe） */
function dedupe(list: PetEvaluation[]): PetEvaluation[] {
  const total = (e: PetEvaluation) => e.physicalAttack.solo.finalScore + e.magicAttack.solo.finalScore;
  const best = new Map<string, PetEvaluation>();
  const order: string[] = [];
  for (const e of list) {
    const key = `${e.petName}|${e.formName ?? ''}`;
    const existing = best.get(key);
    if (!existing) {
      best.set(key, e);
      order.push(key);
    } else if (total(e) > total(existing)) {
      best.set(key, e);
    }
  }
  return order.map((k) => best.get(k)!);
}

/** 加载时归一化兜底：对旧数据（normalizedScore 为 0）执行 min-max 归一化（对齐 Flutter _applyLoadTimeNormalization） */
function applyLoadTimeNormalization(list: PetEvaluation[]): PetEvaluation[] {
  if (list.length === 0) return list;
  let minPhys = Infinity;
  let maxPhys = -Infinity;
  let minMagi = Infinity;
  let maxMagi = -Infinity;
  let minSpeed = Infinity;
  let maxSpeed = -Infinity;
  for (const e of list) {
    const p = e.physicalAttack.solo.finalScore;
    const m = e.magicAttack.solo.finalScore;
    const s = e.speed.value;
    if (p < minPhys) minPhys = p;
    if (p > maxPhys) maxPhys = p;
    if (m < minMagi) minMagi = m;
    if (m > maxMagi) maxMagi = m;
    if (s < minSpeed) minSpeed = s;
    if (s > maxSpeed) maxSpeed = s;
  }
  const norm = (v: number, mn: number, mx: number) => (mx > mn ? ((v - mn) / (mx - mn)) * 100 : 100);
  return list.map((e) => ({
    ...e,
    speed: { ...e.speed, score: norm(e.speed.value, minSpeed, maxSpeed) },
    physicalAttack: {
      ...e.physicalAttack,
      solo: { ...e.physicalAttack.solo, normalizedScore: norm(e.physicalAttack.solo.finalScore, minPhys, maxPhys) },
      withTeammate: e.physicalAttack.withTeammate
        ? { ...e.physicalAttack.withTeammate, normalizedScore: norm(e.physicalAttack.withTeammate.finalScore, minPhys, maxPhys) }
        : null,
    },
    magicAttack: {
      ...e.magicAttack,
      solo: { ...e.magicAttack.solo, normalizedScore: norm(e.magicAttack.solo.finalScore, minMagi, maxMagi) },
      withTeammate: e.magicAttack.withTeammate
        ? { ...e.magicAttack.withTeammate, normalizedScore: norm(e.magicAttack.withTeammate.finalScore, minMagi, maxMagi) }
        : null,
    },
  }));
}

// ── v2 引擎产物映射（综合评价引擎化重建，2026-10-14） ──

/**
 * v2 条目 → PetEvaluation（UI 不改，仅字段映射；口径来源 ADR-111 §4.2）：
 * - 攻击维：`damage`（轴内 top3 伤害均值）→ solo.finalScore（去重/详情原始分消费），
 *   `pct`（轴内百分位）→ solo.normalizedScore；**pct=null（该轴伤害 0）→ -1**
 *   （该条在对应维度排序垫底的语义值）；
 * - 耐久维：`turns`（生存回合）→ raw，`pct`（全形态池百分位）→ score；
 * - 速度：`value`/`pct` 直通；`rank` v2 无对应字段（消费方现状零引用）恒 0；
 * - solo/组队维度随旧口径退役：withTeammate / bestNature / teammateNote 恒 null。
 */
function fromEngineEntry(r: RawEngineEntry): PetEvaluation {
  const attack = (a: RawEngineAxis | undefined): EvalAttack => ({
    solo: {
      finalScore: a?.damage ?? 0,
      normalizedScore: a?.pct ?? -1,
    },
    withTeammate: null,
    bestNature: null,
    teammateNote: null,
  });
  return {
    petName: r.pet_name ?? '未知精灵',
    formName: r.form_name ? r.form_name : null,
    pokedexNo: r.pokedex_no ?? 0,
    isHighestStage: r.is_highest_stage ?? false,
    speed: {
      value: r.speed?.value ?? 0,
      rank: 0,
      score: r.speed?.pct ?? -1,
    },
    physicalAttack: attack(r.physical_attack),
    magicAttack: attack(r.magic_attack),
    physicalDurability: {
      raw: r.physical_durability?.turns ?? 0,
      score: r.physical_durability?.pct ?? -1,
    },
    magicDurability: {
      raw: r.magic_durability?.turns ?? 0,
      score: r.magic_durability?.pct ?? -1,
    },
  };
}

/**
 * v2 产物 → 列表（fingerprint 指纹缓存：命中直接复用映射/去重结果，跳过重算）。
 * 返回 null = 非法产物（缺 fingerprint/entries），调用方走旧产物兜底。
 */
function fromEngineProduct(raw: RawEngineProduct | null): PetEvaluation[] | null {
  const fingerprint = typeof raw?.fingerprint === 'string' ? raw.fingerprint : '';
  const entries = raw?.entries;
  if (!fingerprint || !Array.isArray(entries)) return null;
  const hit = v2ByFingerprint.get(fingerprint);
  if (hit) return hit;
  const result = dedupe(entries.map(fromEngineEntry));
  v2ByFingerprint.set(fingerprint, result);
  return result;
}

/** 加载评价列表（顶层缓存 + v2 优先 + 旧产物兜底；文件缺失/解析失败返回空列表不阻断 UI） */
export async function loadEvaluations(): Promise<PetEvaluation[]> {
  if (cache) return cache;
  // ── v2 引擎产物优先 ──
  try {
    const resp = await fetch(`${import.meta.env.BASE_URL}data/evaluation_engine_ranking.json`, {
      cache: 'no-cache',
    });
    if (resp.ok) {
      const raw = (await resp.json()) as RawEngineProduct;
      const list = fromEngineProduct(raw);
      if (list) {
        activeFingerprint = typeof raw.fingerprint === 'string' ? raw.fingerprint : null;
        cache = list;
        return cache;
      }
    }
  } catch {
    // 落到旧产物兜底
  }
  // ── 旧产物兜底（退役 Dart 快照链路，行为不变）──
  if (!legacyFallbackWarned) {
    legacyFallbackWarned = true;
    console.warn(
      '[evaluationCatalog] v2 引擎产物（evaluation_engine_ranking.json）缺失或解析失败，回落旧产物 evaluation_ranking.json（退役 Dart 快照口径）',
    );
  }
  activeFingerprint = null;
  try {
    const resp = await fetch(`${import.meta.env.BASE_URL}data/evaluation_ranking.json`, { cache: 'no-cache' });
    if (!resp.ok) return [];
    const raw = (await resp.json()) as RawEval[];
    if (!Array.isArray(raw)) return [];
    const parsed = raw.map(fromRaw);
    const result = dedupe(parsed);
    const needsNorm = result.some((e) => e.physicalAttack.solo.normalizedScore === 0 && e.physicalAttack.solo.finalScore > 0);
    cache = needsNorm ? applyLoadTimeNormalization(result) : result;
    return cache;
  } catch {
    return [];
  }
}

/**
 * 评价排行榜：仅最高阶形态，按维度降序（对齐 Flutter evaluationRankingProvider）。
 * 返回空列表 = 数据未生成。
 *
 * v2 产物：排序结果按 fingerprint 缓存（命中跳 filter/sort 重算，对齐 matchupCache 指纹制）。
 */
export async function loadEvaluationRanking(mode: EvaluationSortMode): Promise<PetEvaluation[]> {
  const list = await loadEvaluations();
  const ranked = () =>
    list
      .filter((e) => e.isHighestStage)
      .sort((a, b) => sortValueOf(b, mode) - sortValueOf(a, mode));
  if (activeFingerprint) {
    let byMode = rankingByFingerprint.get(activeFingerprint);
    if (!byMode) {
      byMode = new Map();
      rankingByFingerprint.set(activeFingerprint, byMode);
    }
    const hit = byMode.get(mode);
    if (hit) return hit;
    const sorted = ranked();
    byMode.set(mode, sorted);
    return sorted;
  }
  return ranked();
}

/**
 * 清空顶层列表缓存（数据版本变更后强制重载）。
 * 指纹缓存无需清空：以 fingerprint 为键，产物变更自然换键失效（命中即复用）。
 */
export function clearEvaluationCatalogCache(): void {
  cache = null;
  activeFingerprint = null;
}
