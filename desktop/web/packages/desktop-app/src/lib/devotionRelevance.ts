/**
 * ADR-404 D：推断页奉献面板的显隐判据。
 *
 * 用户口径（2026-11-24）：「只有队伍里的精灵有奉献相关的特性或技能（不管是观测还是
 * 可能携带的都算）才会呈现奉献的层数统计面板。」
 *
 * 名单来源 = **引擎**（`battleDevotionRelatedNames`：声明了 `RuleCapability::Devotion` 的
 * 技能 / 特性效果实现）。本模块只做匹配，**不含任何名单字面量**（L1-018：规则事实单源）。
 * 零依赖纯函数，可单测。
 */

/** 引擎导出的奉献相关名单（`rule_export::DevotionRelatedNames` 同构）。 */
export interface DevotionRelatedNames {
  skills: string[];
  traits: string[];
}

/** 一只精灵与奉献相关的证据（`via` 即来源；用于面板 tooltip 说明「为什么显示」）。 */
export type DevotionHit =
  | { via: 'carried'; pet: string; name: string }
  | { via: 'trait'; pet: string; name: string }
  | { via: 'learnset'; pet: string; name: string };

/** 一只精灵的事实输入（名字均已归一到引擎 / 官方名）。 */
export interface DevotionPetFacts {
  /** 已观测 / 已确认携带的技能名（最硬的证据）。 */
  carried: ReadonlyArray<string>;
  /** 特性名（本体特性 + 可能的首领特性）。 */
  traits: ReadonlyArray<string>;
  /** 学习面技能名（「可能携带」）。 */
  learnset: ReadonlyArray<string>;
}

/** 规则名比对口径：去全部空白（引擎名与图鉴名在空白上偶有差异；不做繁简 / 别名猜测）。 */
export function normalizeRuleName(name: string): string {
  return name.replace(/\s+/g, '');
}

/** 证据强度：观测携带 > 特性 > 学习面（可能携带）。数值越小越硬。 */
const VIA_RANK: Record<DevotionHit['via'], number> = { carried: 0, trait: 1, learnset: 2 };

const HIT_LABEL: Record<DevotionHit['via'], string> = {
  carried: '携带',
  trait: '特性',
  learnset: '可学',
};

/** 单只精灵是否与奉献相关；无关 / 名单不可用 ⇒ null（不猜）。 */
export function devotionHitOf(
  pet: string,
  facts: DevotionPetFacts,
  names: DevotionRelatedNames | null | undefined,
): DevotionHit | null {
  if (!names || (names.skills.length === 0 && names.traits.length === 0)) return null;
  const skills = new Set(names.skills.map(normalizeRuleName));
  const traits = new Set(names.traits.map(normalizeRuleName));
  for (const s of facts.carried) {
    if (skills.has(normalizeRuleName(s))) return { via: 'carried', pet, name: s };
  }
  for (const t of facts.traits) {
    if (traits.has(normalizeRuleName(t))) return { via: 'trait', pet, name: t };
  }
  for (const s of facts.learnset) {
    if (skills.has(normalizeRuleName(s))) return { via: 'learnset', pet, name: s };
  }
  return null;
}

/**
 * 一侧队伍是否与奉献相关：任一精灵命中即相关，取**证据最硬**的一条（同强度取先出现的）。
 * 名单不可用（wasm 未就绪 / 旧包）⇒ null——调用方显式降级，不得回退成自备名单。
 */
export function sideDevotionHit(
  pets: ReadonlyArray<{ pet: string; facts: DevotionPetFacts }>,
  names: DevotionRelatedNames | null | undefined,
): DevotionHit | null {
  let best: DevotionHit | null = null;
  for (const { pet, facts } of pets) {
    const hit = devotionHitOf(pet, facts, names);
    if (hit && (!best || VIA_RANK[hit.via] < VIA_RANK[best.via])) best = hit;
  }
  return best;
}

/** 证据的人话文案（面板 tooltip：「因 特性「振奋虫心」」）。 */
export function describeDevotionHit(hit: DevotionHit): string {
  return `${HIT_LABEL[hit.via]}「${hit.name}」`;
}
