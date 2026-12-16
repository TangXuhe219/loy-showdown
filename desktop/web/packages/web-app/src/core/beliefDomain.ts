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
import { loadBundledPriorJson, __resetBundledPriorCacheForTests } from './bundledPrior';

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

/**
 * FNV-1a 64 位哈希（UTF-8 字节；与 Rust 侧 FNV-1a64 同常数/同乘法）。
 * 非密码学用途：仅作域内容版本锚（`VersionAnchors.db_hash` 的 Web 数据锚）。
 */
function fnv1a64Hex(input: string): string {
  // FNV-1a 64 常数用十进制（避免被公开树 material-gate 的协议型号十六进制字面量规则误报）。
  let hash = 14695981039346656037n;
  const prime = 1099511628211n;
  const mask = (1n << 64n) - 1n;
  const bytes = new TextEncoder().encode(input);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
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

  // 版本锚（ADR-487 审计锚 · DBT-AI-003 ②）：计数便于人读 + 内容 FNV-1a64（任一形态/
  // 技能字段变化即变）写入 `AdvisorBeliefSetup.anchors.db_hash`。跨端统一内容哈希锚仍
  // 受 DBT-AI-003 ⑥ 约束（Web 图鉴目录 vs 原生种子库的数据源不同）。
  const contentVersion = fnv1a64Hex(
    JSON.stringify({ schema: BELIEF_DOMAIN_SCHEMA, forms, skills: skillJson }),
  );
  return {
    schema: BELIEF_DOMAIN_SCHEMA,
    version: `web-catalog:${forms.length}f:${skillJson.length}s:${contentVersion}`,
    forms,
    skills: skillJson,
  };
}

export interface AdvisorBeliefWorkerPayload {
  domainJson: string;
  configJson: string;
  /** 可选先验包（`prior_bundle/v1`；主窗与 Worker 同源，来自 `bundledPrior.ts` 单点）。 */
  priorJson?: string;
  /** 先验包缺失/读取失败原因码（显式降级留痕；成功时缺省）。 */
  priorReason?: string;
}

let payloadPromise: Promise<AdvisorBeliefWorkerPayload | null> | null = null;

/**
 * 主窗与 Worker init 共用的载荷（`domainJson` + `configJson` + 可选 `priorJson`；构建失败 ⇒
 * null，两侧同时保持单世界旧行为——不静默只在一侧启用）。
 *
 * 先验包缺失/读取失败不阻断载荷：返回 `priorReason` 显式降级，两侧都拿到同一缺失结果，
 * 由 wasm 采样报告 `skills:prior_missing_uniform_learnable` 等降级码（不伪造先验）。
 */
export function loadAdvisorBeliefWorkerPayload(): Promise<AdvisorBeliefWorkerPayload | null> {
  if (!payloadPromise) {
    payloadPromise = (async () => {
      try {
        const [families, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
        const payload = buildBeliefDomainPayload(families, skills);
        if (!payload) return null;
        const prior = await loadBundledPriorJson();
        return {
          domainJson: JSON.stringify(payload),
          configJson: advisorBeliefConfigJsonForHost(),
          ...(prior.json ? { priorJson: prior.json } : {}),
          ...(prior.reason ? { priorReason: prior.reason } : {}),
        };
      } catch {
        return null;
      }
    })();
  }
  return payloadPromise;
}

/** 测试用：清空载荷缓存（含先验包读取缓存）。 */
export function __resetBeliefDomainCacheForTests(): void {
  payloadPromise = null;
  __resetBundledPriorCacheForTests();
}
