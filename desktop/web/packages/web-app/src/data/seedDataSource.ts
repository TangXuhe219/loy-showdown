/**
 * 种子数据源（JSON 直读 + 内存缓存）
 *
 * 遵循 ADR-023：Web 端直读 JSON 文件，跳过 WASM SQLite。
 * 所有种子数据（精灵、技能、属性克制、术语等）首次加载后永久内存缓存。
 *
 * ✅ 符合 L1-001（高层依赖低层，低层不感知高层）
 * ✅ 符合 L1-002（目录分层清晰，属于数据层）
 * ✅ 符合 ADR-023（JSON 直读 + 双轨数据源架构）
 * ✅ 符合 ADR-Web-013（Web-Native 数据层）
 */

import { canonicalSkillName } from './skillNameFixes';

// ── 缓存存储 ──
const cache = new Map<string, unknown>();
/** 在途请求（同一 URL 并发只发一次；失败即移除以便重试） */
const inflight = new Map<string, Promise<unknown>>();

/** 加载 JSON 数据（带内存缓存） */
async function loadJson<T>(url: string): Promise<T> {
  if (cache.has(url)) return cache.get(url) as T;
  // 2026-11-22：**在途请求去重**。此前只缓存已完成的 Promise ⇒ `preloadAll()` 与页面各自的
  // `loadPets()` 并发时会对同一个 5MB `pets.json` 发两次请求（羁绊排行页首屏慢的直接原因）。
  const pending = inflight.get(url);
  if (pending) return pending as Promise<T>;
  const task = (async () => {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Failed to load ${url}: ${response.status}`);
    const data = await response.json();
    cache.set(url, data);
    return data as T;
  })();
  inflight.set(url, task);
  try {
    return await task;
  } finally {
    inflight.delete(url);
  }
}

/**
 * 加载可选 JSON（失败返回 null）。
 *
 * 2026-08-25 新增：skill_effects.json / trait_effects.json 为新增种子文件，
 * 旧版部署数据（public/data 无这两个文件）时 404 必须容错（返回 null），
 * 调用方据此置空 effects，详情页效果区块自动隐藏，保证向后兼容不阻塞。
 */
async function loadJsonOptional<T>(url: string): Promise<T | null> {
  try {
    return await loadJson<T>(url);
  } catch {
    return null;
  }
}

// ── 运行时覆盖层（ADR-207 · 单文件种子热更）──
// 桌面端（Windows）在启动时注册「读取本地热更缓存」的 loader；Web 端不注册，行为与
// 今日完全一致（Web 侧热更 = 替换服务器上的同名静态文件，天然免发版）。
// 注入式而非平台分叉：共享源码只有一份加载顺序（覆盖层 → 内置副本），见 L1-016。
export type SeedJsonOverride = () => Promise<unknown | null>;

const seedOverrides = new Map<string, SeedJsonOverride>();

/** 注册/替换某种子文件的运行时覆盖 loader（传 null 注销）。 */
export function registerSeedJsonOverride(fileName: string, loader: SeedJsonOverride | null): void {
  if (loader) seedOverrides.set(fileName, loader);
  else seedOverrides.delete(fileName);
}

/** 可选种子加载：覆盖层优先（读不到/解析失败静默回退），其后同源静态文件。 */
async function loadSeedJsonOptional<T>(fileName: string): Promise<T | null> {
  const override = seedOverrides.get(fileName);
  if (override) {
    try {
      const data = await override();
      if (data) return data as T;
    } catch {
      // 覆盖层失败不阻断：回退构建期副本（首启/离线/缓存损坏）。
    }
  }
  return loadJsonOptional<T>(`${DATA_PREFIX}${fileName}`);
}

// ── 种子数据接口 ──
export interface PetFormData {
  pokedex_no: number;
  pet_name: string;
  form_name: string;
  primary_type: string;
  secondary_type: string | null;
  // ... 其他字段在 Phase 1 逐步补全
  [key: string]: unknown;
}

export interface SkillData {
  id: number;
  name: string;
  type: string;
  /**
   * 威力：可能为纯数字、null，或结构化对象（fixed/variable，见 skillCatalog.parsePower）。
   * 此处保持宽松声明，解析逻辑在 skillCatalog 数据层收口。
   */
  power: number | Record<string, unknown> | null;
  energy_cost: number;
  // ... 其他字段在 Phase 1 逐步补全
  [key: string]: unknown;
}

export interface TypeChartEntry {
  attacking_type: string;
  defending_type: string;
  multiplier: number;
}

export interface ResonanceMagicData {
  item_id: number;
  name: string;
  description: string;
  [key: string]: unknown;
}

/**
 * 技能结构化效果条目（对齐 skill_effects.json，源表 skill_effects）。
 * 2026-08-25 新增：Flutter v51 结构化效果（effect_label + effect_text + effect_types）
 * 的种子 JSON 导出，供技能详情页按条目展示（对齐 Flutter SkillDetailPopup）。
 */
export interface SkillEffectData {
  /** 16 位 skill_uid（与 skills.json 的 skill_uid 关联） */
  skill_uid: string;
  index: number;
  label: string;
  text: string;
  /** 效果类型标记，如 ["counter"] */
  types: string[];
}

/**
 * 特性结构化效果条目（对齐 trait_effects.json，源表 trait_effects）。
 * 2026-08-25 新增：供特性详情页按条目展示（对齐 Flutter TraitEffect）。
 */
export interface TraitEffectData {
  /** 16 位 trait_uid（与 pets.json form.trait_uid 关联） */
  trait_uid: string;
  index: number;
  label: string;
  text: string;
  types: string[];
}

/**
 * 数据包清单（对齐 manifest.json 关键字段）。
 * 2026-08-25 新增：对局上传回填 pack_id/pack_version 的真实数据源。
 */
export interface PackManifest {
  /** 数据包 ID（如 loy_showdown_v1，区别于 pack_family_id） */
  pack_id?: string;
  /** 数据包版本（字符串，如 2.0.32） */
  pack_version?: string;
  /** 构建 ID（如 20260809045455，版本变更判据） */
  build_id?: string;
  [key: string]: unknown;
}

/**
 * 术语词条原始结构（对齐 term_glossaries.json 实际字段）。
 *
 * 注意：JSON 顶层 key 为 `terms`（非 `term_glossaries`），
 * seedDataSource.loadTermGlossaries() 返回的 Promise 类型
 * 声明为 `{ terms: TermGlossaryData[] }`。
 */
export interface TermGlossaryData {
  uid: string;
  term: string;
  description: string;
  category: string;
  source?: string;
  official_desc_id?: number | null;
  /** JSON 字符串化的 string[]，如 `["毒","poison"]` */
  alias?: string | null;
  icon_path?: string | null;
  display_group?: string | null;
  /** 0 或 1，1 = 真实名词（PVE 专用为 0） */
  is_real_term?: number | null;
  related_uids?: string | null;
  created_at?: number;
  updated_at?: number;
  [key: string]: unknown;
}

/**
 * wiki「培养参考」使用率条目（ADR-093；对齐 training_reference.json）。
 * share = count / 10000（每形态×场景 10000 样本池的携带/养成比例）。
 */
export interface TrainingUsageItem {
  id: number;
  name: string;
  count: number;
  share: number;
}

/** 单场景（pvp / world）使用分布 */
export interface TrainingSceneEntry {
  sample: number;
  skills: TrainingUsageItem[];
  natures: TrainingUsageItem[];
  talents: TrainingUsageItem[];
  bloods: TrainingUsageItem[];
}

/** 单形态培养参考（scenes.pvp 消费于对方技假设口径中间层） */
export interface TrainingFormEntry {
  wiki_name?: string;
  /** 对齐产物（采集器按 game_base_conf_id/名字接入的我方形态标识） */
  ours?: {
    form_uid?: string;
    pet_name?: string;
    form_name?: string;
    family_id?: string;
  };
  scenes: {
    pvp?: TrainingSceneEntry;
    world?: TrainingSceneEntry;
  };
  [key: string]: unknown;
}

/** training_reference.json 顶层结构（tools/fetch_bwiki_training_reference.py 产出） */
export interface TrainingReferenceData {
  schema_version: number;
  generated_at: string;
  source: Record<string, unknown>;
  labels: Record<string, Record<string, { name?: string; detail?: string }>>;
  forms: Record<string, TrainingFormEntry>;
  by_form_uid: Record<string, string>;
  by_pet_name: Record<string, string>;
  [key: string]: unknown;
}

/**
 * 技能/特性 id→名权威表（ADR-210/211/212）。
 *
 * - `aliases`：id → 显示名（pak 基线 ∪ 人工 overrides）——运行时**只读它**；
 * - `unresolved`：观测到但 pak 缺失、待人工认定的 id（加载侧一律不采纳）；
 * - `traits`：200xxx 段特性名；`counterPairs`：应对 id → 基础 id（显示加「应对！」前缀）。
 */
export interface SkillIdAliasData {
  aliases?: Record<string, string>;
  traits?: Record<string, string>;
  unresolved?: Record<string, string>;
  overrides?: Record<string, string>;
  counterPairs?: Record<string, string | number>;
  provenance?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * 游戏自身技能战斗表（`SKILL_CONF` 导出的可选种子文件，2026-11-14）。
 *
 * 图鉴 `skills.json` 只覆盖当前版本约 57% 的携带技能；本表由
 * `tools/build_skills_game_conf.py` 从 pak `SKILL_CONF.json` 生成，补齐
 * `name/type/power/energyCost/category/priority`（协议 id 空间，1988 行）。
 * 消费方：`protocolTruthFeed` 的技能元数据表、引擎技能面快照。
 */
export interface GameSkillConfRow {
  name?: string;
  type?: string;
  power?: number;
  energyCost?: number;
  category?: string;
  priority?: number;
  cd?: number;
  desc?: string;
}

export interface GameSkillConfData {
  schema?: number;
  source?: string;
  generated_at?: string;
  count?: number;
  element_by_dam_type?: Record<string, string>;
  skills?: Record<string, GameSkillConfRow>;
  [key: string]: unknown;
}

// ── 数据源 ──
// 2026-09-01 实测修复：Vite base='/app/' 下 public 挂载于 /app/data/，绝对路径 /data/* 404
//（本地 AI 对局 / 图鉴 / 技能等依赖 seed 数据的功能全部被阻断）。统一拼 BASE_URL 前缀。
const DATA_PREFIX = `${import.meta.env.BASE_URL}data/`;

/**
 * 读取**打包副本**（绕过运行时覆盖层）——ADR-356 热更新鲜度裁决用。
 *
 * 背景（局20 实机「噩梦纠缠能耗7」）：`seed_cache/skill_id_alias.json` 是 2026-10-20
 * 的旧副本（schema 2），把 7020420 映射成「噩梦纠缠」，而打包副本（schema 3 /
 * 2026-11-10）与游戏 SKILL_CONF 都写「冲撞」。旧实现覆盖层**无条件优先** ⇒ 旧缓存
 * 永久压住更新的打包副本，名字整批错。现在覆盖层加载器拿两份比 `updated/schema`，
 * 打包副本更新则用打包副本（L1-016 单一真相源 = 较新者）。
 */
export async function loadBundledSeedJsonOptional<T>(fileName: string): Promise<T | null> {
  return loadJsonOptional<T>(`${DATA_PREFIX}${fileName}`);
}
export const seedDataSource = {
  /** 加载所有精灵形态数据 */
  loadPets: (): Promise<{ pets: PetFormData[] }> =>
    loadJson(`${DATA_PREFIX}pets.json`),

  /** 加载所有技能数据 */
  loadSkills: async (): Promise<{ skills: SkillData[] }> => {
    const data = await loadJson<{ skills: SkillData[] }>(`${DATA_PREFIX}skills.json`);
    // 2026-11-20：图鉴 skills.json 与当前 SKILL_CONF 存在已知 id 错位（振翅/过山车…），
    // 在数据入口单点修正，避免每个消费面各修一份（用户「十个版本还在犯」）。
    return {
      ...data,
      skills: data.skills.map((s) => ({ ...s, name: canonicalSkillName(s.id, s.name) })),
    };
  },

  /** 加载属性克制表 */
  loadTypeChart: (): Promise<{ type_chart: TypeChartEntry[] }> =>
    loadJson(`${DATA_PREFIX}type_chart.json`),

  /** 加载属性定义 */
  loadTypes: (): Promise<{ types: Array<{ id: number; name_en: string; name_zh: string; color: string }> }> =>
    loadJson(`${DATA_PREFIX}types.json`),

  /** 加载共鸣魔法数据 */
  loadResonanceMagics: (): Promise<{ resonance_magics: ResonanceMagicData[] }> =>
    loadJson(`${DATA_PREFIX}resonance_magics.json`),

  /** 加载术语表（JSON 顶层 key 为 `terms`，与 term_glossaries.json 实际结构一致） */
  loadTermGlossaries: (): Promise<{ terms: TermGlossaryData[] }> =>
    loadJson(`${DATA_PREFIX}term_glossaries.json`),

  /**
   * 加载技能结构化效果条目（可选文件：旧部署数据缺失时返回 null，向后兼容）。
   * JSON 顶层 key 为 `skill_effects`。
   */
  loadSkillEffects: (): Promise<{ skill_effects: SkillEffectData[] } | null> =>
    loadJsonOptional(`${DATA_PREFIX}skill_effects.json`),

  /**
   * 加载特性结构化效果条目（可选文件：旧部署数据缺失时返回 null，向后兼容）。
   * JSON 顶层 key 为 `trait_effects`。
   */
  loadTraitEffects: (): Promise<{ trait_effects: TraitEffectData[] } | null> =>
    loadJsonOptional(`${DATA_PREFIX}trait_effects.json`),

  /**
   * 加载数据包清单（2026-08-25 新增，可选文件）。
   * 对局上传回填 pack_id/pack_version 用；旧部署数据缺失时返回 null（回退默认值）。
   */
  loadManifest: (): Promise<PackManifest | null> =>
    loadJsonOptional(`${DATA_PREFIX}manifest.json`),

  /**
   * 加载 wiki「培养参考」使用率数据（ADR-093，可选文件：旧部署缺失返回 null，
   * 对方技假设口径回退图鉴威力档）。JSON 顶层 key 为 `forms` 等。
   */
  loadTrainingReference: (): Promise<TrainingReferenceData | null> =>
    loadSeedJsonOptional<TrainingReferenceData>('training_reference.json'),

  /**
   * 加载技能/特性 id→名权威表（ADR-210/211/212 · 可选文件）。
   *
   * `aliases` = pak 基线 ∪ 人工 overrides（运行时加载面只读它）；`unresolved` 里的 id
   * 一律不采纳（V48 表完整性闸，调用方判定）。桌面与 Android **共读同一份**：
   * 桌面经由 ADR-207 单文件热更的覆盖层读缓存，Android 经 `/api/seed/` 下载后交 FFI。
   */
  loadSkillIdAlias: (): Promise<SkillIdAliasData | null> =>
    loadSeedJsonOptional<SkillIdAliasData>('skill_id_alias.json'),

  /**
   * 加载游戏自身技能战斗表（`skills_game_conf.json` · 可选文件）。
   *
   * 用途：补齐图鉴导出缺行的技能（威力/属性/能耗/先手），修「技能面少技 + 无伤害预估」。
   * 旧部署缺失该文件时返回 null（调用方按原图鉴表运行，不阻断）。
   */
  loadGameSkillConf: (): Promise<GameSkillConfData | null> =>
    loadSeedJsonOptional<GameSkillConfData>('skills_game_conf.json'),

  /** 预加载所有种子数据（首屏后异步执行） */
  preloadAll: async (): Promise<void> => {
    await Promise.all([
      seedDataSource.loadPets(),
      seedDataSource.loadSkills(),
      seedDataSource.loadTypeChart(),
      seedDataSource.loadTypes(),
      seedDataSource.loadResonanceMagics(),
      seedDataSource.loadTermGlossaries(),
      // 效果条目为可选文件（loadJsonOptional），预加载失败不阻塞
      seedDataSource.loadSkillEffects(),
      seedDataSource.loadTraitEffects(),
    ]);
  },

  /** 清除缓存（用于版本更新后强制重载） */
  clearCache: (): void => {
    cache.clear();
  },
};