/**
 * 首发分析 · 环境先验（赛季使用率/首发率 + 热门阵容）拉取与缓存。
 *
 * 数据源 = 服务端只读统计端点（公开）：
 * - `GET /analytics/pets`（`lead_count` = 首发次数；赛季表有值，7d/30d 日粒度当前为 0 占位）；
 * - `GET /analytics/teams`（热门阵容：6 只名字集合 + 样本 + 胜率）。
 *
 * 设计：
 * - **不阻塞首发分析**：`ensureStarterPriors(maxWaitMs)` 有超时；失败/超时回退本地缓存
 *   （缓存过期也返回，但标注 stale），再失败返回 none —— 调用方据此显示「环境先验未获取」；
 * - 缓存 6 小时；拉取失败不写空缓存（不会把一次网络抖动固化成「没有环境数据」）；
 * - 仅主窗调用（浮窗无网络桥；首发分析在主窗计算）。
 *
 * 口径（L1-019）：环境统计是**赛季聚合**，不区分阵容搭配/段位；消费端必须标注先验来源，
 * 不得把 `lead_count/usage_count` 当作本局对手的实际首发概率。
 *
 * ✅ 符合 L1-013（IO 收口于数据层）、L1-019（先验透明）
 */
import { formatDateTime } from '@web/utils/datetime';
import { analyticsApi } from '@web/api/analytics';
import { diagLog } from './assistantCapture';

export interface StarterPriorsSnapshot {
  fetchedAt: number;
  seasonId: number;
  seasonName: string;
  /** 环境使用/首发聚合（原始名字，调用方自行归一化）。 */
  pets: Array<{ petName: string; usageCount: number; leadCount: number; winRate: number }>;
  teams: Array<{ petNames: string[]; usageCount: number; winRate: number }>;
}

export interface StarterPriorsResult {
  snapshot: StarterPriorsSnapshot | null;
  source: 'network' | 'cache' | 'stale-cache' | 'none';
  note: string;
}

const CACHE_KEY = 'loy.assistant.starterPriors.v2';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_MAX_WAIT_MS = 1400;

function readCache(): StarterPriorsSnapshot | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StarterPriorsSnapshot;
    if (!parsed || typeof parsed.fetchedAt !== 'number' || !Array.isArray(parsed.pets)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(snapshot: StarterPriorsSnapshot): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    /* 存储满/禁用：不影响分析 */
  }
}

function formatTime(ts: number): string {
  return formatDateTime(ts);
}

function sampleNote(snapshot: StarterPriorsSnapshot): string | null {
  const totalLead = snapshot.pets.reduce((sum, p) => sum + p.leadCount, 0);
  const totalUsage = snapshot.pets.reduce((sum, p) => sum + p.usageCount, 0);
  if (totalLead > 0 && totalUsage >= 50 && snapshot.teams.length > 0) return null;
  return `样本不足（出场 ${totalUsage} / 首发计数 ${totalLead} / 热门阵容 ${snapshot.teams.length}）→ 首发判断以本地历史/名单顺序为主`;
}

function cacheNote(snapshot: StarterPriorsSnapshot, stale: boolean): string {
  const hours = Math.max(0, Math.round((Date.now() - snapshot.fetchedAt) / 3_600_000));
  const season = snapshot.seasonName || `赛季 ${snapshot.seasonId}`;
  const sparse = sampleNote(snapshot);
  const source = stale
    ? `网络失败，使用 ${hours} 小时前缓存，更新于 ${formatTime(snapshot.fetchedAt)}`
    : `本地缓存，更新于 ${formatTime(snapshot.fetchedAt)}`;
  return `环境先验：${season}（${source}${sparse ? `；${sparse}` : ''}）`;
}

async function fetchPriors(): Promise<StarterPriorsSnapshot> {
  const seasons = await analyticsApi.listSeasons().catch(() => []);
  const active = seasons.find((s) => s.is_active) ?? seasons[0];
  const seasonId = active?.id ?? 1;
  const seasonName = active?.name ?? '';

  const [pets, teams] = await Promise.all([
    analyticsApi.listPetUsage(seasonId, 'season', 0),
    analyticsApi.listTeamCompositions(seasonId, 'season', 0),
  ]);

  const snapshot: StarterPriorsSnapshot = {
    fetchedAt: Date.now(),
    seasonId,
    seasonName,
    pets: pets
      .filter((p) => p.usage_count > 0)
      .map((p) => ({
        petName: p.pet_name,
        usageCount: p.usage_count,
        leadCount: Math.max(0, p.lead_count ?? 0),
        winRate: p.win_rate ?? 0,
      })),
    teams: teams
      .filter((t) => Array.isArray(t.pet_names) && t.pet_names.length > 0)
      .map((t) => ({
        petNames: t.pet_names,
        usageCount: t.usage_count,
        winRate: t.win_rate ?? 0,
      })),
  };
  writeCache(snapshot);
  diagLog(
    'starter-analysis',
    `环境先验已拉取：${seasonName || seasonId} 精灵 ${snapshot.pets.length} 条 / 阵容 ${snapshot.teams.length} 条`,
  );
  return snapshot;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${ms}ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** 共享进行中的拉取（预取与首发确认并发时只发一次请求）。 */
let inflight: Promise<StarterPriorsSnapshot> | null = null;

function fetchPriorsShared(): Promise<StarterPriorsSnapshot> {
  if (!inflight) {
    inflight = fetchPriors().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

/**
 * 取环境先验（缓存优先；过期则最多等 `maxWaitMs` 拉网络，失败回退 stale 缓存）。
 */
export async function ensureStarterPriors(maxWaitMs = DEFAULT_MAX_WAIT_MS): Promise<StarterPriorsResult> {
  const cached = readCache();
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { snapshot: cached, source: 'cache', note: cacheNote(cached, false) };
  }

  try {
    const snapshot = await withTimeout(fetchPriorsShared(), Math.max(300, maxWaitMs));
    return {
      snapshot,
      source: 'network',
      note: `环境先验：${snapshot.seasonName || `赛季 ${snapshot.seasonId}`}（网络拉取，更新于 ${formatTime(snapshot.fetchedAt)}${
        sampleNote(snapshot) ? `；${sampleNote(snapshot)}` : ''
      }）`,
    };
  } catch (e) {
    if (cached) {
      diagLog('starter-analysis', `环境先验拉取失败（用缓存）：${e instanceof Error ? e.message : String(e)}`);
      return { snapshot: cached, source: 'stale-cache', note: cacheNote(cached, true) };
    }
    diagLog('starter-analysis', `环境先验不可用：${e instanceof Error ? e.message : String(e)}`);
    return {
      snapshot: null,
      source: 'none',
      note: '环境先验未获取（离线/接口失败）：本次只用本地历史 + 图鉴/使用率',
    };
  }
}

/** 预取（应用启动/助手后台挂载时调用；不阻塞、失败静默）。 */
export function prefetchStarterPriors(): void {
  void ensureStarterPriors(8000).catch(() => {
    /* ensure 内部已降级 */
  });
}
