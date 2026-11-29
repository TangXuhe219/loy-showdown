/**
 * 图鉴「多条件筛选」（家族级，领域逻辑）—— 匹配原语全部来自统一搜索核心（ADR-121）。
 *
 * 匹配规则：
 * - 关键词分割 / 归一化 / 拼音 / 多关键词口径 **一律** 走 `core/search/searchCore`（唯一实现）；
 * - 多关键词 AND：每个关键词需命中家族某字段；单关键词时「属性名（含单字别名 机/普）」不参与，
 *   避免单字属性词（如火/水/机）命中整系导致结果膨胀；
 * - 属性别名：机→机械、普→普通（仅属性精确匹配，避免单字误命中其他字段）
 * - 属性筛选（filterType）：副属性都不匹配则跳过
 * - 分组：按命中关键词数降序（全命中组优先）
 * - 社区俗称兜底（ADR-129，**仅当调用方传入 `aliasesOf`**）：俗称并入「家族名 / 形态名」那一路
 *   匹配。默认不传 → 行为与接入前完全一致；「主口径零命中才启用」的二轮语义由调用方保证
 *   （与 `filterItemsWithAlias` 同口径）。
 *
 * 历史：本文件曾自带 normalize / pinyin / matchesField / parseKeywords / filterByKeywords
 * 五套实现（与 globalSearch 各写一份，口径已有分叉）；ADR-121 起全部上收核心，本文件只保留
 * 「图鉴家族怎么组织字段、怎么归属命中（特性/技能子卡）」这层领域语义。
 *
 * ✅ 符合 L1-001（纯函数数据层，无 UI/平台依赖）、L1-016（匹配口径唯一实现）
 */
import { typeColorMap } from '@loyshowdown/shared-ui';
import { matchField } from '../core/search/searchCore';
import type { PetFamily } from './petCatalog';
import type { SkillEntry } from './skillCatalog';

// 兼容出口：既有调用方（图鉴/技能/术语/队伍列表）仍可从本模块取到统一口径原语，
// 新代码请直接 `import { filterItems, matchField } from '../core/search/searchCore'`。
export { matchField, matchField as matchesField, parseKeywords } from '../core/search/searchCore';

/** 命中字段类型（用于卡片标威胁优先级） */
export type HitField =
  | 'petName'
  | 'formName'
  | 'typeName'
  | 'traitName'
  | 'traitDescription'
  | 'skillName'
  | 'skillDescription'
  // 2026-08-25 新增：结构化效果正文（skill_effects / trait_effects_summary  | 'traitEffectText'
  | 'skillEffectText';

/** 技能命中（带学习方法标签） */
export interface SkillHit {
  skillId: number;
  name: string;
  /** 学习方法中文标签（基础/技能石/血脉传说*/
  methods: string[];
  hitKeywords: string[];
}

/** 家族级匹配结茧*/
export interface FamilyMatch {
  family: PetFamily;
  matchedCount: number;
  /** 命中的特性关键词（用于特性子卡标签） */
  traitHitKeywords: string[];
  /** 命中的技能（用于技能子卡） */
  skillHits: SkillHit[];
}

/** 匹配分组（按命中关键词数据*/
export interface MultiConditionGroup {
  matchedKeywordCount: number;
  families: FamilyMatch[];
}

/** 学习方法中文标签（对齐 Flutter UI） */
const METHOD_LABELS: Record<string, string> = {
  level_up: '基础',
  skill_stone: '技能石',
  bloodline: '血脉',
  legend: '传说',
};

/** 属性单字别名（对齐 Flutter _typeAlias：机械普通为两字，需单字简写） */
const TYPE_ALIAS: Record<string, string> = { '机': 'machine', '普': 'normal' };

/** 属性中文标签（shared-ui typeColorMap） */
function typeLabel(type: string): string {
  return typeColorMap[type as keyof typeof typeColorMap]?.label ?? type;
}

/**
 * 家族级多条件匹配失败 * 字段：家族名 / 全部形态名 / 属性（全部形态并集）/ 主形态特性名·描述 / 全部形态技能名·描述
 */
function matchFamily(
  family: PetFamily,
  skills: Map<number, SkillEntry>,
  keywords: string[],
  filterType: string | null,
  /** ADR-129 社区俗称（可选）：只在传入时并入「家族名 / 形态名」一路匹配 */
  aliasesOf?: (family: PetFamily) => readonly string[],
): FamilyMatch | null {
  // namesOnly：单词搜索时仅跳过「属性名」类匹配（属性别名 + 属性中文/英文名），
  // 防止单字属性词（如火/水/机）命中整系；特性/技能描述与效果正文不受此限制
  // （2026-09-03 用户决策：解除单词搜索对描述类文本的限制）。
  const namesOnly = keywords.length === 1;

  // 属性筛选：副属性都不匹配则跳过
  const allTypes = new Set<string>();
  for (const form of family.forms) {
    allTypes.add(form.primaryType);
    if (form.secondaryType) allTypes.add(form.secondaryType);
  }
  if (filterType && !allTypes.has(filterType)) return null;

  // 技能池（全部形态合并，/skills/:skillId 去重
  const skillPool = new Map<number, string[]>();
  for (const form of family.forms) {
    for (const link of form.skills) {
      const methods = skillPool.get(link.skillId) ?? [];
      if (!methods.includes(METHOD_LABELS[link.learnMethod] ?? link.learnMethod)) {
        methods.push(METHOD_LABELS[link.learnMethod] ?? link.learnMethod);
      }
      skillPool.set(link.skillId, methods);
    }
  }

  const trait = family.mainForm.trait;
  const allFormNames = family.forms.map((f) => f.petName).concat(family.forms.map((f) => f.formName));
  // ADR-129 俗称：只在调用方显式传入 aliasesOf 时参与（默认不传 → 无字段、无行为变化）
  const aliasNames = aliasesOf ? aliasesOf(family) : [];

  const hitKeywords: string[] = [];
  const traitHitKeywords: string[] = [];
  const skillHits: SkillHit[] = [];

  for (const kw of keywords) {
    let hit = false;

    // 属性别名（仅属性精确匹配，不进入其他字段）
    const aliasType = TYPE_ALIAS[kw];
    if (!namesOnly && aliasType) {
      if (allTypes.has(aliasType)) {
        hit = true;
        traitHitKeywords.push(kw);
      }
      if (hit) {
        hitKeywords.push(kw);
        continue;
      }
    }

    // 家族（同速同组）/ 形态名（始终匹配）；ADR-129 俗称并入此路（同属「名称」语义，
    // 不受 namesOnly 单字属性词限制，避免「火狗」这类俗称在单词查询下被误跳过）
    if (
      matchField(family.name, kw) ||
      allFormNames.some((n) => matchField(n, kw)) ||
      aliasNames.some((n) => matchField(n, kw))
    ) {
      hit = true;
    }

    // 属性名（namesOnly 跳过
    if (!namesOnly && [...allTypes].some((t) => matchField(typeLabel(t), kw))) {
      hit = true;
      traitHitKeywords.push(kw);
    }

    // 特性名（始终匹配）/ 特性描述（始终匹配）/ 特性效果正文（始终匹配）；
    // 描述类文本不受 namesOnly 限制（2026-09-03 用户决策）
    if (trait) {
      if (matchField(trait.name, kw)) {
        hit = true;
        traitHitKeywords.push(kw);
      }
      if (matchField(trait.description, kw)) {
        hit = true;
        traitHitKeywords.push(kw);
      }
      // 结构化特性效果条目（效果正文同属描述文本，单词搜索也参与）
      if (trait.effects.some((e) => matchField(e.text, kw))) {
        hit = true;
        traitHitKeywords.push(kw);
      }
    }

    // 技能名（始终匹配）/ 技能描述（始终匹配）/ 技能效果正文（始终匹配）
    for (const [skillId, methods] of skillPool) {
      const skill = skills.get(skillId);
      if (!skill) continue;
      const skillHit =
        matchField(skill.name, kw) ||
        matchField(skill.description, kw) ||
        // 结构化技能效果条目（效果正文同属描述文本，单词搜索也参与）
        skill.effects.some((e) => matchField(e.text, kw));
      if (skillHit) {
        hit = true;
        const existing = skillHits.find((s) => s.skillId === skillId);
        if (existing) {
          if (!existing.hitKeywords.includes(kw)) existing.hitKeywords.push(kw);
        } else {
          skillHits.push({ skillId, name: skill.name, methods, hitKeywords: [kw] });
        }
      }
    }

    if (hit) hitKeywords.push(kw);
  }

  if (hitKeywords.length === 0) return null;
  return {
    family,
    matchedCount: hitKeywords.length,
    traitHitKeywords,
    skillHits,
  };
}

/** 执行多条件筛选，返回按命中关键词数降序的分组 */
export function performMultiConditionSearch(
  families: PetFamily[],
  skills: SkillEntry[],
  keywords: string[],
  filterType: string | null,
  /**
   * ADR-129 社区俗称兜底（可选）：传入时俗称并入「家族名 / 形态名」一路参与匹配；
   * **默认不传 → 行为与接入前完全一致**。分组 / 归属 / 排序逻辑不随本参数改变。
   */
  aliasesOf?: (family: PetFamily) => readonly string[],
): MultiConditionGroup[] {
  if (keywords.length === 0) return [];
  const skillMap = new Map(skills.map((s) => [s.id, s]));

  const groupMap = new Map<number, FamilyMatch[]>();
  for (const family of families) {
    const m = matchFamily(family, skillMap, keywords, filterType, aliasesOf);
    if (m) {
      const list = groupMap.get(m.matchedCount) ?? [];
      list.push(m);
      groupMap.set(m.matchedCount, list);
    }
  }

  const counts = [...groupMap.keys()].sort((a, b) => b - a);
  return counts.map((count) => ({
    matchedKeywordCount: count,
    families: groupMap.get(count) ?? [],
  }));
}
