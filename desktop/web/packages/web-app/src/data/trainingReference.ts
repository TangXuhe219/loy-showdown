/**
 * wiki「培养参考」使用率数据消费层（ADR-093 · 纯函数，L1-003 / F12）
 *
 * 数据 = assets/seed_data/training_reference.json（tools/fetch_bwiki_training_reference.py
 * 从 BWIKI Module:Pets/data/TrainingReference 采集的第三方聚合样本：每形态×场景
 * 10000 样本池，skill 计数 = 携带该技能的样本数）。近似口径与收敛路径见快照
 * source 块与数据债台账 DBT-DATA-019。
 *
 * 消费边界（CORR-LINEUP-003）：只做对手假设/推荐参考，禁止回填用户槽位养成。
 */
import { typeColorMap } from '@loyshowdown/shared-ui';
import { seedDataSource, type TrainingReferenceData, type TrainingUsageItem } from './seedDataSource';

export type { TrainingReferenceData, TrainingUsageItem };

/** 快照（2.2MB）模块级 Promise 缓存：图鉴页 / 对位兜底 / 计算器多处消费，
 *  进程内只拉一次（loadTrainingReference 本身无缓存）；失败不缓存可重试。 */
let cachedPromise: Promise<TrainingReferenceData | null> | null = null;
export function loadTrainingReferenceCached(): Promise<TrainingReferenceData | null> {
  cachedPromise ??= seedDataSource.loadTrainingReference();
  return cachedPromise;
}

/** 丢弃进程内缓存（ADR-207：热更包落盘后调用，下一次读取走覆盖层拿新数据）。 */
export function resetTrainingReferenceCache(): void {
  cachedPromise = null;
}

/** 使用率排序所需技能字段（SkillEntry 结构子集；type/category/power 与图鉴口径一致） */
export interface UsageSkillLookup {
  id?: number;
  name: string;
  type: string;
  category: string;
  power: number | null;
  /** 能耗基数（SkillEntry.costBase；缺省 0）。 */
  costBase?: number;
}

/** 形态身份（PetFormEntry 可直接传入） */
export interface UsageFormKey {
  gameBaseConfId: number | null;
  formUid: string | null;
  petName?: string;
}

/** 查形态参考条目：game_base_conf_id → form_uid → pet_name 三级兜底；无命中 null */
export function getFormTrainingRef(
  data: TrainingReferenceData | null,
  form: UsageFormKey,
): TrainingReferenceData['forms'][string] | null {
  if (!data) return null;
  const byGid = form.gameBaseConfId != null ? data.forms[String(form.gameBaseConfId)] : undefined;
  if (byGid) return byGid;
  const gid = (form.formUid && data.by_form_uid[form.formUid])
    ?? (form.petName ? data.by_pet_name[form.petName] : undefined);
  return gid != null ? data.forms[gid] ?? null : null;
}

/**
 * PVP 使用率参考攻击技（对方技假设口径中间层）。
 *
 * 口径：候选 = 该形态学习面攻击技（与 topAttackSkills 同资格：威力>0 且物理/魔法）；
 * 排序 = wiki PVP 携带样本数降序（无使用数据的技能计 0 排最后，再按威力降序、
 * 名称升序保证确定性）；截断 limit。
 *
 * 返回 null = 无参考数据或零命中（调用方回退图鉴威力口径）；空数组不返回。
 */
export function topUsageAttackSkills<T extends UsageSkillLookup>(
  form: UsageFormKey & { skills: Array<{ skillId: number }> },
  data: TrainingReferenceData | null,
  skillMap: Map<number, T>,
  limit: number,
): Array<{ name: string; type_name: string; category: string; power: number }> | null {
  const ref = getFormTrainingRef(data, form);
  const usage = ref?.scenes?.pvp?.skills;
  if (!usage || usage.length === 0) return null;
  const countById = new Map<number, number>(usage.map((u: TrainingUsageItem) => [u.id, u.count]));

  const ranked: Array<{ name: string; type_name: string; category: string; power: number; count: number }> = [];
  let usageHits = 0;
  for (const link of form.skills) {
    const sk = skillMap.get(link.skillId);
    if (!sk || sk.power == null || sk.power <= 0) continue;
    if (sk.category !== 'physical' && sk.category !== 'magical') continue;
    const count = countById.get(link.skillId) ?? 0;
    if (count > 0) usageHits += 1;
    ranked.push({ name: sk.name, type_name: sk.type, category: sk.category, power: sk.power, count });
  }
  // 学习面与参考数据零交集 = 使用率无信息量，回退图鉴口径
  if (ranked.length === 0 || usageHits === 0) return null;
  ranked.sort((a, b) => b.count - a.count || b.power - a.power || a.name.localeCompare(b.name));
  return ranked.slice(0, limit).map(({ name, type_name, category, power }) => ({
    name, type_name, category, power,
  }));
}

/** 2026-10-19 用户口径：使用率前 4 携带技 + 剩余 3 个高威胁/防御候选（展示层口径）。 */
export interface UsageSkillFace {
  name: string;
  type: string;
  category: string;
  power: number;
  energyCost: number;
  count: number;
}

/**
 * 形态 PVP 使用率 → **前 4 携带技** + **剩余候选**（至多 3 个：高威力攻击 + 防御）。
 *
 * 数据口径 = `scenes.pvp.skills` 的携带样本计数（第三方聚合，DBT-DATA-019）；
 * 排序 = 计数降序 → 威力降序 → 名称升序；前 4 不足时用剩余技能按同序补齐。
 * 零使用命中 ⇒ null（调用方回落图鉴学习面，不把 0 计数冒充使用率）。
 * 候选仅展示「可能」，不冒充实际携带（L1-019）。
 */
export function usageSkillFaces<T extends UsageSkillLookup>(
  form: UsageFormKey & { skills: Array<{ skillId: number }> },
  data: TrainingReferenceData | null,
  skillMap: Map<number, T>,
  limit = 4,
): { carried: UsageSkillFace[]; candidates: UsageSkillFace[] } | null {
  const ref = getFormTrainingRef(data, form);
  const usage = ref?.scenes?.pvp?.skills;
  if (!usage || usage.length === 0) return null;
  const countById = new Map<number, number>(usage.map((u: TrainingUsageItem) => [u.id, u.count]));
  const rows: UsageSkillFace[] = [];
  for (const link of form.skills) {
    const sk = skillMap.get(link.skillId);
    if (!sk || !sk.name) continue;
    rows.push({
      name: sk.name,
      type: sk.type,
      category: sk.category,
      power: typeof sk.power === 'number' ? sk.power : 0,
      energyCost: typeof sk.costBase === 'number' ? sk.costBase : 0,
      count: countById.get(link.skillId) ?? 0,
    });
  }
  if (rows.length === 0) return null;
  if (rows.every((r) => r.count <= 0)) return null;
  rows.sort((a, b) => b.count - a.count || b.power - a.power || a.name.localeCompare(b.name));
  const carried = rows.slice(0, Math.max(1, limit));
  const used = new Set(carried.map((r) => r.name));
  const rest = rows.filter((r) => !used.has(r.name));
  // 剩余候选：高威力攻击优先（最多 2）+ 防御（最多 1），不足用剩余补到 3。
  const attacks = rest
    .filter((r) => (r.category === 'physical' || r.category === 'magical') && r.power > 0)
    .sort((a, b) => b.power - a.power);
  const defenses = rest.filter((r) => r.category === 'defense');
  const candidates: UsageSkillFace[] = [...attacks.slice(0, 2), ...defenses.slice(0, 1)];
  const seen = new Set(candidates.map((r) => r.name));
  for (const r of rest) {
    if (candidates.length >= 3) break;
    if (!seen.has(r.name)) {
      candidates.push(r);
      seen.add(r.name);
    }
  }
  return { carried, candidates: candidates.slice(0, 3) };
}

/** 性格/天分标签 → 引擎维键（snake_case，与 StatsLite 同名） */const STAT_KEY_BY_LABEL: Record<string, string> = {
  生命: 'hp', 物攻: 'attack', 魔攻: 'magic_attack',
  物防: 'defense', 魔防: 'magic_defense', 速度: 'speed',
};
/** 反向表（性格存储串/天分展示用；与 STAT_KEY_BY_LABEL 单点同步） */
const LABEL_BY_STAT_KEY: Record<string, string> =
  Object.fromEntries(Object.entries(STAT_KEY_BY_LABEL).map(([label, key]) => [key, label]));

/** 特殊血脉名（wiki labels.blood.name，非 18 属性系）→ BloodlineIcon type 键；null = 首领血脉 */
const SPECIAL_BLOODLINE_ICON: Record<string, string | null> = {
  '首领': null,
  '污染': 'special_wuran',
  '奇异': 'special_qiyi',
};

/**
 * wiki 血脉名（草 / 首领 / 奇异 …）→ BloodlineIcon 的 type 键（grass / null / special_qiyi）。
 * 18 属性系经 typeColorMap 中文 label 反查属性枚举（CORR-LINEUP-001：属性中文名单一真相源，
 * 禁止另造表）；特殊系走显式表。返回 undefined = 未知名（不渲染图标，仅文字）。
 */
export function bloodlineIconTypeOf(wikiName: string): string | null | undefined {
  if (wikiName in SPECIAL_BLOODLINE_ICON) return SPECIAL_BLOODLINE_ICON[wikiName];
  const hit = Object.values(typeColorMap).find((info) => info.label === wikiName);
  return hit ? hit.type : undefined;
}

/** 假设配装提示（ADR-093 二批，2026-10-10 用户拍板：对方侧实证按「常见配装」算） */
export interface AssumedBuildHints {
  nature_up: string;
  nature_down: string;
  talent_stats: string[];
}

/** pvp 场景常见配装解析（众数性格 + 天分 top-3；labels 解析失败的半边留空） */
function parseBuildHints(
  data: TrainingReferenceData,
  scene: TrainingReferenceData['forms'][string]['scenes']['pvp'],
): (AssumedBuildHints & { nature_name: string }) | null {
  if (!scene || scene.sample <= 0) return null;
  const hints = { nature_up: '', nature_down: '', talent_stats: [] as string[], nature_name: '' };
  const topNature = scene.natures[0];
  if (topNature) {
    hints.nature_name = data.labels?.nature?.[String(topNature.id)]?.name ?? '';
    const detail = data.labels?.nature?.[String(topNature.id)]?.detail ?? '';
    for (const part of detail.split('/').map((s) => s.trim())) {
      const key = STAT_KEY_BY_LABEL[part.replace(/[↑↓]/g, '')];
      if (!key) continue;
      if (part.includes('↑') && !hints.nature_up) hints.nature_up = key;
      if (part.includes('↓') && !hints.nature_down) hints.nature_down = key;
    }
  }
  for (const t of scene.talents.slice(0, 3)) {
    const label = data.labels?.talent?.[String(t.id)]?.name ?? '';
    const key = STAT_KEY_BY_LABEL[label];
    if (key && !hints.talent_stats.includes(key)) hints.talent_stats.push(key);
  }
  if (!hints.nature_up && !hints.nature_down && hints.talent_stats.length === 0) return null;
  return hints;
}

/**
 * PVP 常见配装（众数性格 + 天分 top-3，各 IV 60）→ 引擎假设配装提示。
 *
 * 性格取 pvp 携带数最高的一个（labels.nature.detail「速度↑ / 魔防↓」解析升/降维）；
 * 天分取 pvp 加点数 top-3（labels.talent.name 维名 → 引擎维键，语义与
 * template_resolver「3 项天分 60」同构）。无参考数据或解析失败 → null
 * （调用方走个体0/无性格保守基准）。
 */
export function wikiBuildHints(
  data: TrainingReferenceData | null,
  form: UsageFormKey,
): AssumedBuildHints | null {
  if (!data) return null;
  const ref = getFormTrainingRef(data, form);
  const parsed = parseBuildHints(data, ref?.scenes?.pvp);
  if (!parsed) return null;
  return { nature_up: parsed.nature_up, nature_down: parsed.nature_down, talent_stats: parsed.talent_stats };
}

/** 推荐链养成预置先验（ADR-093 三批：培养参考做推荐兜底） */
export interface RecommendationPriors {
  /** PVP 技能携带计数（推荐技能流行度排序） */
  skillCountById: Map<number, number>;
  /** 众数性格（中文功能存储格式用）与升/降维（引擎维键） */
  natureName: string;
  natureUp: string;
  natureDown: string;
  /** 天分 top-3（引擎维键，各 IV 60） */
  talentStats: string[];
}

/** 性格存储串（功能格式「莽撞 速度+ 魔防-」，与 team_edit_rec_nature_* / NATURE_OPTIONS 同构） */
export function natureStorageString(natureName: string, up: string, down: string): string {
  const upLabel = LABEL_BY_STAT_KEY[up] ?? '';
  const downLabel = LABEL_BY_STAT_KEY[down] ?? '';
  return [natureName, upLabel && `${upLabel}+`, downLabel && `${downLabel}-`].filter(Boolean).join(' ');
}

/**
 * 推荐链养成先验（显式推荐链专用，CORR-LINEUP-003 允许预置的两类链路才可消费）：
 * 众数性格 + 天分 top-3 + PVP 技能携带计数。无参考数据 → null（调用方走既有默认）。
 */
export function wikiRecommendationPriors(
  data: TrainingReferenceData | null,
  form: UsageFormKey,
): RecommendationPriors | null {
  if (!data) return null;
  const ref = getFormTrainingRef(data, form);
  const scene = ref?.scenes?.pvp;
  const parsed = parseBuildHints(data, scene);
  if (!parsed || !scene) return null;
  return {
    skillCountById: new Map(scene.skills.map((s) => [s.id, s.count])),
    natureName: parsed.nature_name,
    natureUp: parsed.nature_up,
    natureDown: parsed.nature_down,
    talentStats: parsed.talent_stats,
  };
}

/** wiki 常见配装汇总（「实战数据不足时的兜底」消费面：对位参考模式 / 伤害计算器快捷填充 /
 *  悬浮助手 G5 兜底；众数性格 + 天分 top-3 + 血脉众数 + 技能携带率序）。 */
export interface WikiCommonBuild {
  /** 众数性格名（解析失败空串） */
  natureName: string;
  /** 升/降维（引擎维键；解析失败空串） */
  natureUp: string;
  natureDown: string;
  /** 天分 top-3（引擎维键，各 IV 60） */
  talentStats: string[];
  /** 血脉众数（wiki 单字名：草/首领/污染/普通…；无样本 null） */
  bloodName: string | null;
  /** PVP 技能携带率降序（快照原序 top-15 截断口径，消费方自行截断） */
  skills: TrainingUsageItem[];
}

/** 当前形态的 wiki 常见配装；无 PVP 样本 → null。 */
export function wikiCommonBuild(
  data: TrainingReferenceData | null,
  form: UsageFormKey,
): WikiCommonBuild | null {
  if (!data) return null;
  const ref = getFormTrainingRef(data, form);
  const scene = ref?.scenes?.pvp;
  if (!scene || scene.sample <= 0) return null;
  const parsed = parseBuildHints(data, scene);
  const bloodName = scene.bloods[0]?.name ?? null;
  if (!parsed && !bloodName && scene.skills.length === 0) return null;
  return {
    natureName: parsed?.nature_name ?? '',
    natureUp: parsed?.nature_up ?? '',
    natureDown: parsed?.nature_down ?? '',
    talentStats: parsed?.talent_stats ?? [],
    bloodName,
    skills: scene.skills,
  };
}
