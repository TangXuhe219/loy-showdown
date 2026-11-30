/**
 * 游戏内「羁绊排行」镜像 · 榜单页（ADR-384 D6-1 / ADR-395）。
 *
 * 展示口径（用户 2026-11-22 / 2026-11-23 拍板）：
 * - 排序 = **综合热度**（服务端算）；名次徽标恒为官方综合分名次，不随排序变化；
 * - 榜内直接给「名次变化 + 分数变化」，并可切换对比窗口（较上期 / 近7天 / 近2周 / 近1月）；
 * - 飙升榜按综合分变化排序，支持「反向飙升」；
 * - 人数达上限 100 显示 `100+`（语义「≥100」）；空榜族系标「未上榜」但仍在列表中；
 * - 期次可切（试跑期每天一期，历史期次全保留）。
 *
 * 数据：`/game-rank/heat`（当期）+ `/game-rank/heat/history`（近 N 期，ADR-395 D6）。
 * 本页不重算热度（L1-003 / L1-016 / L1-018）。
 * ✅ 符合 L1-005（经 api/gameRank 取数）、L1-006（列表数据驱动）、L1-007/008（tokens）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  colors,
  spacing,
  typography,
  borderRadius,
  HarmonyCard,
  SearchFilterBar,
  Dropdown,
  EmptyState,
  Skeleton,
  useResponsive,
  useToast,
} from '@loyshowdown/shared-ui';
import {
  ANON_PREVIEW_LIMIT,
  fetchGameRankHeat,
  clearGameRankCache,
  fetchGameRankHeatHistory,
  fetchGameRankPlayers,
  fetchGameRankSnapshots,
  type GameRankPlayer,
  type PlayerRange,
  type PlayerSortKey,
  type HeatHistoryPoint,
  type HeatHistoryResponse,
  type HeatResponse,
  type SnapshotMeta,
} from '../api/gameRank';
import { loadPetCatalog, petAvatarUrl } from '../data/petCatalog';
import {
  clearGameRankReturnSnapshot,
  peekGameRankReturnSnapshot,
  saveGameRankReturnSnapshot,
} from '../data/gameRankReturnState';
import { findScrollContainer } from '../utils/scrollContainer';
import { GameRankPlayersTable } from '../components/gameRank/GameRankPlayersTable';
import {
  getGameRankSpiritsShown,
  setGameRankSpiritsShown,
  subscribeGameRankSpiritsShown,
} from '../core/gameRankSpiritsPreference';
import { GameRankLoginGate, GameRankPreviewLock } from '../components/gameRank/GameRankLoginGate';
import { SortHeader, SortSelect } from '../components/gameRank/GameRankSortHeader';
import { Lock } from 'lucide-react';
import {
  COMPARE_MODES,
  buildMomentum,
  compareIndex,
  familyDelta,
  sparkSlice,
  type CompareMode,
  type MomentumDir,
} from '../data/gameRankDelta';
import {
  RANK_SORT_KEYS,
  buildPokedexIndex,
  filterFamilies,
  formatCapturedAt,
  formatInt,
  resolveAvatar,
  shortPeriod,
  sortFamilies,
  type FamilyAvatarHit,
  type RankSortDir,
  type RankSortKey,
} from '../data/gameRankView';
import {
  FAMILY_GRID_WIDE,
  GameRankFamilyRow,
  type FamilySpark,
} from '../components/gameRank/GameRankFamilyRow';
import { GameRankMomentumTable } from '../components/gameRank/GameRankMomentumTable';

/** 顶部统计格（期次 / 采集时间 / 覆盖）。 */
function StatCell({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ minWidth: 96 }}>
      <div style={{ fontSize: 11, color: colors.textTertiary, marginBottom: 2 }}>{label}</div>
      <div style={{ ...typography.bodySmall, color: colors.text, fontWeight: 700 }}>{value}</div>
    </div>
  );
}

/** 排序键 → 表头/下拉文案（术语与列头同源）。 */
const SORT_LABEL_KEYS: Record<RankSortKey, string> = {
  heat: 'game_rank_col_heat',
  viewCount: 'game_rank_col_members',
  top1: 'game_rank_col_top1',
  meanScore: 'game_rank_col_mean',
  minScore: 'game_rank_col_min',
  rank: 'game_rank_col_rank',
};


type ViewKey = 'families' | 'momentum' | 'players';

/** 玩家榜范围选项（ADR-415；控件形态对齐 DataHub 精灵页的时间区间选择）。 */
const PLAYER_RANGES: ReadonlyArray<{ key: PlayerRange; labelKey: string }> = [
  { key: 'period', labelKey: 'game_rank_range_period' },
  { key: '7d', labelKey: 'game_rank_range_d7' },
  { key: '14d', labelKey: 'game_rank_range_d14' },
  { key: '30d', labelKey: 'game_rank_range_d30' },
  { key: 'season', labelKey: 'game_rank_range_season' },
  { key: 'all', labelKey: 'game_rank_range_all' },
];

export default function GameRankPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isCompact } = useResponsive();
  const { toast } = useToast();

  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [period, setPeriod] = useState<string>('');
  const [data, setData] = useState<HeatResponse | null>(null);
  const [history, setHistory] = useState<HeatHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [term, setTerm] = useState('');
  const [sortKey, setSortKey] = useState<RankSortKey>('heat');
  /** 排序方向（表头点击切换；名次默认升序、指标默认降序）。 */
  const [sortDir, setSortDir] = useState<RankSortDir>('desc');
  const [pokedexIndex, setPokedexIndex] = useState<Map<number, FamilyAvatarHit>>(new Map());
  // ADR-435：精灵小头像开关（账号级偏好，boot 由 App 同步；默认关 = 原本 UI）
  const [showSpirits, setShowSpirits] = useState(getGameRankSpiritsShown());
  useEffect(() => subscribeGameRankSpiritsShown(setShowSpirits), []);
  /** 视图：族系榜 / 飙升榜 / 玩家榜（同一路由内切换） */
  const [view, setView] = useState<ViewKey>('families');
  /** 对比窗口（ADR-395 D2） */
  const [compare, setCompare] = useState<CompareMode>('prev');
  /** 飙升榜方向（ADR-395 D4） */
  const [momentumDir, setMomentumDir] = useState<MomentumDir>('up');
  const [players, setPlayers] = useState<GameRankPlayer[] | null>(null);
  const [playersLoading, setPlayersLoading] = useState(false);
  const [playersError, setPlayersError] = useState(false);
  const [playersReloadKey, setPlayersReloadKey] = useState(0);
  /** 玩家榜范围（ADR-415）：本期 / 近7天 / 近2周 / 近1月 / 赛季 / 总 */
  const [playerRange, setPlayerRange] = useState<PlayerRange>('season');
  /** 玩家榜返回的范围元数据（期数、赛季回退标记） */
  const [playerMeta, setPlayerMeta] = useState<{
    periods?: string[];
    seasonFallback?: boolean;
    seasonName?: string;
  } | null>(null);
  /** 玩家榜服务端排序（ADR-395 §七；截断前排序） */
  const [playerSort, setPlayerSort] = useState<PlayerSortKey>('periods');
  const [playerDir, setPlayerDir] = useState<RankSortDir>('desc');

  /** 页面根节点：向上找壳层滚动容器（进详情前读 scrollTop、返回时写回） */
  const pageRef = useRef<HTMLDivElement | null>(null);
  /** 「从详情返回」快照（一次性内存还原；`undefined` = 尚未读取，StrictMode 双渲染安全） */
  const restoreRef = useRef<ReturnType<typeof peekGameRankReturnSnapshot> | undefined>(undefined);
  if (restoreRef.current === undefined) restoreRef.current = peekGameRankReturnSnapshot();
  const restore = restoreRef.current;

  /** 图鉴索引只用于头像（失败不挡页面：回落首字占位）。 */
  useEffect(() => {
    let alive = true;
    void loadPetCatalog()
      .then((catalog) => {
        if (alive) setPokedexIndex(buildPokedexIndex(catalog));
      })
      .catch(() => {
        /* 头像缺省即可，页面照常可用 */
      });
    return () => {
      alive = false;
    };
  }, []);

  const load = useCallback(async (p: string) => {
    setLoading(true);
    setError(false);
    try {
      const res = await fetchGameRankHeat(p || undefined);
      setData(res);
      setPeriod(res.period);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  // 首屏**并行**取「期次列表 + 最新一期热度 + 近 31 期历史点」：
  // 历史点供榜内变化/微趋势/飙升榜使用（ADR-395 D6），单请求，禁止 N+1。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [snaps, heat, hist] = await Promise.all([
          fetchGameRankSnapshots(),
          fetchGameRankHeat(restore?.period || undefined),
          fetchGameRankHeatHistory(31).catch(() => null),
        ]);
        if (!alive) return;
        setSnapshots(snaps.periods);
        setData(heat);
        setPeriod(heat.period);
        setHistory(hist);
        // 「从详情返回」还原搜索词 / 排序 / 视图 / 对比窗口 / 方向
        if (restore) {
          setTerm(restore.term);
          setSortKey(restore.sortKey);
          setSortDir(restore.sortDir ?? 'desc');
          setView(restore.tab ?? 'families');
          setCompare(restore.compare ?? 'prev');
          setMomentumDir(restore.momentumDir ?? 'up');
        }
      } catch {
        if (alive) setError(true);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [restore]);

  const periodOptions = useMemo(
    () =>
      snapshots
        .slice()
        .reverse()
        .map((s) => ({ value: s.period, label: `${shortPeriod(s.period)}（${s.familyCount}）` })),
    [snapshots],
  );

  /** 当前赛季（服务端单源，ADR-415）：赛季窗口基线与标签都以此为准 */
  const season = data?.season ?? null;

  /** 赛季/总 窗口的基线期次（首个 ≥ 赛季起始 / 最早一期）；其它窗口为 null */
  const baselinePeriod = useMemo(() => {
    if (!data) return null;
    if (compare === 'season') {
      if (!season) return null;
      return snapshots.find((s) => s.period >= season.since)?.period ?? null;
    }
    if (compare === 'all') return snapshots[0]?.period ?? null;
    return null;
  }, [compare, data, season, snapshots]);

  const [baselineHeat, setBaselineHeat] = useState<HeatResponse | null>(null);
  useEffect(() => {
    if (!baselinePeriod || !data || baselinePeriod === data.period) {
      setBaselineHeat(null);
      return;
    }
    let alive = true;
    void fetchGameRankHeat(baselinePeriod)
      .then((h) => {
        if (alive) setBaselineHeat(h);
      })
      .catch(() => {
        // 基线拉取失败：窗口判无数据（不静默用最早一期冒充）
        if (alive) setBaselineHeat(null);
      });
    return () => {
      alive = false;
    };
  }, [baselinePeriod, data]);

  /**
   * 历史点（ADR-415）：赛季/总 = 「基线期 + 当期」合成的两期序列，
   * 差分/飙升/走势全部复用同一套纯逻辑；其余窗口 = 服务端历史。
   */
  const effectiveHistory = useMemo<HeatHistoryResponse | null>(() => {
    if (compare !== 'season' && compare !== 'all') return history;
    if (!data || !baselineHeat || baselineHeat.period === data.period) return null;
    const toPoint = (f: HeatResponse['families'][number]): HeatHistoryPoint => ({
      rank: f.heatRank,
      heat: f.heat,
      viewCount: f.viewCount,
      viewCountCapped: f.viewCountCapped,
      top1: f.top1,
      mean: f.meanScore,
      min: f.minScore,
    });
    const fromById = new Map(baselineHeat.families.map((f) => [f.familyId, f]));
    const empty: HeatHistoryPoint = {
      rank: 0,
      heat: 0,
      viewCount: 0,
      viewCountCapped: false,
      top1: 0,
      mean: 0,
      min: 0,
    };
    return {
      periods: [
        { period: baselineHeat.period, capturedAt: baselineHeat.capturedAt },
        { period: data.period, capturedAt: data.capturedAt },
      ],
      families: data.families.map((f) => {
        const from = fromById.get(f.familyId);
        return { familyId: f.familyId, points: [from ? toPoint(from) : empty, toPoint(f)] };
      }),
    };
  }, [compare, history, data, baselineHeat]);

  /** 历史点覆盖的期次（升序）；当前选中期次必须在其内才有变化数据。 */
  const historyPeriods = useMemo(
    () => (effectiveHistory ? effectiveHistory.periods.map((p) => p.period) : []),
    [effectiveHistory],
  );
  const currentIdx = useMemo(
    () => (data ? historyPeriods.indexOf(data.period) : -1),
    [data, historyPeriods],
  );
  const historyByFamily = useMemo(() => {
    const map = new Map<number, HeatHistoryResponse['families'][number]['points']>();
    if (effectiveHistory) for (const f of effectiveHistory.families) map.set(f.familyId, f.points);
    return map;
  }, [effectiveHistory]);
  const fromIdx = useMemo(
    () => (currentIdx >= 0 ? compareIndex(historyPeriods, currentIdx, compare, season?.since ?? null) : -1),
    [historyPeriods, currentIdx, compare, season],
  );
  /** 匿名预览（ADR-397）：服务端已裁掉隐藏行，页面只负责登录墙与期次/排序限制。 */
  const preview = data?.preview;
  const anonymous = !!preview?.anonymous;
  const previewLimit = preview?.limit ?? ANON_PREVIEW_LIMIT;
  const previewTotal = preview?.totalFamilies ?? data?.families.length ?? 0;
  const goLogin = () => navigate('/login');
  /** 榜外名次按全量族系数计（匿名响应只带前 N 行，不能用 families.length）。 */
  const familyCount = preview?.totalFamilies ?? data?.families.length ?? 0;

  /**
   * 窗口可用性（ADR-415）：
   * - `season`：有赛季单源且赛季内有早于当期的期次；
   * - `all`：存在早于当期的期次；
   * - 其余：历史点内按日期取基线（不足则置灰）。
   */
  const compareAvailable = useCallback(
    (mode: CompareMode) => {
      if (!data) return false;
      if (mode === 'season') {
        return !!season && snapshots.some((s) => s.period >= season.since && s.period < data.period);
      }
      if (mode === 'all') return snapshots.some((s) => s.period < data.period);
      const periods = history ? history.periods.map((p) => p.period) : [];
      const idx = periods.indexOf(data.period);
      return idx >= 0 && compareIndex(periods, idx, mode) >= 0;
    },
    [data, season, snapshots, history],
  );

  /** 基准标签：`较上期（11-22→11-23）` / `近7天（11-16→11-23，8 期）`；赛季/总不给期数。 */
  const baselineLabel = useMemo(() => {
    if (currentIdx < 0 || fromIdx < 0) return t('game_rank_data_insufficient');
    const mode = COMPARE_MODES.find((m) => m.key === compare);
    const range = `${shortPeriod(historyPeriods[fromIdx])}→${shortPeriod(historyPeriods[currentIdx])}`;
    const name = mode ? t(mode.labelKey) : '';
    if (compare === 'prev' || compare === 'season' || compare === 'all') {
      return t('game_rank_compare_label', { mode: name, range });
    }
    return t('game_rank_compare_label_n', { mode: name, range, n: currentIdx - fromIdx + 1 });
  }, [compare, currentIdx, fromIdx, historyPeriods, t]);

  /** 返回还原：等列表渲染完成再写回滚动位（壳层 `<main>` 是滚动容器） */
  useEffect(() => {
    if (!restore || !data) return;
    const scroller = findScrollContainer(pageRef.current);
    if (!scroller) {
      clearGameRankReturnSnapshot();
      return;
    }
    const raf = requestAnimationFrame(() => {
      scroller.scrollTop = restore.scrollTop;
      clearGameRankReturnSnapshot();
    });
    return () => cancelAnimationFrame(raf);
  }, [restore, data]);

  // 玩家榜按需加载（切到该视图才请求；期次/范围/排序变化重新取）
  // 匿名不请求：玩家榜需登录（ADR-397），页面直接渲染登录引导。
  useEffect(() => {
    if (view !== 'players' || anonymous) return;
    let alive = true;
    setPlayersLoading(true);
    setPlayersError(false);
    // 单期视角才把期次传给服务端；聚合范围由 range 决定（ADR-415）
    const scopePeriod = playerRange === 'period' ? period || undefined : undefined;
    void fetchGameRankPlayers(playerRange, 200, playerSort, playerDir, scopePeriod, showSpirits)
      .then((res) => {
        if (!alive) return;
        setPlayers(res.players);
        setPlayerMeta({
          periods: res.periods,
          seasonFallback: res.seasonFallback,
          seasonName: res.season?.name,
        });
      })
      .catch(() => {
        if (alive) {
          // 失败 ≠ 没有玩家：保留 null 并置错误态，页面给「重试」
          setPlayers(null);
          setPlayersError(true);
        }
      })
      .finally(() => {
        if (alive) setPlayersLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [view, period, playersReloadKey, anonymous, playerSort, playerDir, playerRange, showSpirits]);

  const rows = useMemo(() => {
    if (!data) return [];
    return sortFamilies(filterFamilies(data.families, term), sortKey, sortDir);
  }, [data, term, sortKey, sortDir]);

  const withBoard = useMemo(() => {
    if (!data) return 0;
    // 匿名预览只带前 N 行；有榜数用服务端聚合值（不随预览截断）
    return data.boardedFamilies ?? data.families.filter((f) => !f.unranked).length;
  }, [data]);

  /** 名称 → 头像（飙升榜只拿到 familyId）。 */
  const avatarByFamily = useMemo(() => {
    const map = new Map<number, string | null>();
    if (!data) return map;
    for (const row of data.families) {
      const hit = resolveAvatar(pokedexIndex, row);
      map.set(row.familyId, hit ? petAvatarUrl(hit.family.name, hit.form) : null);
    }
    return map;
  }, [data, pokedexIndex]);

  /** 缩略折线数据（名次；榜外按 familyCount+1）。 */
  const sparkOf = useCallback(
    (familyId: number): FamilySpark => {
      if (currentIdx < 0) return { values: [], labels: [] };
      const points = historyByFamily.get(familyId);
      if (!points || points.length === 0) return { values: [], labels: [] };
      const slice = sparkSlice(fromIdx, currentIdx);
      const values: number[] = [];
      const labels: string[] = [];
      for (let i = slice.start; i <= slice.end; i += 1) {
        const p = points[i];
        const valued = p && p.viewCount > 0;
        values.push(valued ? p.rank : familyCount + 1);
        labels.push(`${shortPeriod(historyPeriods[i])} #${valued ? p.rank : '榜外'}`);
      }
      return { values, labels };
    },
    [currentIdx, familyCount, fromIdx, historyByFamily, historyPeriods],
  );

  /** 飙升/反向榜（只有历史窗口覆盖当前期次时才有数据）。 */
  const momentumEntries = useMemo(() => {
    if (!data || currentIdx < 0 || fromIdx < 0) return [];
    const families = data.families.map((f) => ({
      familyId: f.familyId,
      familyName: f.familyName,
      points: historyByFamily.get(f.familyId) ?? [],
    }));
    return buildMomentum(families, fromIdx, currentIdx, momentumDir, familyCount);
  }, [data, currentIdx, fromIdx, historyByFamily, momentumDir, familyCount]);

  /** 名次默认升序、指标默认降序；同名次/同值时按族系 id 稳定。 */
  const defaultDirFor = (key: RankSortKey): RankSortDir => (key === 'rank' ? 'asc' : 'desc');

  const handleSort = (key: RankSortKey) => {
    if (anonymous) return;
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
      return;
    }
    setSortKey(key);
    setSortDir(defaultDirFor(key));
  };

  const handleSortSelect = (key: RankSortKey) => {
    setSortKey(key);
    setSortDir(defaultDirFor(key));
  };

  /** 玩家榜排序：服务端截断前排序（切换指标默认降序，最佳名次默认升序）。 */
  const handlePlayerSort = (key: PlayerSortKey) => {
    if (playerSort === key) {
      setPlayerDir((d) => (d === 'desc' ? 'asc' : 'desc'));
      return;
    }
    setPlayerSort(key);
    setPlayerDir(key === 'bestRank' ? 'asc' : 'desc');
  };

  /** 玩家榜范围切换（ADR-415）：单期用旧四列默认按总分，聚合默认按上榜次数。 */
  const handlePlayerRange = (range: PlayerRange) => {
    setPlayerRange(range);
    setPlayerSort(range === 'period' ? 'totalScore' : 'periods');
    setPlayerDir('desc');
  };

  /** 聚合范围解析说明（期数 / 赛季回退显式提示，禁止让用户以为选了没生效）。 */
  const playerRangeSummary = useMemo(() => {
    if (playerRange === 'period' || !playerMeta) return '';
    const list = playerMeta.periods ?? [];
    const base = t('game_rank_range_resolved', {
      from: list.length ? shortPeriod(list[0]) : '—',
      to: list.length ? shortPeriod(list[list.length - 1]) : '—',
      n: list.length,
    });
    return playerMeta.seasonFallback
      ? `${base} · ${t('game_rank_range_season_fallback')}`
      : base;
  }, [playerRange, playerMeta, t]);

  const openFamily = (familyId: number) => {
    const scroller = findScrollContainer(pageRef.current);
    saveGameRankReturnSnapshot({
      term,
      sortKey,
      sortDir,
      period,
      scrollTop: scroller ? scroller.scrollTop : 0,
      tab: view,
      compare,
      momentumDir,
    });
    navigate(`/game-rank/family/${familyId}`);
  };

  if (loading && !data) {
    return (
      <div style={{ padding: spacing.xl }}>
        <Skeleton width={180} height={26} />
        <div style={{ height: spacing.md }} />
        <Skeleton width="100%" height={120} />
        <div style={{ height: spacing.md }} />
        <Skeleton width="100%" height={360} />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div style={{ padding: spacing.xl }}>
        <HarmonyCard style={{ padding: spacing.xxl, textAlign: 'center' }}>
          <div style={{ color: colors.textSecondary, marginBottom: spacing.md }}>
            {t('game_rank_error')}
          </div>
          <button
            type="button"
            onClick={() => void load(period)}
            style={{
              padding: '8px 20px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {t('retry')}
          </button>
        </HarmonyCard>
      </div>
    );
  }

  if (!data) return null;

  const tabs: ViewKey[] = ['families', 'momentum', 'players'];

  return (
    <div ref={pageRef} style={{ padding: spacing.xl }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: spacing.md,
          flexWrap: 'wrap',
          marginBottom: spacing.md,
        }}
      >
        <div>
          <div style={{ ...typography.h2, color: colors.text }}>{t('game_rank_title')}</div>
          <div style={{ fontSize: 12, color: colors.textSecondary, marginTop: 4 }}>
            {t('game_rank_subtitle')}
          </div>
          {anonymous && (
            <span
              data-testid="game_rank_preview_badge"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                marginTop: 8,
                padding: '3px 10px',
                borderRadius: borderRadius.round,
                background: colors.primarySoft,
                color: colors.primary,
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              <Lock size={11} aria-hidden="true" />
              {t('game_rank_preview_badge', { n: previewLimit })}
            </span>
          )}
        </div>
        {anonymous ? (
          // 匿名只能看最新一期（ADR-397）：不渲染期次下拉，避免误导
          <span
            data-testid="game_rank_period_locked"
            title={t('game_rank_period_login_hint')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 12px',
              borderRadius: borderRadius.round,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.textSecondary,
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            <Lock size={13} color={colors.textTertiary} aria-hidden="true" />
            {shortPeriod(data.period)}（{t('game_rank_latest')}）
          </span>
        ) : (
          periodOptions.length > 0 && (
            <Dropdown
              value={period}
              options={periodOptions}
              onChange={(v) => void load(v)}
              compact
              label={t('game_rank_period_select')}
              ariaLabel={t('game_rank_period_select')}
              align="right"
              testId="game_rank_period_select"
            />
          )
        )}
      </div>

      <HarmonyCard style={{ marginBottom: spacing.md }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.lg, rowGap: spacing.sm }}>
          <StatCell label={t('game_rank_period')} value={shortPeriod(data.period)} />
          <StatCell label={t('game_rank_captured')} value={formatCapturedAt(data.capturedAt)} />
          <StatCell label={t('game_rank_families')} value={formatInt(data.familyCount)} />
          <StatCell
            label={t('game_rank_with_board')}
            value={`${formatInt(withBoard)} / ${formatInt(data.familyCount)}`}
          />
          <StatCell label={t('game_rank_compare')} value={baselineLabel} />
        </div>
      </HarmonyCard>

      {/* 视图切换：族系榜 / 飙升榜 / 玩家榜 */}
      <div style={{ display: 'flex', gap: 8, marginBottom: spacing.md, flexWrap: 'wrap' }}>
        {tabs.map((k) => (
          <button
            key={k}
            type="button"
            data-testid={`game_rank_view_${k}`}
            onClick={() => setView(k)}
            aria-pressed={view === k}
            style={{
              padding: '6px 14px',
              borderRadius: borderRadius.round,
              border: `1px solid ${view === k ? colors.primary : colors.border}`,
              background: view === k ? colors.primarySoft : colors.surface,
              color: view === k ? colors.primary : colors.textSecondary,
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {k === 'families'
              ? t('game_rank_view_families')
              : k === 'momentum'
                ? t('game_rank_view_momentum')
                : t('game_rank_view_players')}
          </button>
        ))}
      </div>

      {/* 搜索 + 排序 + 对比窗口：滚动时置顶（<main> 是滚动容器 ⇒ sticky top:0） */}
      {(view === 'families' || (view === 'momentum' && !anonymous)) && (
        <div
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 12,
            background: colors.background,
            paddingTop: spacing.sm,
            paddingBottom: spacing.sm,
            marginBottom: spacing.sm,
            display: 'flex',
            gap: spacing.sm,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <div
            role="group"
            aria-label={t('game_rank_compare')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              padding: 3,
              borderRadius: 10,
              background: colors.surfaceSecondary,
              border: `1px solid ${colors.border}`,
            }}
          >
            <span style={{ fontSize: 11, color: colors.textTertiary, padding: '0 4px 0 6px' }}>
              {t('game_rank_compare')}
            </span>
            {COMPARE_MODES.map((mode) => {
              const available = compareAvailable(mode.key);
              const days = mode.days;
              // 置灰原因：原来只写 `data-tooltip`，但全仓无任何渲染实现（桌面 hover 无内容、移动端无 hover）
              // ⇒ 改成原生 title + 点击 toast，用户能知道「为什么点不了」（2026-11-26 反馈）。
              const reason = available
                ? ''
                : mode.key === 'season'
                  ? season
                    ? t('game_rank_compare_season_unavailable')
                    : t('game_rank_compare_no_season')
                  : mode.key === 'all'
                    ? t('game_rank_compare_all_unavailable')
                    : days === null
                      ? t('game_rank_data_insufficient')
                      : t('game_rank_compare_insufficient', {
                          from: historyPeriods[0] ? shortPeriod(historyPeriods[0]) : '—',
                          days,
                        });
              return (
                <button
                  key={mode.key}
                  type="button"
                  data-testid={`game_rank_compare_${mode.key}`}
                  aria-pressed={compare === mode.key}
                  aria-disabled={!available}
                  title={reason || undefined}
                  onClick={() => {
                    if (!available) {
                      if (reason) toast(reason, 'info');
                      return;
                    }
                    setCompare(mode.key);
                  }}
                  style={{
                    font: 'inherit',
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '4px 9px',
                    borderRadius: 8,
                    border: 0,
                    cursor: available ? 'pointer' : 'not-allowed',
                    opacity: available ? 1 : 0.4,
                    background: compare === mode.key ? colors.surface : 'transparent',
                    color: compare === mode.key ? colors.text : colors.textSecondary,
                    boxShadow: compare === mode.key ? '0 1px 2px rgba(0,0,0,0.12)' : undefined,
                  }}
                >
                  {t(mode.labelKey)}
                </button>
              );
            })}
          </div>
          {view === 'families' && (
            <>
              <SearchFilterBar
                value={term}
                onChange={setTerm}
                onSubmit={setTerm}
                placeholder={t('game_rank_search_placeholder')}
                clearLabel={t('search_clear')}
              />
              {anonymous ? (
                <span
                  data-testid="game_rank_sort_locked"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 11,
                    color: colors.textTertiary,
                  }}
                >
                  <Lock size={11} aria-hidden="true" />
                  {t('game_rank_sort_login_hint', { n: previewLimit })}
                </span>
              ) : isCompact ? (
                <SortSelect
                  testId="game_rank_sort"
                  options={RANK_SORT_KEYS.map((k) => ({
                    key: k,
                    label: t(SORT_LABEL_KEYS[k]),
                  }))}
                  value={sortKey}
                  dir={sortDir}
                  onSelect={(k) => handleSortSelect(k as RankSortKey)}
                  onToggleDir={() => handleSort(sortKey)}
                />
              ) : null}
            </>
          )}
          {view === 'momentum' && (
            <span style={{ fontSize: 11, color: colors.textTertiary }}>
              {currentIdx < 0 ? t('game_rank_history_out_of_window') : ''}
            </span>
          )}
        </div>
      )}

      {view !== 'families' && anonymous ? (
        <GameRankLoginGate
          title={t('game_rank_login_gate_title')}
          description={t(
            view === 'players' ? 'game_rank_players_login_desc' : 'game_rank_momentum_login_desc',
            { n: previewLimit },
          )}
          onLogin={goLogin}
        />
      ) : view === 'players' ? (
        <>
          {/* 范围切换（ADR-415）：本期 = 旧四列口径；其余 = 生涯聚合（服务端算） */}
          <div
            role="group"
            aria-label={t('game_rank_range')}
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
              marginBottom: spacing.sm,
            }}
          >
            <span style={{ fontSize: 11, color: colors.textTertiary, padding: '0 2px' }}>
              {t('game_rank_range')}
            </span>
            {PLAYER_RANGES.map((r) => (
              <button
                key={r.key}
                type="button"
                data-testid={`game_rank_range_${r.key}`}
                aria-pressed={playerRange === r.key}
                onClick={() => handlePlayerRange(r.key)}
                style={{
                  font: 'inherit',
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '5px 10px',
                  borderRadius: 8,
                  border: `1px solid ${colors.border}`,
                  cursor: 'pointer',
                  background: playerRange === r.key ? colors.primarySoft : colors.surface,
                  color: playerRange === r.key ? colors.primary : colors.textSecondary,
                }}
              >
                {t(r.labelKey)}
              </button>
            ))}
            {playerRangeSummary && (
              <span
                data-testid="game_rank_range_summary"
                style={{ fontSize: 11, color: colors.textTertiary, marginLeft: 2 }}
              >
                {playerRangeSummary}
              </span>
            )}
          </div>
          <GameRankPlayersTable
            players={players}
            loading={playersLoading}
            isCompact={isCompact}
            error={playersError}
            period={period}
            career={playerRange !== 'period'}
            rangeSummary={playerRangeSummary}
            sortKey={playerSort}
            sortDir={playerDir}
            onSort={handlePlayerSort}
            showSpirits={showSpirits}
            onShowSpiritsChange={setGameRankSpiritsShown}
            avatarOf={(familyId) => avatarByFamily.get(familyId) ?? null}
            onRetry={() => {
              clearGameRankCache();
              setPlayersReloadKey((k) => k + 1);
            }}
          />
        </>
      ) : view === 'momentum' ? (
        <GameRankMomentumTable
          entries={momentumEntries}
          dir={momentumDir}
          onDirChange={setMomentumDir}
          baselineLabel={baselineLabel}
          periods={historyPeriods}
          fromIdx={fromIdx}
          toIdx={currentIdx}
          isCompact={isCompact}
          familyCount={familyCount}
          avatarOf={(familyId) => avatarByFamily.get(familyId) ?? null}
          onOpen={openFamily}
        />
      ) : (
        <HarmonyCard padding="0">
          {!isCompact && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: FAMILY_GRID_WIDE,
                gap: spacing.md,
                padding: '10px 14px',
                fontSize: 11,
                color: colors.textTertiary,
              }}
            >
              <SortHeader
                label={t('game_rank_col_rank')}
                active={sortKey === 'rank'}
                dir={sortDir}
                onClick={() => handleSort('rank')}
                align="left"
                testId="game_rank_sort_header_rank"
                tooltip={t('game_rank_rank_official_hint')}
              />
              <span>{t('game_rank_col_family')}</span>
              <SortHeader
                label={t('game_rank_col_heat')}
                active={sortKey === 'heat'}
                dir={sortDir}
                onClick={() => handleSort('heat')}
                testId="game_rank_sort_header_heat"
                tooltip={t('game_rank_col_heat_hint')}
              />
              <span style={{ textAlign: 'right' }}>{t('game_rank_col_trend')}</span>
              <SortHeader
                label={t('game_rank_col_members')}
                active={sortKey === 'viewCount'}
                dir={sortDir}
                onClick={() => handleSort('viewCount')}
                testId="game_rank_sort_header_viewCount"
              />
              <SortHeader
                label={t('game_rank_col_top1')}
                active={sortKey === 'top1'}
                dir={sortDir}
                onClick={() => handleSort('top1')}
                testId="game_rank_sort_header_top1"
              />
              <SortHeader
                label={t('game_rank_col_mean')}
                active={sortKey === 'meanScore'}
                dir={sortDir}
                onClick={() => handleSort('meanScore')}
                testId="game_rank_sort_header_meanScore"
              />
              <SortHeader
                label={t('game_rank_col_min')}
                active={sortKey === 'minScore'}
                dir={sortDir}
                onClick={() => handleSort('minScore')}
                testId="game_rank_sort_header_minScore"
              />
            </div>
          )}
          {rows.length === 0 ? (
            <div style={{ padding: spacing.xl }}>
              <EmptyState
                title={t(anonymous ? 'game_rank_preview_empty_title' : 'game_rank_empty')}
                subtitle={t(anonymous ? 'game_rank_preview_empty_hint' : 'game_rank_empty_hint', {
                  n: previewLimit,
                })}
              />
            </div>
          ) : (
            <>
              {rows.map((row) => {
                const points = historyByFamily.get(row.familyId) ?? [];
                const delta =
                  currentIdx >= 0
                    ? familyDelta(points, fromIdx, currentIdx, familyCount)
                    : null;
                const avatar = resolveAvatar(pokedexIndex, row);
                return (
                  <GameRankFamilyRow
                    key={row.familyId}
                    row={row}
                    avatarSrc={avatar ? petAvatarUrl(avatar.family.name, avatar.form) : null}
                    isCompact={isCompact}
                    sortKey={sortKey}
                    delta={delta}
                    spark={sparkOf(row.familyId)}
                    onOpen={() => openFamily(row.familyId)}
                  />
                );
              })}
              {anonymous && (
                <GameRankPreviewLock
                  limit={previewLimit}
                  total={previewTotal}
                  onLogin={goLogin}
                />
              )}
            </>
          )}
        </HarmonyCard>
      )}

      <div
        style={{
          marginTop: spacing.md,
          fontSize: 11,
          color: colors.textTertiary,
          lineHeight: 1.6,
        }}
      >
        {anonymous && (
          <div style={{ marginBottom: 4 }}>{t('game_rank_preview_footer', { n: previewLimit })}</div>
        )}
        {t('game_rank_footer_note')}
      </div>
    </div>
  );
}
