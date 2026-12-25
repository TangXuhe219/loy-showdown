/**
 * 精灵六维评级数据层（ADR-111 §2 契约消费端）
 *
 * 数据源：public/data/pet_dimension_scores.json + skill_scores.json
 * （由 `cargo run -p data-pipeline --bin pet_rating_gen` 从 assets/seed_data 生成，
 * sync-seed-data.mjs 构建时同步——Rust Core 单源公式产物，客户端零计算）。
 *
 * 特性维不在本数据内（社区聚合，服务端实时，见 api/traitQuiz.ts；
 * 客户端合并规则 = 本模块 mergeTraitIntoDims：特性分缺失 → 维度 null → 灰态，
 * 禁止以 0 分顶替，ADR-111 §2.2）。
 *
 * ✅ 符合 L1-001（数据层独立）、L1-008（资源路径集中）、L2-004（核心可独立单测）
 */

import { canonicalSkillGameId } from './skillNameFixes';

// ── 模型（对齐生成器 pet_rating_gen 产物 schema） ──

/**
 * 公式五维百分制分（0-100）。
 * 参照系：输出/耐久/速度/技能 = 全形态池百分位（自校准）；**属性 = 组合宇宙
 * 百分位**（171 属性组合固定参照系，ADR-131——新形态入池不挪动既有属性分）。
 */
export interface PetDimensionScores {
  formUid: string;
  petName: string;
  formName: string;
  dims: {
    output: number;
    durability: number;
    speed: number;
    type: number;
    skill: number;
    /** 综合总分（公式五维加权归一，特性维缺席；-1 = 旧产物缺字段）。 */
    composite: number;
  };
  detail: {
    outputPhysical: number;
    outputMagical: number;
    durabilityPhysTurns: number;
    durabilityMagicTurns: number;
    /** 耐久两端单独算的分数（全形态池各自百分位；2026-10-14 均值口径批，
     * 雷达耐久行旁备注分列消费；旧产物缺字段 → 0 不展示）。 */
    durabilityPhysPct: number;
    durabilityMagicPct: number;
    /** 耐久薄弱侧（两侧生存回合差 ≥1.4 倍时 'physical' | 'magic'，null = 均衡；
     * 雷达偏科角标消费；旧产物缺字段 → null 不角标）。 */
    durabilityWeakSide: string | null;
    typeWeaknesses: string[];
    typeResists: string[];
    skillTop4: Array<{ id: number; name: string; score: number }>;
    skillCoverage: number;
  };
}

/** 技能分支分（应对成功/失败、明/暗；2026-10-25 用户拍板双分展示）。 */
export interface SkillScoreVariant {
  utility: number;
  score: number;
  /** 同能耗白板锚合模比（1.00 = 标准模型）。 */
  templateRatio: number | null;
}

export interface SkillScoreVariants {
  counterFail: SkillScoreVariant | null;
  counterSuccess: SkillScoreVariant | null;
  light: SkillScoreVariant | null;
  dark: SkillScoreVariant | null;
}

/** 全技能评分行（技能 Tab 角标 + 评分体系可见面）。 */
export interface SkillScoreEntry {
  id: number;
  name: string;
  category: string;
  /** 百分位 0-100（排名语义；1.00 合模的技能也可能排高分）。 */
  score: number;
  utility: number;
  /** 合模比 = 效用 ÷ 同能耗真白板锚（1.00 = 标准模型；null = 无锚）。 */
  templateRatio: number | null;
  anchorUtility: number | null;
  variants: SkillScoreVariants;
}

const EMPTY_VARIANTS: SkillScoreVariants = {
  counterFail: null,
  counterSuccess: null,
  light: null,
  dark: null,
};

function parseVariant(raw: unknown): SkillScoreVariant | null {
  if (raw == null || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.score !== 'number' || typeof v.utility !== 'number') return null;
  return {
    score: v.score,
    utility: v.utility,
    templateRatio: typeof v.template_ratio === 'number' ? v.template_ratio : null,
  };
}

/** 原始 JSON 条目（宽松类型，仅本模块内部使用）。 */
interface RawForm {
  form_uid?: string;
  pet_name?: string;
  form_name?: string;
  dims?: Record<string, number | undefined>;
  detail?: {
    output_physical?: number;
    output_magical?: number;
    durability_phys_turns?: number;
    durability_magic_turns?: number;
    durability_phys_pct?: number;
    durability_magic_pct?: number;
    durability_weak_side?: string | null;
    type_weaknesses?: string[];
    type_resists?: string[];
    skill_top4?: Array<{ id?: number; name?: string; score?: number }>;
    skill_coverage?: number;
  };
}

/** 综合总分权重（产物根 composite_weights；Rust 常数表单源直出，禁止端侧硬编码 L1-018）。 */
export interface CompositeWeights {
  output: number;
  durability: number;
  speed: number;
  type: number;
  skill: number;
  trait: number;
}

interface RawSkill {
  id?: number;
  name?: string;
  category?: string;
  score?: number;
  utility?: number;
  template_ratio?: number;
  anchor_utility?: number;
  variants?: {
    counter_fail?: unknown;
    counter_success?: unknown;
    light?: unknown;
    dark?: unknown;
  };
}

// ── 加载（永久内存缓存，对齐 evaluationCatalog 模式） ──

let formsCache: Map<string, PetDimensionScores> | null = null;
let formsLoading: Promise<Map<string, PetDimensionScores>> | null = null;
let skillsCache: Map<number, SkillScoreEntry> | null = null;
let skillsLoading: Promise<Map<number, SkillScoreEntry>> | null = null;
/** 产物版本（generated_at_unix 字符串；ADR-115 版本锚定 seen_version 来源，未加载 → null）。 */
let skillScoresVersionCache: string | null = null;
/**
 * 产物公式元数据（formula_version + formula_meta；ADR-462 D7）。
 * 离线回退数据源：自发入口问号浮窗的公式名/常数展示（在线以服务端 summary 下发的
 * formula_meta 为准——服务端还会注入 aggregation 聚合常数块，本地产物没有）。
 */
let skillFormulaMetaCache: SkillFormulaMeta | null = null;
/** 综合权重（随产物加载一次；null = 产物缺字段/未加载 → 综合排序回落五维 composite）。 */
let compositeWeightsCache: CompositeWeights | null = null;

/** 公式元数据（与 api/skillFeedback.ts 的 SkillFormulaMeta 同构；本模块不 import API 层，防环）。 */
export interface SkillFormulaMeta {
  name?: string;
  version?: number;
  summary?: string;
  constants?: Record<string, number>;
  terms?: Record<string, string>;
}

function fromRaw(r: RawForm): PetDimensionScores | null {
  if (!r.form_uid) return null;
  const d = r.dims ?? {};
  return {
    formUid: r.form_uid,
    petName: r.pet_name ?? '',
    formName: r.form_name ?? '',
    dims: {
      output: d.output ?? 0,
      durability: d.durability ?? 0,
      speed: d.speed ?? 0,
      type: d.type ?? 0,
      skill: d.skill ?? 0,
      composite: d.composite ?? -1,
    },
    detail: {
      outputPhysical: r.detail?.output_physical ?? 0,
      outputMagical: r.detail?.output_magical ?? 0,
      durabilityPhysTurns: r.detail?.durability_phys_turns ?? 0,
      durabilityMagicTurns: r.detail?.durability_magic_turns ?? 0,
      durabilityPhysPct: r.detail?.durability_phys_pct ?? 0,
      durabilityMagicPct: r.detail?.durability_magic_pct ?? 0,
      durabilityWeakSide: r.detail?.durability_weak_side ?? null,
      typeWeaknesses: r.detail?.type_weaknesses ?? [],
      typeResists: r.detail?.type_resists ?? [],
      skillTop4: (r.detail?.skill_top4 ?? []).map((s) => ({
        id: s.id ?? 0,
        name: s.name ?? '',
        score: s.score ?? 0,
      })),
      skillCoverage: r.detail?.skill_coverage ?? 0,
    },
  };
}

/** 形态评级表（formUid → 行；数据缺失/加载失败 → 空 Map，调用方按无数据渲染）。 */
export function loadPetDimensionScores(): Promise<Map<string, PetDimensionScores>> {
  if (formsCache) return Promise.resolve(formsCache);
  if (!formsLoading) {
    formsLoading = fetch(`${import.meta.env.BASE_URL}data/pet_dimension_scores.json`, {
      cache: 'no-cache',
    })
      .then((resp) => (resp.ok ? resp.json() : { forms: [] }))
      .then((data: { forms?: RawForm[]; composite_weights?: Record<string, number | undefined> }) => {
        const map = new Map<string, PetDimensionScores>();
        for (const raw of data.forms ?? []) {
          const row = fromRaw(raw);
          if (row) map.set(row.formUid, row);
        }
        const w = data.composite_weights;
        if (w && ['output', 'durability', 'speed', 'type', 'skill', 'trait'].every((k) => typeof w[k] === 'number')) {
          compositeWeightsCache = {
            output: w.output as number,
            durability: w.durability as number,
            speed: w.speed as number,
            type: w.type as number,
            skill: w.skill as number,
            trait: w.trait as number,
          };
        }
        formsCache = map;
        return map;
      })
      .catch(() => {
        formsCache = new Map();
        return formsCache;
      });
  }
  return formsLoading;
}

/** 全技能评分表（skillId → 行）。 */
export function loadSkillScores(): Promise<Map<number, SkillScoreEntry>> {
  if (skillsCache) return Promise.resolve(skillsCache);
  if (!skillsLoading) {
    skillsLoading = fetch(`${import.meta.env.BASE_URL}data/skill_scores.json`, {
      cache: 'no-cache',
    })
      .then((resp) => (resp.ok ? resp.json() : { skills: [] }))
      .then((data: { skills?: RawSkill[]; generated_at_unix?: number; formula_version?: number; formula_meta?: SkillFormulaMeta }) => {
        if (typeof data.generated_at_unix === 'number') {
          skillScoresVersionCache = String(data.generated_at_unix);
        }
        // 产物元数据（formula_version + formula_meta；ADR-462 D7 同批产物起携带）。
        if (data.formula_meta && typeof data.formula_meta === 'object') {
          skillFormulaMetaCache = {
            ...data.formula_meta,
            version: data.formula_meta.version ?? data.formula_version,
          };
        }
        const map = new Map<number, SkillScoreEntry>();
        // 2026-12-25：评分表按协议 id 归一键（与 skillCatalog 同口径）。
        // 产物里同一技能可能新旧两行（如 7999160/7070280），优先保留协议 id 行。
        const protocolKeys = new Set<number>();
        for (const s of data.skills ?? []) {
          if (s.id == null) continue;
          const canonicalId = canonicalSkillGameId(s.id) || s.id;
          const isProtocolRow = canonicalId === s.id;
          if (protocolKeys.has(canonicalId)) continue;
          if (map.has(canonicalId) && !isProtocolRow) continue;
          if (isProtocolRow) protocolKeys.add(canonicalId);
          map.set(canonicalId, {
            id: canonicalId,
            name: s.name ?? '',
            category: s.category ?? '',
            score: s.score ?? 0,
            utility: s.utility ?? 0,
            templateRatio: typeof s.template_ratio === 'number' ? s.template_ratio : null,
            anchorUtility: typeof s.anchor_utility === 'number' ? s.anchor_utility : null,
            variants: s.variants
              ? {
                  counterFail: parseVariant(s.variants.counter_fail),
                  counterSuccess: parseVariant(s.variants.counter_success),
                  light: parseVariant(s.variants.light),
                  dark: parseVariant(s.variants.dark),
                }
              : EMPTY_VARIANTS,
          });
        }
        skillsCache = map;
        return map;
      })
      .catch(() => {
        skillsCache = new Map();
        return skillsCache;
      });
  }
  return skillsLoading;
}

// ── 合并与呈现纯函数（可单测；Android 镜像同语义） ──

/** 产物综合权重（未加载/缺字段 → null，综合排序回落五维 composite）。 */
export function getCompositeWeights(): CompositeWeights | null {
  return compositeWeightsCache;
}

/** 产物版本（skill_scores.json generated_at_unix；ADR-115 反馈版本锚定，未加载 → null）。 */
export function getSkillScoresVersion(): string | null {
  return skillScoresVersionCache;
}

/**
 * 产物公式元数据（ADR-462 D7；未加载/旧产物缺字段 → null）。
 * 离线回退数据源——在线路径一律以服务端 summary/today 下发的 formula_meta 为准
 * （服务端会注入 aggregation 聚合常数块，本地产物不含；L1-016 单一装配点）。
 */
export function getSkillFormulaMeta(): SkillFormulaMeta | null {
  return skillFormulaMetaCache;
}

/**
 * 六维综合总分（ADR-111 §4.4；Rust `pet_rating::composite_score` 镜像）：
 * 百分位加权、权重按非空维归一——特性分缺席（无票/低置信）→ 五维归一，
 * 禁止以 0 补位（与雷达灰态同一逻辑）。返回一位小数。
 */
export function compositeScoreOf(
  dims: Pick<PetDimensionScores['dims'], 'output' | 'durability' | 'speed' | 'type' | 'skill'>,
  traitScore: number | null,
  w: CompositeWeights,
): number {
  let sum =
    w.output * dims.output +
    w.durability * dims.durability +
    w.speed * dims.speed +
    w.type * dims.type +
    w.skill * dims.skill;
  let weight = w.output + w.durability + w.speed + w.type + w.skill;
  if (traitScore != null) {
    sum += w.trait * traitScore;
    weight += w.trait;
  }
  return Math.round((sum / weight) * 10) / 10;
}

/** 综合档位（锚点对齐社区评级 scoreToTier 78/60/40/22）。 */
export function compositeTierOf(score: number): 'S' | 'A' | 'B' | 'C' | 'D' {
  if (score >= 78) return 'S';
  if (score >= 60) return 'A';
  if (score >= 40) return 'B';
  if (score >= 22) return 'C';
  return 'D';
}

/** 特性社区聚合分（api/traitQuiz.ts 单特性 GET 的子集）。 */
export interface TraitDimScore {
  consensusScore: number | null;
  votes: number;
  confidence: 'low' | 'medium' | 'high' | null;
}

/** 雷达维度呈现行（六维：输出/耐久/速度/特性/技能/属性）。 */
export interface RatingRadarDim {
  key: 'output' | 'durability' | 'speed' | 'trait' | 'skill' | 'type';
  /** null = 无数据（特性拉取失败/无票 → 灰态，禁止 0 分顶替）。 */
  score: number | null;
  votes?: number;
  confidence?: TraitDimScore['confidence'];
}

/**
 * 特性维合并进五维公式分（ADR-111 §2.4）：
 * 公式五维恒有值（产物缺失时整卡按无数据处理，不进本函数）；
 * 特性维 null 直通（灰态），low 置信度附票数供角标。
 *
 * 维度顺序（用户 2026-10-13 二批拍板）：耐久（顶）→ 顺时针 技能 → 属性 →
 * 速度 → 特性 → 输出（RadarChart 首维在正顶、其余顺时针展开）。
 */
export function buildRatingRadarDims(
  scores: PetDimensionScores,
  trait: TraitDimScore | null,
): RatingRadarDim[] {
  return [
    { key: 'durability', score: scores.dims.durability },
    { key: 'skill', score: scores.dims.skill },
    { key: 'type', score: scores.dims.type },
    { key: 'speed', score: scores.dims.speed },
    {
      key: 'trait',
      score: trait?.consensusScore ?? null,
      votes: trait?.votes ?? 0,
      confidence: trait?.confidence ?? null,
    },
    { key: 'output', score: scores.dims.output },
  ];
}

/** 评级分档色（≥75 强势绿 / 45~74 中位橙黄 / <45 短板警示；色值由调用方映射 tokens）。 */
export function ratingTierOf(score: number): 'strong' | 'mid' | 'weak' {
  if (score >= 75) return 'strong';
  if (score >= 45) return 'mid';
  return 'weak';
}
