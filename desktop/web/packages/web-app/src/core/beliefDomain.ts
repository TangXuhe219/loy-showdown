/**
 * ADR-487：信念世界合法域（`belief_domain/v1`）前端构建器（Web / Windows 共用）。
 *
 * 数据来源 = 已有图鉴/技能目录（`loadPetCatalog` / `loadSkillCatalog`，缓存单例）：
 * - 形态：过滤 `form_type === 'leader'`（首领形态不是基础物种；与 self-play/FFI 域构建同口径），
 *   按「主形态优先 + form_uid 升序」排序（使 `by_species` 首形态 = 主形态，三端一致）；
 * - 技能：`skillEntryToSnapSkill` 单点转 `BattleSkillSpec` 形状（补 `id = name`）；
 * - 学习面：`form.skills` 链接按 `skillId` 映射到目录技能名（同 id 去重保序）；
 * - **不计算**初始能量/能量上限/初始生命%——这些引擎规则推导值由 wasm 侧
 *   `BeliefWorldDomain::from_input` 经 `TraitRegistry` 单点求得（L1-018，宿主禁止自算）。
 *
 * 本模块纯函数可单测；`loadAdvisorBeliefWorkerPayload` 主窗与 Worker init 共用同一份
 * 序列化结果（避免两侧域不一致）。配置默认 `enabled=true, k=3`；可用 localStorage
 * `advisor_belief_disabled=1` 显式关闭（回滚位；配置缺省在 Rust 侧仍为 false）。
 */
import { loadPetCatalog, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import { skillEntryToSnapSkill } from './teamToWasm';
import { assetUrl } from '../utils/assetPath';

export const BELIEF_DOMAIN_SCHEMA = 'belief_domain/v1';

export interface BeliefDomainFormJson {
  form_uid: string;
  species: string;
  base_stats: number[];
  types: string[];
  trait_name: string | null;
  learnable_skills: string[];
}

export interface BeliefDomainJson {
  schema: string;
  version: string;
  forms: BeliefDomainFormJson[];
  skills: Array<Record<string, unknown>>;
}

/** 主窗与 Worker 共用的军师信念多世界配置（JSON 串；缺省 K=3）。 */
export function advisorBeliefConfigJsonForHost(): string {
  let enabled = true;
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('advisor_belief_disabled') === '1') {
      enabled = false;
    }
  } catch {
    /* localStorage 不可用 ⇒ 保持默认 */
  }
  return JSON.stringify(enabled ? { enabled: true, k: 3 } : { enabled: false });
}

/** 纯函数：图鉴 + 技能目录 → `belief_domain/v1` 载荷（不可构建返回 null）。 */
export function buildBeliefDomainPayload(
  families: PetFamily[],
  skills: SkillEntry[],
): BeliefDomainJson | null {
  const skillById = new Map<number, SkillEntry>();
  for (const s of skills) skillById.set(s.id, s);

  const entries: Array<{ isPrimary: boolean; uid: string; form: PetFormEntry }> = [];
  for (const family of families) {
    for (const form of family.forms ?? []) {
      if ((form.formType ?? '') === 'leader') continue;
      const uid = (form.formUid ?? '').trim();
      if (!uid) continue;
      entries.push({ isPrimary: !!form.isPrimaryForm, uid, form });
    }
  }
  if (entries.length === 0) return null;
  entries.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    if (a.uid === b.uid) return 0;
    return a.uid < b.uid ? -1 : 1;
  });

  const forms: BeliefDomainFormJson[] = entries.map(({ uid, form }) => {
    const seen = new Set<number>();
    const learnable: string[] = [];
    for (const link of form.skills ?? []) {
      if (seen.has(link.skillId)) continue;
      seen.add(link.skillId);
      const skill = skillById.get(link.skillId);
      if (skill?.name) learnable.push(skill.name);
    }
    const types = [form.primaryType, form.secondaryType].filter(
      (t): t is string => typeof t === 'string' && t.trim() !== '',
    );
    const bs = form.baseStats;
    const traitName =
      typeof form.trait?.name === 'string' && form.trait.name.trim() !== ''
        ? form.trait.name
        : null;
    return {
      form_uid: uid,
      species: form.petName,
      base_stats: [bs.hp, bs.attack, bs.magicAttack, bs.defense, bs.magicDefense, bs.speed],
      types,
      trait_name: traitName,
      learnable_skills: learnable,
    };
  });

  const skillJson = skills.map((s) => ({
    id: s.name,
    ...skillEntryToSnapSkill(s),
  }));

  return {
    schema: BELIEF_DOMAIN_SCHEMA,
    // 版本锚（审计用）：形态/技能数量可区分数据版本；精确 db_hash 由原生端/未来数据包提供。
    version: `web-catalog:${forms.length}f:${skills.length}s`,
    forms,
    skills: skillJson,
  };
}

export interface AdvisorBeliefWorkerPayload {
  domainJson: string;
  configJson: string;
  /** 可选先验包（`prior_bundle/v1`；Web 与主窗同源；Tauri 跳过与 `installBundledPrior` 同口径）。 */
  priorJson?: string;
}

/** 可选先验包文本（与 `battleCore.ts::installBundledPrior` 同路径同跳过规则）。 */
async function loadBundledPriorJson(): Promise<string | undefined> {
  try {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return undefined;
    const url = assetUrl('data/prior.json');
    if (!url) return undefined;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return undefined;
    const text = await res.text();
    return text.trim() ? text : undefined;
  } catch {
    return undefined;
  }
}

let payloadPromise: Promise<string | null> | null = null;

/**
 * 主窗与 Worker init 共用的载荷（`domainJson` + `configJson` + 可选 `priorJson`；构建失败 ⇒
 * null，两侧同时保持单世界旧行为——不静默只在一侧启用）。
 */
export function loadAdvisorBeliefWorkerPayload(): Promise<AdvisorBeliefWorkerPayload | null> {
  if (!payloadPromise) {
    payloadPromise = (async () => {
      try {
        const [families, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
        const payload = buildBeliefDomainPayload(families, skills);
        return payload ? JSON.stringify(payload) : null;
      } catch {
        return null;
      }
    })();
  }
  return payloadPromise.then(async (domainJson) => {
    if (!domainJson) return null;
    const priorJson = await loadBundledPriorJson();
    return {
      domainJson,
      configJson: advisorBeliefConfigJsonForHost(),
      ...(priorJson ? { priorJson } : {}),
    };
  });
}

/** 测试用：清空载荷缓存。 */
export function __resetBeliefDomainCacheForTests(): void {
  payloadPromise = null;
}
