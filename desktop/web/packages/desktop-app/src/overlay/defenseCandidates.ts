// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 悬浮助手「可能防御技能」候选数据（生成产物消费层）。
 *
 * 数据源：`assets/seed_data/overlay_defense_candidates.json`（随种子数据同步到
 * `public/data/`），由 `tools/gen_overlay_defense_candidates.py` 从种子库生成（禁止手改）：
 * - 形态学习面 ∩ 防御类技能；
 * - PVP 携带计数（BWIKI 10000 样本池，第三方聚合，仅作对手假设参考）；
 * - 减伤率取 `skills.defense_damage_reduction`，为 0 时按官方描述「减伤X%」兜底；
 * - 听桥/硬门的反击语义由官方描述解析（same_power / fixed）。
 *
 * 口径边界（L1-019）：携带率是**参考先验**，不是对手实际配置；协议 0x131a 技能池
 * 到达后，实际携带的防御技能优先展示并标「已观测」，候选仅作补充。
 */
import { normalizeNameForLookup } from '@web/data/petCatalog';

export interface DefenseCounterProfile {
  kind: 'same_power' | 'fixed';
  /** kind=fixed 时的固定威力（硬门 90）。 */
  power?: number;
}

export interface DefenseSkillMeta {
  type: string;
  /** 0~1（0.7 = 减伤 70%）。 */
  reduction: number;
  counter?: DefenseCounterProfile;
}

export interface DefenseCandidate extends DefenseSkillMeta {
  name: string;
  /** PVP 样本携带计数（0 = 无参考数据）。 */
  count: number;
  /** 0~1。 */
  share: number;
}

interface DefenseCandidateForm {
  petName: string;
  formName: string;
  skills: DefenseCandidate[];
}

export interface DefenseCandidateFile {
  schema_version: number;
  defense_skills: Record<string, DefenseSkillMeta>;
  forms: Record<string, DefenseCandidateForm>;
  by_name: Record<string, DefenseCandidateForm>;
}

let cache: Promise<DefenseCandidateFile | null> | null = null;
let normalizedFormIndex: Map<string, DefenseCandidateForm> | null = null;
let normalizedByNameIndex: Map<string, DefenseCandidateForm> | null = null;

/** 加载候选表（模块级 Promise 缓存；失败 → null，调用方按「无候选」降级）。 */
export function loadDefenseCandidates(): Promise<DefenseCandidateFile | null> {
  cache ??= (async () => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}data/overlay_defense_candidates.json`, {
        cache: 'no-cache',
      });
      if (!res.ok) return null;
      const data = (await res.json()) as DefenseCandidateFile;
      return data && typeof data === 'object' && data.forms ? data : null;
    } catch {
      return null;
    }
  })();
  return cache;
}

function ensureIndexes(data: DefenseCandidateFile): void {
  if (normalizedFormIndex && normalizedByNameIndex) return;
  normalizedFormIndex = new Map();
  for (const [key, value] of Object.entries(data.forms)) {
    const [pet, form = ''] = key.split('|');
    normalizedFormIndex.set(
      `${normalizeNameForLookup(pet)}|${normalizeNameForLookup(form)}`,
      value,
    );
  }
  normalizedByNameIndex = new Map(
    Object.entries(data.by_name).map(([name, value]) => [normalizeNameForLookup(name), value]),
  );
}

/**
 * 按精灵名 + 形态名取候选防御技能。
 *
 * 解析顺序：精确形态 → 同名形态并集兜底 → 空。返回的数组已按携带率/减伤排序，
 * 由生成器截断至 8 条。
 */
export function defenseCandidatesFor(
  data: DefenseCandidateFile | null,
  petName: string,
  formName: string | null | undefined,
): DefenseCandidate[] {
  if (!data || !petName) return [];
  ensureIndexes(data);
  const key = `${normalizeNameForLookup(petName)}|${normalizeNameForLookup(formName ?? '')}`;
  const exact = normalizedFormIndex?.get(key);
  if (exact) return exact.skills;
  return normalizedByNameIndex?.get(normalizeNameForLookup(petName))?.skills ?? [];
}

/** 防御技能元数据（用于把「已观测」的实际防御技能补上减伤/反击语义）。 */
export function defenseSkillMetaOf(
  data: DefenseCandidateFile | null,
  skillName: string,
): DefenseSkillMeta | null {
  if (!data || !skillName) return null;
  const direct = data.defense_skills[skillName];
  if (direct) return direct;
  const norm = normalizeNameForLookup(skillName);
  for (const [name, meta] of Object.entries(data.defense_skills)) {
    if (normalizeNameForLookup(name) === norm) return meta;
  }
  return null;
}
