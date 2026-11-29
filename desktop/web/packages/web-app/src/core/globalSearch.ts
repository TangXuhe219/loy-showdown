/**
 * 全局模糊搜索（精灵 / 特性 / 技能三分区）—— 匹配与排序口径来自统一搜索核心（ADR-121）。
 *
 * 分区：精灵（pet_name/type/form_name）/ 特性（trait_name/trait_description，同名去重）/
 * 技能（name/description）。
 *
 * 匹配语义（ADR-382，2026-11-22 用户拍板）：
 * - **默认严格交集（AND）**：每个条件都必须命中该条记录；不再「AND 全空自动回退 OR」。
 *   自动回退会让同一查询在不同分区语义不同，用户无法从条件标签推断结果来源；
 *   需要放宽时由调用方显式传 `loose: true`（并集），并在 UI 上给出可见标识。
 * - 归一化（全角/零宽/繁简/大小写/空白）与拼音（全拼 + 首字母 + 多音字）由核心统一提供。
 *
 * 技能同名去重（ADR-382）：`skills.json` 存在 30 组同名技能（多为同描述不同 id，含
 * 9xxxxxx 学习面 id），结果按 `name + description` 去重，保留分数最高的那条。
 *
 * 属性名匹配（ADR-430，2026-11-29）：种子数据 `primary_type` 是**英文键**（water/grass…），
 * 中文属性名只在展示层由 `getTypeName` 翻译。只比英文键会让「水」这类属性查询零命中，
 * 故调用方可注入 `typeNamesOf`（英文键 → 中文名 / 「水系」等别名），与英文键同优先级参与匹配。
 *
 * 历史：本文件曾自带一份弱归一化（仅小写+去空白）与自写 matchLevel，与 multiConditionSearch
 * 形成两套口径（同一查询在两处结果不同）；ADR-121 起全部上收核心。
 *
 * ✅ 符合 L1-001（纯逻辑层，无 UI 依赖）、L2-004（核心可独立测试）、L1-016（口径唯一实现）
 */
import { petAvatarUrl, type PetFamily } from '../data/petCatalog';
import type { SkillEntry } from '../data/skillCatalog';
import {
  ALIAS_MIN_QUERY_CHARS,
  matchLevel,
  normalizeText,
  parseKeywords,
  scoreItem,
  type KeywordMode,
  type ScoredField,
} from './search/searchCore';

/** 精灵搜索结果（对齐 Flutter PetSearchResult） */
export interface PetSearchHit {
  familyId: number;
  petName: string;
  /** 命中的形态名（多关键词时回退主形态，对齐 Flutter 语义） */
  formName: string;
  iconUrl: string | null;
  type: string;
  matchedFormIndex: number;
}

/** 特性搜索结果（对齐 Flutter TraitSearchResult） */
export interface TraitSearchHit {
  traitName: string;
  traitDescription: string;
  familyId: number;
  formIndex: number;
}

/** 全局搜索结果（对齐 Flutter SearchResults 三分区） */
export interface GlobalSearchResults {
  pets: PetSearchHit[];
  traits: TraitSearchHit[];
  skills: SkillEntry[];
}

const EMPTY: GlobalSearchResults = { pets: [], traits: [], skills: [] };

/** 显式条件搜索的可选参数 */
export interface GlobalSearchTermOptions {
  /**
   * 并集（任一命中）模式：仅在 UI 上显式开启「放宽」时传入。
   * 默认 false = 严格交集（每个条件都要命中）。
   */
  loose?: boolean;
  /**
   * 精灵分区**主字段零命中**时，用该家族的全部社区俗称重跑一遍（ADR-129 两轮制；
   * 与图鉴列表页 `filterItemsWithAlias` / 服务端 `/social/lineups` 同口径）。
   */
  aliasFieldsOf?: (family: PetFamily) => readonly string[];
  /**
   * 属性英文键 → 可搜索名称（中文名 / 「水系」等，ADR-430）。
   * 缺省时不启用别名，仅按英文键匹配（保持纯函数无数据依赖，便于单测）。
   */
  typeNamesOf?: (type: string) => readonly string[];
}

/** 条件词归一化：归一化 + 去空 + 去重（保序） */
function normalizeTerms(terms: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of terms) {
    const norm = normalizeText(raw ?? '');
    if (norm && !out.includes(norm)) out.push(norm);
  }
  return out;
}

/**
 * 按「显式条件词」执行全局搜索（工具 Hub / 图鉴多条件）。
 *
 * [terms] 为已添加的条件词列表（每条来自一次「搜索/添加条件」），语义默认严格交集；
 * `options.loose = true` 时退化为并集（任一命中）。
 */
export function performGlobalSearchByTerms(
  terms: readonly string[],
  families: PetFamily[],
  skills: SkillEntry[],
  options: GlobalSearchTermOptions = {},
): GlobalSearchResults {
  const keywords = normalizeTerms(terms);
  if (keywords.length === 0) return EMPTY;
  const mode: KeywordMode = options.loose ? 'or' : 'and';
  const aliasFieldsOf = options.aliasFieldsOf;
  const typeNamesOf = options.typeNamesOf;

  /**
   * 属性字段（英文键 + 本地化别名，ADR-430）：中文属性名不是「另一个字段」，
   * 而是同一属性字段的别名，故与英文键同优先级（1），不额外抬升排序权重。
   */
  const typeFieldsOf = (type: string): ScoredField[] => {
    const fields: ScoredField[] = [[type, 1]];
    for (const name of typeNamesOf?.(type) ?? []) fields.push([name, 1]);
    return fields;
  };

  // ── 1. 精灵（pet_name 0 / type 1 / form_name 2）──
  const scorePets = (kws: readonly string[], m: KeywordMode) => {
    const hits: Array<{ hit: PetSearchHit; score: number }> = [];
    for (const family of families) {
      const fields: ScoredField[] = [[family.name, 0]];
      const main = family.mainForm;
      fields.push(...typeFieldsOf(main.primaryType));
      if (main.secondaryType) fields.push(...typeFieldsOf(main.secondaryType));
      const allFormNames = family.forms.map((f) => f.formName || f.petName);
      for (const n of allFormNames) fields.push([n, 2]);

      const score = scoreItem(fields, kws, m);
      if (score === null) continue;

      // matchedForm：单关键词时取首个命中形态；多关键词回退主形态（对齐 Flutter）。
      // 2026-11-24：默认停**主形态**，禁止写死 forms[0]——11-22 补形态后部分族系的
      // forms[0] 是「首领形态」（如白金独角兽→伊里斯），搜索结果会显示首领化形态。
      const mainIdx = family.forms.indexOf(main);
      let matchedFormIndex = mainIdx >= 0 ? mainIdx : 0;
      if (kws.length === 1) {
        const kw = kws[0];
        const byName = matchLevel(family.name, kw) !== null;
        // 属性命中（含中文别名）时锁定主形态——否则会误走「按形态名找」的回落逻辑
        const byType = [main.primaryType, main.secondaryType]
          .filter((tp): tp is string => Boolean(tp))
          .some((tp) => typeFieldsOf(tp).some(([text]) => (text ? matchLevel(text, kw) !== null : false)));
        if (!byName && !byType) {
          const idx = family.forms.findIndex((f) => matchLevel(f.formName || f.petName, kw) !== null);
          matchedFormIndex = idx >= 0 ? idx : 0;
        }
      }
      const form = family.forms[matchedFormIndex] ?? main;
      hits.push({
        hit: {
          familyId: family.id,
          petName: form.petName,
          formName: form.formName ?? '',
          iconUrl: petAvatarUrl(family.name, form),
          type: form.primaryType,
          matchedFormIndex,
        },
        score: score.score,
      });
    }
    hits.sort((a, b) => a.score - b.score);
    return hits;
  };
  let petHits = scorePets(keywords, mode);

  // ── 1b. 精灵 · 社区俗称兜底（两轮制：主字段零命中且任一条件词 ≥2 字才参与）──
  if (
    petHits.length === 0 &&
    aliasFieldsOf &&
    keywords.some((kw) => kw.length >= ALIAS_MIN_QUERY_CHARS)
  ) {
    const scoreByAlias = (kws: readonly string[], m: KeywordMode) => {
      const hits: Array<{ hit: PetSearchHit; score: number }> = [];
      for (const family of families) {
        const aliases = aliasFieldsOf(family);
        if (aliases.length === 0) continue;
        const fields: ScoredField[] = aliases.map((a) => [a, 0]);
        const score = scoreItem(fields, kws, m);
        if (score === null) continue;
        const form = family.mainForm ?? family.forms[0];
        const mainIdx = family.forms.indexOf(family.mainForm);
        hits.push({
          hit: {
            familyId: family.id,
            petName: form.petName,
            formName: form.formName ?? '',
            iconUrl: petAvatarUrl(family.name, form),
            type: form.primaryType,
            matchedFormIndex: mainIdx >= 0 ? mainIdx : 0,
          },
          score: score.score,
        });
      }
      hits.sort((a, b) => a.score - b.score);
      return hits;
    };
    petHits = scoreByAlias(keywords, mode);
  }

  // ── 2. 特性（trait_name 0 / trait_description 1；同名去重）──
  const scoreTraits = () => {
    const seenTraitNames = new Set<string>();
    const hits: Array<{ hit: TraitSearchHit; score: number }> = [];
    for (const family of families) {
      family.forms.forEach((form, formIndex) => {
        const trait = form.trait;
        if (!trait || seenTraitNames.has(trait.name)) return;
        const score = scoreItem(
          [
            [trait.name, 0],
            [trait.description ?? '', 1],
          ],
          keywords,
          mode,
        );
        if (score === null) return;
        seenTraitNames.add(trait.name);
        hits.push({
          hit: {
            traitName: trait.name,
            traitDescription: trait.description ?? '',
            familyId: family.id,
            formIndex,
          },
          score: score.score,
        });
      });
    }
    hits.sort((a, b) => a.score - b.score);
    return hits;
  };
  const traitHits = scoreTraits();

  // ── 3. 技能（name 0 / description 1；同名同描述去重，ADR-382）──
  const scoreSkills = () => {
    const hits: Array<{ skill: SkillEntry; score: number }> = [];
    for (const skill of skills) {
      const score = scoreItem(
        [
          [skill.name, 0],
          [skill.description ?? '', 1],
        ],
        keywords,
        mode,
      );
      if (score === null) continue;
      hits.push({ skill, score: score.score });
    }
    hits.sort((a, b) => a.score - b.score);
    const seen = new Set<string>();
    const deduped: Array<{ skill: SkillEntry; score: number }> = [];
    for (const hit of hits) {
      const key = `${hit.skill.name}\u0000${hit.skill.description ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(hit);
    }
    return deduped;
  };
  const skillHits = scoreSkills();

  return {
    pets: petHits.map((e) => e.hit),
    traits: traitHits.map((e) => e.hit),
    skills: skillHits.map((e) => e.skill),
  };
}

/**
 * 字符串查询入口（兼容旧调用方）：按符号分词（空格/逗号/分号/顿号）拆成条件词，
 * 再走 [performGlobalSearchByTerms]（默认严格交集）。
 */
export function performGlobalSearch(
  query: string,
  families: PetFamily[],
  skills: SkillEntry[],
  aliasFieldsOf?: (family: PetFamily) => readonly string[],
): GlobalSearchResults {
  return performGlobalSearchByTerms(parseKeywords(query), families, skills, { aliasFieldsOf });
}
