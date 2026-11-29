/**
 * 术语关联实体反向查找（对齐 Flutter term_related_provider.dart）
 *
 * 根据术语（uid / officialDescId / term 名词）反向查找引用了该术语的：
 * - 关联精灵：通过特性描述（trait.description）匹配
 * - 关联技能：通过技能描述（skill.description）匹配
 *
 * 匹配轨道（对齐 Flutter v49/v52）：
 * 1. 标记匹配（精确）：`<desc_id=xxx>`（官方术语）/ `<term_uid=xxx>`（所有术语）
 * 2. 术语名词匹配：仅 term.term 本身（v49 起不再用 alias），长度 ≥ 2 且含中文字符
 *    （alias 混入程序标识符如 BuffType.poison，参与匹配会误命中）
 *    轨道 3（buff/debuff 方向性核心词，如"物攻+"/"速度-"）已实现（2026-08-26 移植 Flutter v52）。
 *
 * 结果约束（对齐 Flutter term_related_provider v49/v50）：
 * - 精灵仅保留最高阶物种：链顶点（isChainFinal）或含首领形态（等价 Pet.isHighestStage）
 * - 普通形态仅保留主默认形态（isPrimaryForm）；首领形态豁免该过滤、独立遍历
 *
 * ✅ 符合 L1-001（数据层独立）、L1-002（数据层收口）
 */
import { isLeaderForm, loadPetCatalog, type PetFamily, type PetFormEntry } from '../data/petCatalog';
import { loadSkillCatalog, type SkillEntry } from '../data/skillCatalog';
import type { TermGlossary } from '../data/termGlossary';

/** 命中的具体效果条目（对齐 Flutter TraitEffect/SkillEffect 的 effectText 承载） */
export interface TermMatchedEffect {
  /** 效果标签（如「电」「火系」） */
  label: string;
  /** 效果正文（可能含术语标记，UI 用 TermRichText 渲染） */
  text: string;
}

/** 关联精灵命中 */
export interface TermRelatedPet {
  family: PetFamily;
  form: PetFormEntry;
  /** 命中特性名（说明精灵的哪个特性引用了该术语） */
  traitName: string;
  /** 命中的具体效果条目：非 null = 多效果容器特性命中（如「稀兽花宝」）；null = 整条描述匹配的普通命中 */
  matchedEffect: TermMatchedEffect | null;
}

/** 关联技能命中 */
export interface TermRelatedSkill {
  skill: SkillEntry;
  /** 命中的具体效果条目：非 null = 多效果容器技能命中（如「折射」）；null = 整条描述/技能名匹配 */
  matchedEffect: TermMatchedEffect | null;
}

/** 关联实体结果 */
export interface TermRelatedEntities {
  pets: TermRelatedPet[];
  skills: TermRelatedSkill[];
}

/** 是否含中文字符（对齐 Flutter containsChinese：过滤英文/程序标识符） */
function containsChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

/**
 * 后缀→方向符号映射（按 key 长度从长到短排序，顺序敏感——
 * 长后缀必须先匹配，否则短后缀会提前截断核心词）。
 * 对齐 Flutter term_keyword_utils.dart suffixDirMap（v52）。
 */
const SUFFIX_DIR_MAP: Array<[string, string[]]> = [
  ['百分比增加', ['+']],
  ['次数增加', ['+']],
  ['次数减少', ['-']],
  ['增加', ['+']],
  ['降低', ['-']],
  ['减少', ['-']],
  ['翻倍', ['×2', '*2', '2倍']],
];

/**
 * 从 buff/debuff 术语名词中提取方向性核心词（轨道 3）。
 * 示例：'物攻增加' → ['物攻+']；'连击翻倍' → ['连击×2', '连击*2', '连击2倍']。
 * 对齐 Flutter extractDirectionalCoreKeywords（v52）。
 */
function extractDirectionalKeywords(termName: string): string[] {
  for (const [suffix, dirs] of SUFFIX_DIR_MAP) {
    if (termName.endsWith(suffix) && termName.length > suffix.length) {
      const core = termName.substring(0, termName.length - suffix.length);
      return dirs.map((d) => `${core}${d}`);
    }
  }
  return [];
}

/** 构建匹配关键词（标记 + 名词 + 方向性核心词；对齐 Flutter termRelatedEntitiesProvider v52） */
function buildKeywords(term: TermGlossary): string[] {
  const keywords: string[] = [];
  if (term.officialDescId != null) keywords.push(`<desc_id=${term.officialDescId}>`);
  keywords.push(`<term_uid=${term.uid}>`);
  if (term.term.length >= 2 && containsChinese(term.term)) keywords.push(term.term);
  // 轨道 3：buff/debuff 术语的方向性核心词（如 '物攻+' / '速度-'）
  if (term.group === 'buff' || term.group === 'debuff') {
    for (const kw of extractDirectionalKeywords(term.term)) {
      if (kw.length >= 2 && containsChinese(kw)) keywords.push(kw);
    }
  }
  return keywords;
}

/** 文本是否命中任一关键词 */
function matches(text: string, keywords: string[]): boolean {
  return keywords.some((k) => text.includes(k));
}

/**
 * 反向查找引用了该术语的精灵（特性匹配）与技能（技能匹配）。
 * 匹配优先级：单条结构化效果正文（容器命中，携带 matchedEffect）→ 整条描述/名称（普通命中）。
 * 精灵结果仅保留最高阶物种的主默认形态（普通形态）+ 首领形态（对齐 Flutter v49 约束）。
 */
export async function findTermRelatedEntities(
  term: TermGlossary,
): Promise<TermRelatedEntities> {
  const [catalog, skills] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
  const keywords = buildKeywords(term);

  // ── 关联精灵：遍历最高阶物种的特性（单条效果优先，退回整条描述）──
  // v49/v50 对齐 Flutter term_related_provider（L148-224）：
  //   1. 物种级：仅最高阶物种 —— 链顶点 `isChainFinal` 或含首领形态（= Flutter pet.isHighestStage，
  //      避免护主犬家族展示护主犬/音速犬，只展示风暴战犬）；
  //   2. 普通形态：仅主默认形态 `isPrimaryForm`（如鸭吉吉 6 个变种只展示「蓬松的样子」）；
  //   3. 首领形态：`isPrimaryForm` 恒为 false，豁免该过滤、独立分支遍历（全部展示）；
  //   4. 容器特性 `isEffectContainer`：逐条 effect 匹配，命中条目各自入列
  //      （去重键含 effect.index，同形态不同语义效果不互相吞并）。
  // 2026-09-14 修复（用户报告 Bug：术语关联精灵出现非最高阶形态）：
  // 原实现以 `family.id`（图鉴条目 id，**链上每物种各自独立**）为去重键、取「命中子集内」最大 stage，
  // 与 filterHighestStageLearners 同源缺陷 —— 共享同一 family_id 的进化链
  // （如 family_41 = 小草虫 st1 / 草衣虫 st2 / 花衣蝶 st3）被拆成 3 组，低阶物种也过筛；
  // 且未做 isPrimaryForm 收敛（依赖 UI 层补偿）。
  const pets: TermRelatedPet[] = [];
  const seenPetKeys = new Set<string>();
  /** 匹配单个形态的特性，命中即入列（去重键：家族 id + 形态 id [+ 效果序号]） */
  const matchTrait = (family: PetFamily, form: PetFormEntry): void => {
    const trait = form.trait;
    if (!trait) return;
    if (trait.isEffectContainer && trait.effects.length > 0) {
      for (const effect of trait.effects) {
        if (!matches(effect.text, keywords)) continue;
        const key = `${family.id}|${form.formId}|${effect.index}`;
        if (seenPetKeys.has(key)) continue;
        seenPetKeys.add(key);
        pets.push({
          family,
          form,
          traitName: trait.name,
          matchedEffect: { label: effect.label, text: effect.text },
        });
      }
      return;
    }
    if (!matches(trait.description, keywords)) return;
    const key = `${family.id}|${form.formId}`;
    if (seenPetKeys.has(key)) return;
    seenPetKeys.add(key);
    pets.push({ family, form, traitName: trait.name, matchedEffect: null });
  };
  for (const family of catalog) {
    // v49：仅最高阶物种（链顶点，或含首领形态）
    if (!(family.isChainFinal === true || family.forms.some(isLeaderForm))) continue;
    // 普通形态：仅主默认形态
    for (const form of family.forms) {
      if (isLeaderForm(form) || !form.isPrimaryForm) continue;
      matchTrait(family, form);
    }
    // 首领形态：豁免 isPrimaryForm 过滤
    for (const form of family.forms) {
      if (!isLeaderForm(form)) continue;
      matchTrait(family, form);
    }
  }

  // ── 关联技能：单条效果优先，退回技能描述/技能名匹配 ──
  // 技能名命中（用术语名词轨道）：技能名含术语名词即视为体现该机制，
  // 解决"技能描述不含术语名词"的关联缺失（如术语"过载" → 技能"过载回路"，
  // 其描述为"回合结束自己返场…"，不含"过载"字样，但技能名含之）。
  // 关联影响面极小：558 个技能名中仅个别含术语名词，且语义相关。
  // v51 对齐：技能同样按单条效果匹配拆容器命中（如「折射」按系别追加效果）。
  const skillHits = skills
    .map((skill): TermRelatedSkill | null => {
      const hitEffect = skill.effects.find((e) => matches(e.text, keywords));
      if (hitEffect) {
        return { skill, matchedEffect: { label: hitEffect.label, text: hitEffect.text } };
      }
      if ((skill.description && matches(skill.description, keywords)) || matches(skill.name, keywords)) {
        return { skill, matchedEffect: null };
      }
      return null;
    })
    .filter((s): s is TermRelatedSkill => s !== null);

  return {
    pets,
    skills: skillHits,
  };
}
