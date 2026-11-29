/**
 * 首页统一搜索（精灵 / 技能 / 名词 / 队伍 单一搜索框）——2026-11-22 首页 IA 重排 v2 拍板落码。
 *
 * 语义（样稿定稿 home-layout-preview.html 屏① 搜索下拉 + 「查看全部结果」落点）：
 * - 精灵 / 技能：复用 `core/globalSearch` 单关键词口径（与图鉴/工具搜索同源，L2-011）；
 * - 名词（术语）：词条名 + 别名命中（termGlossary，跳 /terms/:uid）；
 * - 队伍：队伍名命中 **或含某只精灵**（对齐旧「搜索队伍（含某只精灵）」语义），
 *   命中精灵时回传 matchedPetName 供「N 只 · 含迪莫」元信息。
 *
 * 消费方：`components/home/HomeSearchBar`（下拉预览，分组限量）与
 * `pages/SearchResultsPage`（统一结果页，全量分组）——两处共用本模块，禁止各写一份。
 */
import { performGlobalSearchByTerms, type PetSearchHit } from '../core/globalSearch';
import { normalizeText } from '../core/search/searchCore';
import { loadPetCatalog, type PetFamily } from './petCatalog';
import { loadSkillCatalog, type SkillEntry } from './skillCatalog';
import { loadTermGlossaryList, type TermGlossary } from './termGlossary';
import { loadTypeSearchAliases, type TypeSearchAliases } from './typeSearchAliases';
import { loadTeams, type Team } from './teamStore';

/** 队伍命中（含元信息：编成数 + 命中精灵名） */
export interface TeamSearchHit {
  team: Team;
  /** 有精灵的槽位数 */
  count: number;
  /** 经精灵名命中时为该精灵名（队伍名命中时为 null） */
  matchedPetName: string | null;
}

/** 统一搜索四分区结果 */
export interface HomeSearchResults {
  pets: PetSearchHit[];
  skills: SkillEntry[];
  terms: TermGlossary[];
  teams: TeamSearchHit[];
}

export const EMPTY_HOME_SEARCH: HomeSearchResults = { pets: [], skills: [], terms: [], teams: [] };

/** 名词（术语）命中：词条名 + 别名（归一化子串，与 SearchCore 口径一致） */
export function searchTerms(query: string, terms: readonly TermGlossary[]): TermGlossary[] {
  const q = normalizeText(query);
  if (!q) return [];
  return terms.filter(
    (t) =>
      normalizeText(t.term).includes(q) ||
      t.alias.some((a) => normalizeText(a).includes(q)),
  );
}

/** 队伍命中：队伍名 或 任一槽位精灵名（随机槽无名不参与） */
export function searchTeams(query: string, teams: readonly Team[]): TeamSearchHit[] {
  const q = normalizeText(query);
  if (!q) return [];
  const hits: TeamSearchHit[] = [];
  for (const team of teams) {
    const count = team.slots.filter((s) => s.pet).length;
    if (normalizeText(team.name).includes(q)) {
      hits.push({ team, count, matchedPetName: null });
      continue;
    }
    const pet = team.slots.find((s) => s.pet && normalizeText(s.pet.name).includes(q));
    if (pet?.pet) hits.push({ team, count, matchedPetName: pet.pet.name });
  }
  return hits;
}

interface SearchCatalogs {
  families: PetFamily[];
  skills: SkillEntry[];
  terms: TermGlossary[];
  /** 属性英文键 → 中文名/「X系」别名（ADR-430；可选数据，缺失时退化为仅英文键匹配） */
  typeAliases: TypeSearchAliases;
}

let catalogPromise: Promise<SearchCatalogs> | null = null;

function loadSearchCatalogs() {
  catalogPromise ??= Promise.all([
    loadPetCatalog(),
    loadSkillCatalog(),
    loadTermGlossaryList(),
    loadTypeSearchAliases().catch(() => ({} as TypeSearchAliases)),
  ]).then(([families, skills, terms, typeAliases]) => ({ families, skills, terms, typeAliases }));
  return catalogPromise;
}

/**
 * 执行统一搜索（四分区）。目录内部缓存（petCatalog / skillCatalog / termGlossary 各自有缓存层）。
 * 任一目录加载失败时该分区置空（不整体失败，L1-019 显式降级）。
 */
export async function searchHomeAll(query: string): Promise<HomeSearchResults> {
  const q = query.trim();
  if (!q) return EMPTY_HOME_SEARCH;
  let cats: SearchCatalogs;
  try {
    cats = await loadSearchCatalogs();
  } catch {
    return EMPTY_HOME_SEARCH;
  }
  const core = performGlobalSearchByTerms([q], cats.families, cats.skills, {
    // 与工具 Hub 同口径：中文属性名/「水系」参与精灵分区匹配（ADR-430）
    typeNamesOf: (type) => cats.typeAliases[type] ?? [],
  });
  return {
    pets: core.pets,
    skills: core.skills,
    terms: searchTerms(q, cats.terms),
    teams: searchTeams(q, loadTeams()),
  };
}
