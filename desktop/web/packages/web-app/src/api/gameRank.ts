/**
 * 游戏内「羁绊排行」镜像 API（ADR-384）。
 *
 * 数据链路：游戏查询类协议（ZoneGetRankUserList 0x0491/0x0492）→ Android harvest 采集 →
 * 服务端 `/admin/game-rank/ingest` 落原始层 → 派生层（四项原始值 / 当期 min-max 归一 /
 * 综合热度 / 名次）。**客户端只消费，不在端上重算热度**（L1-003 / L1-016 / L1-018）。
 *
 * 口径（服务端同源，ADR-384 §五）：
 * - `viewCountCapped` ⇒ 人数展示 `100+`（语义「≥100」，不是精确 100）；
 * - `heat` 是**当期相对值**，跨期只比名次与原始四项；
 * - `unranked`（人数 0）= 当期无人达 5000 门槛，仍在列表中列出。
 */
import client from './client';
import { getAccessToken } from '../stores/authStore';

/**
 * 匿名预览族系数（ADR-397）：与服务端 `game_rank::ANON_PREVIEW_FAMILIES` 对齐。
 * 仅用于登录墙文案与 403 场景的兜底（正常以响应里的 `preview.limit` 为准）。
 */
export const ANON_PREVIEW_LIMIT = 10;

/**
 * 认证作用域（ADR-397）：同一 URL 的匿名预览与登录全量响应不能共用 60s 缓存。
 * 令牌存在即 `u`，否则 `a`（令牌失效时服务端按匿名返回，页面以 preview 字段为准）。
 */
function authScope(): string {
  return getAccessToken() ? 'u' : 'a';
}

/** 服务端登录墙拒绝（403）：页面据此切登录引导，而不是报错。 */
export function isForbiddenError(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status === 403;
}

/** 综合分四段（与 heat 同尺度：各段之和 = heat）。 */
export interface HeatComposition {
  population: number;
  top1: number;
  mean: number;
  min: number;
}

/** 当期归一化分母（每项 [min, max]）。 */
export interface NormRanges {
  n: [number, number];
  top1: [number, number];
  mean: [number, number];
  min: [number, number];
}

export interface GameRankWeights {
  population: number;
  top1: number;
  mean: number;
  min: number;
}

/** 榜单行（一个族系当期一行）。 */
export interface GameRankFamily {
  familyId: number;
  /** 展示名 = 该族系最高阶形态 + 「家族」；图鉴未收录时为 `族系 #id`。 */
  familyName: string;
  nameResolved: boolean;
  pokedexNo: number | null;
  viewCount: number;
  viewCountCapped: boolean;
  top1: number;
  meanScore: number;
  minScore: number;
  heat: number;
  heatRank: number;
  /** 当期无人上榜（heat=0，排在榜尾但**不剔除**）。 */
  unranked: boolean;
  norms: HeatComposition;
  contribution: HeatComposition;
}

export interface SnapshotMeta {
  period: string;
  capturedAt: string;
  scope: string;
  familyCount: number;
  formulaVersion: number;
}

export interface SnapshotsResponse {
  periods: SnapshotMeta[];
  latest: string | null;
}

export interface HeatResponse {
  period: string;
  capturedAt: string;
  scope: string;
  familyCount: number;
  /** 当期有榜族系数（匿名预览下仍是全量口径，用于统计格）。 */
  boardedFamilies?: number;
  formulaVersion: number;
  weights: GameRankWeights;
  ranges: NormRanges;
  boardCap: number;
  families: GameRankFamily[];
  /** 匿名预览（ADR-397）：仅前 N 名；登录后无此字段。 */
  preview?: AnonymousPreview;
  /** 当前赛季元数据（ADR-415；服务端赛季单源，供「赛季」窗口基线） */
  season?: GameRankSeason;
}

/** 匿名预览元数据（ADR-397）：服务端已裁掉隐藏行，客户端只负责呈现登录墙。 */
export interface AnonymousPreview {
  anonymous: boolean;
  limit: number;
  totalFamilies?: number;
}

/** 批量历史点（ADR-395 D6）：`points[i]` 与 `periods[i]` 按下标对齐。 */
export interface HeatHistoryPoint {
  rank: number;
  heat: number;
  viewCount: number;
  viewCountCapped: boolean;
  top1: number;
  mean: number;
  min: number;
}

export interface HeatHistoryFamily {
  familyId: number;
  points: HeatHistoryPoint[];
}

export interface HeatHistoryResponse {
  periods: Array<{ period: string; capturedAt: string }>;
  families: HeatHistoryFamily[];
  /** 匿名预览（ADR-397）：只含最新一期前 N 名族系的跨期点。 */
  preview?: AnonymousPreview;
}

export interface GameRankEntry {
  snapshotId: number;
  familyId: number;
  rank: number;
  infoId: string | null;
  name: string | null;
  level: number | null;
  score: number | null;
  /** 羁绊榜副指标（击杀数）。 */
  sort1: number | null;
  /** 羁绊榜副指标（场次）。 */
  sort2: number | null;
  /** 平台用户（强证据命中；只展示标记，不露平台昵称 — ADR-385 D4） */
  platformUser?: boolean;
}

export interface FamilyDetailResponse {
  period: string;
  capturedAt: string;
  family: GameRankFamily;
  entries: GameRankEntry[];
  entryCount: number;
}

export interface TrendPoint {
  period: string;
  capturedAt: string;
  viewCount: number;
  top1: number;
  meanScore: number;
  minScore: number;
  heat: number;
  heatRank: number;
  /** 上一期名次 - 本期名次（正 = 前进；首期 null，禁止用 0 冒充）。 */
  heatRankDelta: number | null;
  heatDelta: number | null;
  viewCountDelta: number | null;
}

export interface FamilyTrendResponse {
  familyId: number;
  familyName: string;
  nameResolved: boolean;
  pokedexNo: number | null;
  periods: TrendPoint[];
}

/**
 * 短 TTL 缓存 + 在途去重（2026-11-22 用户反馈「这个页面加载慢」）。
 *
 * 只缓存**只读**读面（期次/热度/明细/趋势）：切期次、返回列表、反复进入详情时立刻出内容，
 * 同时最多 60s 内仍会向服务端确认一次（`stale-while-revalidate` 语义由页面层刷新触发）。
 * 不缓存写面。
 */
interface CacheEntry {
  at: number;
  value: unknown;
}
const TTL_MS = 60_000;
const ttlCache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

function cached<T>(key: string, loader: () => Promise<T>, ttlMs = TTL_MS): Promise<T> {
  const hit = ttlCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.value as T);
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;
  const task = loader()
    .then((value) => {
      ttlCache.set(key, { at: Date.now(), value });
      return value;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, task);
  return task;
}

/** 清掉读面缓存（管理端 ingest/recompute 后或不信任缓存时用；页面不主动调）。 */
export function clearGameRankCache(): void {
  ttlCache.clear();
}

/** 玩家榜单行（ADR-385 D4：按 info_id 聚合当期全部族系）。 */
export interface GameRankPlayer {
  infoId: string | null;
  name: string | null;
  spiritCount: number;
  totalScore: number;
  topScore: number;
  bestRank: number;
  /** 平台用户（强证据命中；默认只展示标记，不展示平台昵称） */
  platformUser: boolean;
  // ── 生涯聚合（ADR-415；`range != period` 时由服务端计算，range=period 时为 1 期口径）──
  /** 上榜次数 = 区间内出现过的期数 */
  periods?: number;
  /** 截至区间最后一期的连续在榜期数 */
  streakNow?: number;
  /** 区间内历史最长连续期数 */
  streakBest?: number;
  /** 冠军次数（族系 × 期） */
  champTimes?: number;
  /** 单期总分最大值 */
  bestPeriodTotal?: number;
  /** 平均总分（准入 ≥2 期；单期玩家为 null） */
  avgScore?: number | null;
  firstPeriod?: string;
  lastPeriod?: string;
  // ── ADR-435 上榜精灵族系摘要（`includeSpirits=1` 时下发）──
  /** 区间内去重族系总数（截断前，用于「+N」） */
  spiritFamilyCount?: number;
  /** 族系摘要（服务端按 在榜期数↓→最佳名次↑→最高分↓→族系id↑ 定序，截断 = 展示上限 10；「+N」用 spiritFamilyCount） */
  spiritFamilies?: GameRankPlayerSpiritFamily[];
}

/** ADR-435：玩家榜行内「上榜精灵」族系摘要条目 */
export interface GameRankPlayerSpiritFamily {
  familyId: number;
  familyName: string;
  nameResolved: boolean;
  pokedexNo: number | null;
  /** 在榜期数 */
  periods: number;
  bestRank: number;
  topScore: number;
}

/** 玩家榜范围（ADR-415）：本期 / 近7天 / 近2周 / 近1月 / 当前赛季 / 总。 */
export type PlayerRange = 'period' | '7d' | '14d' | '30d' | 'season' | 'all';

/** 当前赛季元数据（服务端单源；用于「赛季」窗口基线与标签）。 */
export interface GameRankSeason {
  id: number;
  name: string;
  since: string;
  until: string;
}

export interface PlayersResponse {
  range?: PlayerRange;
  period: string;
  capturedAt: string;
  since?: string | null;
  until?: string | null;
  /** 区间内期次（升序） */
  periods?: string[];
  playerPeriodCount?: number;
  players: GameRankPlayer[];
  season?: GameRankSeason | null;
  /** 赛季窗口不可用（无 active 赛季）时回退「总」的显式标记 */
  seasonFallback?: boolean;
}

/** 期次列表（升序；`latest` 为最新一期）。 */
export function fetchGameRankSnapshots(): Promise<SnapshotsResponse> {
  return cached('snapshots', async () => {
    const { data } = await client.get<SnapshotsResponse>('/game-rank/snapshots');
    return data;
  });
}

/** 当期综合热度榜；`period` 缺省 = 服务端最新一期。 */
export function fetchGameRankHeat(period?: string): Promise<HeatResponse> {
  const key = `heat:${period ?? 'latest'}:${authScope()}`;
  return cached(key, async () => {
    const { data } = await client.get<HeatResponse>('/game-rank/heat', {
      params: period ? { period } : undefined,
    });
    return data;
  });
}

/**
 * 近 N 期 × 全部族系的批量历史点（ADR-395 D6）。
 *
 * 单请求供榜单页做「榜内变化 / 微趋势 / 飙升榜」，禁止按族系逐个请求 trend（N+1）。
 * 默认 8 期（覆盖近 7 天日更）；上限由服务端钳到 40。
 */
export function fetchGameRankHeatHistory(limit = 8): Promise<HeatHistoryResponse> {
  return cached(`heat-history:${limit}:${authScope()}`, async () => {
    const { data } = await client.get<HeatHistoryResponse>('/game-rank/heat/history', {
      params: { limit },
    });
    return data;
  });
}

/** 某期某族系的 Top100 真实榜 + 统计。 */
export function fetchGameRankFamily(
  familyId: number,
  period?: string,
): Promise<FamilyDetailResponse> {
  return cached(`family:${familyId}:${period ?? 'latest'}:${authScope()}`, async () => {
    const { data } = await client.get<FamilyDetailResponse>(`/game-rank/family/${familyId}`, {
      params: period ? { period } : undefined,
    });
    return data;
  });
}

/** 单族系跨期趋势（全部历史期，升序）。 */
export function fetchGameRankFamilyTrend(familyId: number): Promise<FamilyTrendResponse> {
  return cached(`trend:${familyId}:${authScope()}`, async () => {
    const { data } = await client.get<FamilyTrendResponse>(
      `/game-rank/family/${familyId}/trend`,
    );
    return data;
  });
}

/** 玩家榜排序键（服务端排序，见 ADR-395 §七 / ADR-415）。 */
export type PlayerSortKey =
  | 'periods'
  | 'streakNow'
  | 'champTimes'
  | 'bestRank'
  | 'topScore'
  | 'bestPeriodTotal'
  | 'avgScore'
  | 'spiritCount'
  | 'totalScore';
export type PlayerSortDir = 'asc' | 'desc';

export function fetchGameRankPlayers(
  range: PlayerRange = 'period',
  limit = 200,
  sort: PlayerSortKey = 'totalScore',
  dir: PlayerSortDir = 'desc',
  period?: string,
  /** ADR-435：附带每玩家上榜精灵族系摘要（缺省不带，响应与旧版一致） */
  includeSpirits = false,
): Promise<PlayersResponse> {
  return cached(
    `players:${range}:${period ?? 'latest'}:${limit}:${sort}:${dir}:${includeSpirits ? 'sp' : '-'}:${authScope()}`,
    async () => {
      const { data } = await client.get<PlayersResponse>('/game-rank/players', {
        params: {
          ...(period ? { period } : {}),
          range,
          limit,
          sort,
          dir,
          ...(includeSpirits ? { includeSpirits: 1 } : {}),
        },
      });
      return data;
    },
  );
}

/** 玩家详情：当期他有哪些精灵上榜（跨族系）。 */
export interface PlayerSpiritRow {
  familyId: number;
  familyName: string;
  nameResolved: boolean;
  pokedexNo: number | null;
  rank: number;
  score: number | null;
  kills: number | null;
  games: number | null;
  /** ADR-415：区间内该精灵汇总（range != period 时生效；历史只增不丢） */
  periodsOnBoard?: number;
  bestRank?: number;
  topScore?: number;
  lastPeriod?: string;
}

export interface PlayerDetailResponse {
  /** 范围（ADR-415）：period / 7d / 14d / 30d / season / all */
  range?: PlayerRange;
  period: string;
  capturedAt: string;
  since?: string | null;
  until?: string | null;
  /** 区间内期次（升序） */
  periods?: string[];
  season?: GameRankSeason | null;
  seasonFallback?: boolean;
  player: {
    infoId: string;
    name: string | null;
    platformUser: boolean;
    /** 当期累计（range=period 时等于区间累计） */
    totalScore: number;
    spiritCount: number;
    /** 区间累计羁绊分 / 区间上榜精灵数（range != period） */
    rangeTotalScore?: number;
    rangeSpiritCount?: number;
  };
  spirits: PlayerSpiritRow[];
}

/** 玩家某只精灵的跨期变化（期次升序；首期 delta 为 null）。 */
export interface PlayerFamilyTrendPoint {
  period: string;
  capturedAt: string;
  rank: number;
  score: number;
  kills: number;
  games: number;
  rankDelta: number | null;
  scoreDelta: number | null;
}

export interface PlayerFamilyTrendResponse {
  infoId: string;
  familyId: number;
  familyName: string;
  nameResolved: boolean;
  pokedexNo: number | null;
  points: PlayerFamilyTrendPoint[];
}

export function fetchGameRankPlayerDetail(
  infoId: string,
  period?: string,
  range: PlayerRange = 'season',
): Promise<PlayerDetailResponse> {
  return cached(`player:${infoId}:${period ?? 'latest'}:${range}:${authScope()}`, async () => {
    const { data } = await client.get<PlayerDetailResponse>(`/game-rank/player/${infoId}`, {
      params: { range, ...(period ? { period } : {}) },
    });
    return data;
  });
}

export function fetchGameRankPlayerFamilyTrend(
  infoId: string,
  familyId: number,
): Promise<PlayerFamilyTrendResponse> {
  return cached(`player-trend:${infoId}:${familyId}:${authScope()}`, async () => {
    const { data } = await client.get<PlayerFamilyTrendResponse>(
      `/game-rank/player/${infoId}/family/${familyId}/trend`,
    );
    return data;
  });
}
