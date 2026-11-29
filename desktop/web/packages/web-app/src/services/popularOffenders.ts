/**
 * 热门威胁精灵服务（ADR-060 M5 数据飞轮 · AD-10 威胁数据源阶梯）
 *
 * 阶梯口径（source 字段即口径戳，禁止静默混用，L1-019）：
 * - `curated`（V0）：内置人工清单（B站玩家口述 + 用户拍板 2026-09-24），数据不足时的回退；
 * - `usage_x_winrate`（V2 完全体）：`/analytics/pets` 使用率 × `/analytics/matchups?pet_name=X`
 *   vs-我方队伍胜率——威胁分 = usage × vs_me_winrate，数据驱动替换人工清单。
 *   （V1 纯使用率为 V2 的中间态，仅在 matchups 全不可用时降级为 usage 排序，source=usage。）
 *
 * 数据充分性闸门（不冒充权威）：ADR-176 起以服务端 `sample_sufficient` 为准
 * （独立玩家数 ≥ 10 且计入场次 ≥ 30）；旧服务端缺该字段时才回退「条目 ≥ 4 且总场次 ≥ 50」。
 * 权重 = 玩家口径 `pick_rate_player`（每账号每窗口 1 票）归一化；缺字段回退场次口径。
 * 任一步失败 / 数据过薄 → 保持 V0 curated（调用方无感）。
 *
 * 与 `tools/lineup_stress/popular_offenders_v1.json`、Android `PopularOffenders.kt`
 * 三处同源约定：V0 清单改一处须三处同步（§6.2）；闸门常量两端同值。
 */

import { analyticsApi } from '../api/analytics';
import { chainAliasOf } from './offenderCatalog';

/** 威胁清单条目（§4.4 契约前端镜像）。 */
export interface PopularOffender {
  petName: string;
  threatWeight: number;
}

/** 威胁数据口径戳（AD-10 阶梯）。 */
export type OffendersSource = 'curated' | 'usage' | 'usage_x_winrate';

/** 内置 V0 清单（回退基线；改一处须三处同步，见文件头）。 */
export const POPULAR_OFFENDERS_V0: readonly PopularOffender[] = [
  { petName: '银月狼王', threatWeight: 1.0 },
  { petName: '罗隐', threatWeight: 1.0 },
  { petName: '布灵布灵', threatWeight: 1.0 },
  { petName: '恶魔狼', threatWeight: 1.0 },
];

/** 旧口径充分性闸门（仅旧服务端缺 `sample_sufficient` 时回退；与 Android 同值）。 */
export const DATA_MIN_TOTAL_USAGE = 50;
/** 威胁清单条数上限（与 Android 同值）。 */
export const OFFENDER_LIMIT = 8;

let cache: { source: OffendersSource; offenders: readonly PopularOffender[] } = {
  source: 'curated',
  offenders: POPULAR_OFFENDERS_V0,
};

/** 使用率权重表（v2.0 AD-11：derive_threats 的 pool.usage_weight 数据面；
 *  petName → 归一化使用率 0~1。实战数据可用前为空 Map = 纯克制排序，随阵容变化）。 */
let usageWeightsCache: Map<string, number> | null = null;

export function usageWeights(): Map<string, number> {
  return usageWeightsCache ?? new Map();
}

/** 当前生效清单（同步读缓存；初次恒为 V0，refresh 成功后切数据驱动）。 */
export function popularOffenders(): { source: OffendersSource; offenders: readonly PopularOffender[] } {
  return cache;
}

/** 防重入（并发 refresh 只跑一次，其余等待复用）。 */
let inflight: Promise<OffendersSource> | null = null;

/**
 * 刷新威胁清单（M5 V1/V2 数据驱动装配；失败静默保持 V0）。
 *
 * @param myPets 我方队伍精灵名（vs-我方胜率的加权集合；空 = 退化为 usage×全局胜率，source=usage）
 * @returns 生效口径戳（'usage_x_winrate' | 'usage' | 'curated'）
 */
export async function refreshPopularOffenders(myPets: string[]): Promise<OffendersSource> {
  if (inflight) return inflight;
  inflight = doRefresh(myPets).catch(() => 'curated' as OffendersSource).finally(() => {
    inflight = null;
  });
  return inflight;
}

/** 刷新 TTL（2026-10-06 审计 C-P3-3：每次槽位编辑全量重拉使用率 + ≤8 次 matchups——
 * 加 60s 冷却，编辑热路径不再连发请求；inflight 只防并发不防连发）。 */
const REFRESH_TTL_MS = 60_000;
let lastRefreshAt = 0;

async function doRefresh(myPets: string[]): Promise<OffendersSource> {
  if (Date.now() - lastRefreshAt < REFRESH_TTL_MS && usageWeightsCache) {
    return cache.source; // TTL 内复用（阵容变化不影响使用率面，对位精算缓存可接受）
  }
  lastRefreshAt = Date.now();
  // ① 使用率全量（limit=0；与 DataHubPage 同调用惯例）。ADR-176：读口径元信息，
  //    排名/权重一律用玩家口径（每账号每窗口 1 票），不再用未归一场次。
  const { entries: usage, meta } = await analyticsApi.listPetUsageDetailed(1, 'season', 0);
  const played = usage.filter((e) => e.usage_count > 0);
  const totalUsage = played.reduce((sum, e) => sum + e.usage_count, 0);
  // ② 数据充分性闸门：样本过薄不冒充权威（L1-019），保持 curated。
  //    新服务端以 `sample_sufficient`（独立玩家数 + 计入场次双闸）为准；旧服务端缺字段时
  //    回退旧口径（条目数 ≥ 4 且总场次 ≥ 50）。
  const playerCaliber = usage.some((e) => typeof e.pick_rate_player === 'number');
  const sufficient = meta.sample_sufficient;
  if (!sufficient) return 'curated';
  if (!playerCaliber && (played.length < 4 || totalUsage < DATA_MIN_TOTAL_USAGE)) return 'curated';

  /** 精灵权重（玩家口径优先：去重账号数 / 活跃账号；缺字段回退场次）。 */
  const weightOf = (e: { usage_count: number; pick_rate_player?: number | null }): number =>
    playerCaliber ? (e.pick_rate_player ?? 0) : e.usage_count;

  // ③ 威胁分初排：usage × 全局胜率（V2-lite），取 Top-K 做对位精算
  const scored = played
    .map((e) => ({ petName: e.pet_name, usage: weightOf(e), globalWinRate: e.win_rate }))
    .sort((a, b) => b.usage * b.globalWinRate - a.usage * a.globalWinRate)
    .slice(0, OFFENDER_LIMIT);

  // ④ 完整 V2：对每只候选查 matchups（X vs 各对手胜率）→ vs 我方队伍的加权均值；
  //    该对手无样本（服务端 min_samples 已滤）→ 以 X 全局胜率兜底该对手项
  const mySet = new Set(myPets);
  let vsMeAvailable = false;
  const withVsMe = await Promise.all(
    scored.map(async (cand) => {
      let vsMe = cand.globalWinRate;
      try {
        const { entries: matchups } = await analyticsApi.getMatchups(cand.petName, { limit: 200 });
        const mine = matchups.filter((m: { opponent_name: string }) => mySet.has(m.opponent_name));
        if (mine.length > 0) {
          vsMe = mine.reduce((s, m) => s + m.win_rate, 0) / mine.length;
          vsMeAvailable = true;
        }
      } catch {
        // 单只 matchups 失败：保持全局胜率兜底（口径戳不升级）
      }
      return { ...cand, vsMe };
    }),
  );

  // ⑤ 威胁分与归一化权重（usage × vs_me_winrate，max 归一到 1）
  const scoredFinal = withVsMe.map((c) => ({ ...c, threat: c.usage * c.vsMe }));
  const maxThreat = Math.max(...scoredFinal.map((c) => c.threat), 1e-9);
  const offenders: readonly PopularOffender[] = scoredFinal
    .sort((a, b) => b.threat - a.threat)
    .map((c) => ({ petName: c.petName, threatWeight: Math.max(c.threat / maxThreat, 0.05) }));

  cache = {
    source: vsMeAvailable ? 'usage_x_winrate' : 'usage',
    offenders,
  };
  // 权重表（v2.0：给 derive_threats 的综合排序用——玩家口径归一化到 0~1；
  // 旧服务端缺玩家口径字段时回退场次口径）。
  const maxUsage = Math.max(...played.map(weightOf), 1e-9);
  // 权重按链聚合（DBT-STATS-001 读取侧过渡，2026-10-06）：实战记录名可能是低阶/变体名，
  // 威胁池按链终名取键——同链全部名的权重求和归到链终名，防静默落兜底 0.15
  const aggregated = new Map<string, number>();
  for (const e of played) {
    const target = chainAliasOf(e.pet_name);
    aggregated.set(target, (aggregated.get(target) ?? 0) + weightOf(e) / maxUsage);
  }
  usageWeightsCache = aggregated;
  return cache.source;
}
