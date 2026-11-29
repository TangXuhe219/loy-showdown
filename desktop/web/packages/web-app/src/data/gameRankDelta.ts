/**
 * 羁绊排行「变化」纯逻辑（ADR-395）：对比窗口、差分、微趋势切片、飙升/反向榜。
 *
 * 口径（用户 2026-11-23 拍板；2026-11-26 修正端点归属）：
 * - 对比窗口 = 较上期 / 近7天 / 近2周 / 近1月（30 天）：目标日 = **当期 −(N−1) 天**
 *   （即「最近 N 天（含当期）」），再按**日期**取「不晚于目标日的最近一期」；
 *   数据不足返回 -1（页面置灰，禁止回退到最早一期冒充窗口）。
 *   端点归属修正原因：2026-11-26 前取的是「当期 −N 天」，日频下要攒到第 8 期才开放，
 *   而用户口径是 11-20…11-26 这 7 期就构成「近7天」（实际变化跨 6 天，标签会写出期数）。
 *   仍按日期锚定（不按期数）：采集节奏从日更切周更时语义不会漂移。
 * - 榜外按 `familyCount + 1` 计入名次变化；`新上榜 / 掉榜` 单独成类。
 * - 飙升/反向榜按**综合分变化**排序，纳入门槛 `|Δheat| ≥ 0.5` 或 `|Δmove| ≥ 5`。
 *
 * 本模块不重算热度（L1-003 / L1-016 / L1-018），只做表现层差分。
 */
import type { HeatHistoryPoint } from '../api/gameRank';

export type CompareMode = 'prev' | 'd7' | 'd14' | 'd30' | 'season' | 'all';

/** 窗口定义（i18n key 与天数单源；`prev`/`season`/`all` 不按天数）。 */
export const COMPARE_MODES: ReadonlyArray<{
  key: CompareMode;
  labelKey: string;
  days: number | null;
}> = [
  { key: 'prev', labelKey: 'game_rank_compare_prev', days: null },
  { key: 'd7', labelKey: 'game_rank_compare_d7', days: 7 },
  { key: 'd14', labelKey: 'game_rank_compare_d14', days: 14 },
  { key: 'd30', labelKey: 'game_rank_compare_d30', days: 30 },
  { key: 'season', labelKey: 'game_rank_compare_season', days: null },
  { key: 'all', labelKey: 'game_rank_compare_all', days: null },
];

/** 飙升/反向榜纳入门槛（用户确认）。 */
export const MOMENTUM_MIN_HEAT = 0.5;
export const MOMENTUM_MIN_RANK = 5;

const DAY_MS = 86_400_000;

function periodMs(period: string): number {
  // 期次键为 `YYYY-MM-DD`：统一按 UTC 零点解析，避免本地时区把「7 天」算成 6 或 8 天
  return Date.parse(`${period}T00:00:00Z`);
}

/**
 * 基准期下标；`-1` = 该时间窗数据不足（现有最早一期仍晚于目标日）。
 *
 * 目标日 = 当期 −(N−1) 天 ⇒ 与当期合计覆盖 N 个日历日（「最近 N 天，含当期」）；
 * `seasonSince`（当前赛季起始日）供「赛季」窗口定位首个不早于它的期次；
 * 「总」= 最早一期。`currentIdx` 必须指向 `periods` 内的一期；`prev` 即前一期。
 */
export function compareIndex(
  periods: readonly string[],
  currentIdx: number,
  mode: CompareMode,
  seasonSince?: string | null,
): number {
  if (currentIdx <= 0 || currentIdx >= periods.length) return -1;
  if (mode === 'prev') return currentIdx - 1;
  if (mode === 'all') return 0;
  if (mode === 'season') {
    if (!seasonSince) return -1; // 无赛季单源 ⇒ 不可用（禁止静默回退）
    const idx = periods.findIndex((p) => p >= seasonSince);
    return idx >= 0 && idx < currentIdx ? idx : -1;
  }
  const days = COMPARE_MODES.find((m) => m.key === mode)?.days ?? null;
  if (days === null) return currentIdx - 1;
  const current = periodMs(periods[currentIdx]);
  if (Number.isNaN(current)) return currentIdx - 1;
  // −(N−1)：当期与基准期同为「最近 N 天」的两端（N 期日频点），不是「N 天前」那一期
  const target = current - (days - 1) * DAY_MS;
  let best = -1;
  for (let i = 0; i < currentIdx; i += 1) {
    const t = periodMs(periods[i]);
    if (!Number.isNaN(t) && t <= target) best = i;
  }
  return best;
}

export type DeltaKind = 'both' | 'new' | 'out' | 'none';

export interface FamilyDelta {
  kind: DeltaKind;
  /** 名次变化（正 = 前进）；new/out 恒为 0，幅度看 `move`。 */
  rankDelta: number;
  /** 等效名次变化（榜外按 familyCount+1），用于排序与门槛。 */
  move: number;
  heatDelta: number;
  top1Delta: number;
  viewCountDelta: number;
  /** 平均分变化（窄屏按「均分线」排序时展示）。 */
  meanDelta: number;
  /** 最低分变化（窄屏按「入榜线」排序时展示）。 */
  minDelta: number;
}

export function boarded(p: HeatHistoryPoint | null | undefined): boolean {
  return !!p && p.viewCount > 0;
}

/**
 * 两期差分。
 *
 * - 两期都未上榜 → `none`（不显示变化）；
 * - 基准期未上榜、当期上榜 → `new`（新上榜）；
 * - 基准期上榜、当期未上榜 → `out`（掉榜）；
 * - 否则 `both`。
 */
export function familyDelta(
  points: readonly HeatHistoryPoint[],
  fromIdx: number,
  toIdx: number,
  familyCount: number,
): FamilyDelta | null {
  if (fromIdx < 0 || toIdx < 0 || toIdx >= points.length) return null;
  const from = points[fromIdx];
  const to = points[toIdx];
  if (!from || !to) return null;
  const outOfBoard = familyCount + 1;
  const fromBoarded = boarded(from);
  const toBoarded = boarded(to);
  if (!fromBoarded && !toBoarded) {
    return {
      kind: 'none',
      rankDelta: 0,
      move: 0,
      heatDelta: 0,
      top1Delta: 0,
      viewCountDelta: 0,
      meanDelta: 0,
      minDelta: 0,
    };
  }
  const raw = {
    heatDelta: to.heat - from.heat,
    top1Delta: to.top1 - from.top1,
    viewCountDelta: to.viewCount - from.viewCount,
    meanDelta: to.mean - from.mean,
    minDelta: to.min - from.min,
  };
  if (!fromBoarded) {
    return { kind: 'new', rankDelta: 0, move: outOfBoard - to.rank, ...raw };
  }
  if (!toBoarded) {
    return { kind: 'out', rankDelta: 0, move: -(outOfBoard - from.rank), ...raw };
  }
  const rankDelta = from.rank - to.rank;
  return { kind: 'both', rankDelta, move: rankDelta, ...raw };
}

/** 缩略折线切片：覆盖所选窗口；不足 `minPoints` 点时补足到最近 N 期（有数据时）。 */
export function sparkSlice(
  fromIdx: number,
  toIdx: number,
  minPoints = 3,
): { start: number; end: number } {
  const end = Math.max(0, toIdx);
  let start = fromIdx >= 0 ? fromIdx : end;
  if (end - start + 1 < minPoints) start = Math.max(0, end - minPoints + 1);
  return { start, end };
}

/** 名次变化文案：`新上榜` / `掉榜` / `↑N` / `↓N` / `—`。 */
export function formatRankMove(delta: FamilyDelta | null): string {
  if (!delta) return '';
  if (delta.kind === 'new') return '新上榜';
  if (delta.kind === 'out') return '掉榜';
  if (!delta.rankDelta) return '—';
  return delta.rankDelta > 0 ? `↑${delta.rankDelta}` : `↓${Math.abs(delta.rankDelta)}`;
}

/** 数值差文案（1 位小数或整数）；|v| 低于半个显示单位时返回 `—`。 */
export function formatSigned(v: number, digits: 0 | 1 = 1): string {
  if (!Number.isFinite(v)) return '—';
  const threshold = digits === 1 ? 0.05 : 0.5;
  if (Math.abs(v) < threshold) return '—';
  const abs = digits === 1
    ? Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    : Math.round(Math.abs(v)).toLocaleString('zh-CN');
  return `${v > 0 ? '+' : '−'}${abs}`;
}

export type MomentumDir = 'up' | 'down';

export interface MomentumFamily {
  familyId: number;
  familyName: string;
  points: HeatHistoryPoint[];
}

export interface MomentumEntry {
  family: MomentumFamily;
  delta: FamilyDelta;
}

/** 是否达到涨/跌榜纳入门槛（方向 + 幅度）。 */
export function isMomentum(delta: FamilyDelta | null, dir: MomentumDir): boolean {
  if (!delta || delta.kind === 'none') return false;
  if (dir === 'down' ? delta.heatDelta >= 0 : delta.heatDelta <= 0) return false;
  return (
    Math.abs(delta.heatDelta) >= MOMENTUM_MIN_HEAT || Math.abs(delta.move) >= MOMENTUM_MIN_RANK
  );
}

/**
 * 涨/跌榜：按综合分变化排序（正向降序、反向升序），同分按名次变化、
 * 再按当期综合分降序；只保留达到门槛的家族。
 */
export function buildMomentum(
  families: readonly MomentumFamily[],
  fromIdx: number,
  toIdx: number,
  dir: MomentumDir,
  familyCount: number,
): MomentumEntry[] {
  const out: MomentumEntry[] = [];
  for (const family of families) {
    const delta = familyDelta(family.points, fromIdx, toIdx, familyCount);
    if (!delta || !isMomentum(delta, dir)) continue;
    out.push({ family, delta });
  }
  const heatAt = (e: MomentumEntry) => e.family.points[toIdx]?.heat ?? 0;
  out.sort((a, b) => {
    const heat = dir === 'down'
      ? a.delta.heatDelta - b.delta.heatDelta
      : b.delta.heatDelta - a.delta.heatDelta;
    if (heat !== 0) return heat;
    const move = dir === 'down'
      ? a.delta.move - b.delta.move
      : b.delta.move - a.delta.move;
    if (move !== 0) return move;
    return heatAt(b) - heatAt(a);
  });
  return out;
}

/** 窗口内计数（摘要用）：达到 ±5 的只数。 */
export function countHeatAtLeast(entries: readonly MomentumEntry[], min: number): number {
  return entries.filter((e) => e.delta.heatDelta >= min).length;
}

export function countHeatAtMost(entries: readonly MomentumEntry[], max: number): number {
  return entries.filter((e) => e.delta.heatDelta <= max).length;
}
