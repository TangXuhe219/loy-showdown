/**
 * 羁绊排行页面的**纯展示逻辑**（ADR-384）。UI 只渲染，排序/过滤/格式化在此实现并可单测
 * （L1-003 / L2-004）。
 *
 * 口径提示：
 * - 热度是**服务端算的当期相对值**，本模块只做排序与格式化，绝不重算（L1-016 / L1-018）；
 * - `viewCountCapped` 时人数展示 `100+`（语义「≥100」，不是精确值）；
 * - 榜首名次用服务端 `heatRank`（并列按 familyId 升序稳定），排序切换只重排视图不改名次。
 */
import type { GameRankFamily, HeatComposition, GameRankEntry } from '../api/gameRank';
import type { PetFamily, PetFormEntry } from './petCatalog';

export type RankSortKey = 'heat' | 'viewCount' | 'top1' | 'meanScore' | 'minScore' | 'rank';

/** 排序方向（表头点击切换；名次/指标默认降序，名次列默认升序）。 */
export type RankSortDir = 'asc' | 'desc';

/** 可选排序键（窄屏排序下拉/表头共用；顺序即展示顺序）。 */
export const RANK_SORT_KEYS: RankSortKey[] = [
  'heat',
  'viewCount',
  'top1',
  'meanScore',
  'minScore',
  'rank',
];

/** 综合分四段构成 → 固定顺序与字段键（图例、堆叠条共用单源）。 */
export const COMPOSITION_PARTS: Array<{
  key: keyof HeatComposition;
  weight: number;
  /** i18n 键：`game_rank_factor_<key>` */
  i18nKey: string;
}> = [
  { key: 'population', weight: 0.3, i18nKey: 'game_rank_factor_population' },
  { key: 'top1', weight: 0.3, i18nKey: 'game_rank_factor_top1' },
  { key: 'mean', weight: 0.25, i18nKey: 'game_rank_factor_mean' },
  { key: 'min', weight: 0.15, i18nKey: 'game_rank_factor_min' },
];

/**
 * 稳定排序：主键按 `dir`（默认降序）。
 *
 * 同值规则：
 * - `heat`：按族系 id 升序（与服务端 heat_rank 的并列规则一致）；
 * - 其他指标：按官方名次（否则「上榜人数」100+ 饱和时会退化成 id 顺序）。
 *
 * `rank` 键用官方 heatRank（`dir='asc'` = 第 1 名在前）。
 */
export function sortFamilies(
  list: GameRankFamily[],
  key: RankSortKey,
  dir: RankSortDir = 'desc',
): GameRankFamily[] {
  const valueOf = (f: GameRankFamily) => (key === 'rank' ? f.heatRank : f[key]);
  const out = [...list];
  out.sort((a, b) => {
    const diff = dir === 'asc' ? valueOf(a) - valueOf(b) : valueOf(b) - valueOf(a);
    if (diff !== 0) return diff;
    if (key === 'heat') return a.familyId - b.familyId;
    if (a.heatRank !== b.heatRank) return a.heatRank - b.heatRank;
    return a.familyId - b.familyId;
  });
  return out;
}

/** 搜索：匹配「家族名」或 `#族系id`（用户可能只知道编号）；空词返回全量。 */
export function filterFamilies(list: GameRankFamily[], term: string): GameRankFamily[] {
  const q = term.trim().toLowerCase();
  if (!q) return list;
  const asNumber = q.match(/^#?(\d+)$/);
  if (asNumber) {
    const id = Number(asNumber[1]);
    return list.filter((f) => f.familyId === id);
  }
  return list.filter((f) => f.familyName.toLowerCase().includes(q));
}

/** 人数展示：达上限时 `100+`（服务端上限 100，语义「≥100」）。 */
export function formatMemberCount(f: Pick<GameRankFamily, 'viewCount' | 'viewCountCapped'>): string {
  if (f.viewCount <= 0) return '0';
  return f.viewCountCapped ? `${f.viewCount}+` : String(f.viewCount);
}

/** 千分位整数（分数、名次等）。 */
export function formatInt(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return Math.round(v).toLocaleString('zh-CN');
}

/** 平均分：保留 1 位小数（分数分布差异在个位数，整数会抹掉信息）。 */
export function formatMean(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return '—';
  return v.toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** 热度：保留 1 位小数（0~100 区间，整数步长太大）。 */
export function formatHeat(v: number): string {
  return v.toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** 名次变化展示（正 = 前进）：`↑3` / `↓2` / `—`（持平）/ 首期 null → `''`。 */
export function formatRankDelta(delta: number | null): string {
  if (delta === null) return '';
  if (delta === 0) return '—';
  return delta > 0 ? `↑${delta}` : `↓${Math.abs(delta)}`;
}

/** 上榜明细：`sort1`=击杀 / `sort2`=场次（协议副指标，缺省显 `—`）。 */
export function formatEntryExtra(e: GameRankEntry): { kills: string; games: string } {
  return { kills: formatInt(e.sort1), games: formatInt(e.sort2) };
}

/** 族系头像索引：pokedexNo（唯一形态编号）→ 该形态 + 其家族（只用于取头像）。 */
export interface FamilyAvatarHit {
  family: PetFamily;
  form: PetFormEntry;
}

/**
 * 用既有精灵图鉴（`loadPetCatalog()` 产物）建 pokedex → 形态索引。
 *
 * 单源说明：**不复用服务端给的名字**做查询键（名字有变体/别名），只用 `pokedexNo`（协议/图鉴同源编号）；
 * 服务端返回的 `familyName` 才是展示名（权威），此处只解决「头像长什么样」。
 *
 * 取形口径：**每族系只登记代表形态 = `family.mainForm`**（isPrimaryForm → default → first，
 * 见 petCatalog），禁止按 `forms[0]` 取「第一个形态」——形态数组顺序不稳定：
 * 2026-11-22 补 58 形态（pak 1.112）把 `leader|首领形态` 插在数组首位，于是「岚鸟家族」解析成
 * 霜翼领主（首领形态）、「白金独角兽家族」解析成伊里斯（首领形态），而这两个首领形态的 pak
 * 头像还是占位图（黑衣人）⇒ 榜单行显示黑衣人（2026-11-23 用户反馈）。
 * 实测：按 mainForm 解析时 216/218 族系与榜单显示名一致（余 2 为 Ⅴ/X 罗马数字写法差异）。
 */
export function buildPokedexIndex(catalog: PetFamily[]): Map<number, FamilyAvatarHit> {
  const index = new Map<number, FamilyAvatarHit>();
  for (const family of catalog) {
    const form = family.mainForm ?? family.forms[0];
    if (!form) continue;
    const no = form.pokedexNo || family.id;
    if (!index.has(no)) index.set(no, { family, form });
  }
  return index;
}

/** 解析某榜单行应显示哪个形态头像；图鉴未收录（服务端 nameResolved=false 或编号缺失）返回 null。 */
export function resolveAvatar(
  index: Map<number, FamilyAvatarHit>,
  row: Pick<GameRankFamily, 'pokedexNo' | 'nameResolved'>,
): FamilyAvatarHit | null {
  if (!row.nameResolved || row.pokedexNo === null || row.pokedexNo === undefined) return null;
  return index.get(row.pokedexNo) ?? null;
}

/** 期次展示：`2026-11-22` → `11-22`（列表标签用）；非该格式原样返回。 */
export function shortPeriod(period: string): string {
  const m = period.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[2]}-${m[3]}` : period;
}

/** 采集时间 → 本地 `YYYY-MM-DD HH:mm`（invalid 原样返回，不猜）。 */
export function formatCapturedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
