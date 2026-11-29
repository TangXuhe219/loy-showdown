/**
 * 羁绊排行「变化」纯逻辑回归（ADR-395）。
 *
 * 锁定的实际行为：
 * 1. 对比窗口：目标日 = 当期 −(N−1) 天（最近 N 天含当期），按日期取「不晚于目标日的最近一期」；
 *    数据不足返回 -1（页面置灰）；
 * 2. 差分四类：both / new / out / none；榜外按 familyCount+1 计等效名次；
 * 3. 缩略折线切片：覆盖窗口，不足 3 点补足；
 * 4. 涨/跌榜：按综合分变化排序 + `|Δheat|≥0.5 或 |Δmove|≥5` 门槛 + 方向过滤。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/game-rank-delta.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMomentum,
  compareIndex,
  familyDelta,
  formatRankMove,
  formatSigned,
  isMomentum,
  sparkSlice,
  type MomentumFamily,
} from '../src/data/gameRankDelta';
import type { HeatHistoryPoint } from '../src/api/gameRank';

function pt(partial: Partial<HeatHistoryPoint> = {}): HeatHistoryPoint {
  return {
    rank: 10,
    heat: 50,
    viewCount: 20,
    viewCountCapped: false,
    top1: 7000,
    mean: 6000,
    min: 5000,
    ...partial,
  };
}

test('compareIndex：较上期取前一期', () => {
  const periods = ['2026-11-21', '2026-11-22', '2026-11-23'];
  assert.equal(compareIndex(periods, 2, 'prev'), 1);
  assert.equal(compareIndex(periods, 1, 'prev'), 0);
  assert.equal(compareIndex(periods, 0, 'prev'), -1);
});

test('compareIndex：近7天需 7 个日历日（含当期），够则取目标日', () => {
  const short = ['2026-11-21', '2026-11-22', '2026-11-23'];
  assert.equal(compareIndex(short, 2, 'd7'), -1);
  const long = [
    '2026-11-16',
    '2026-11-17',
    '2026-11-20',
    '2026-11-21',
    '2026-11-22',
    '2026-11-23',
  ];
  // 11-23 为当期 ⇒ 最近 7 天 = 11-17…11-23，取不晚于 11-17 的最近一期（11-17）
  assert.equal(compareIndex(long, 5, 'd7'), 1);
  // 11-23 往前 14 天窗口 = 11-10…11-23，无更早期 ⇒ 数据不足
  assert.equal(compareIndex(long, 5, 'd14'), -1);
});

test('compareIndex：赛季 / 总 窗口（ADR-415）', () => {
  const periods = ['2026-11-05', '2026-11-20', '2026-11-22', '2026-11-23'];
  // 赛季 since 11-21 ⇒ 首个不早于它的期次 11-22；当期 11-23 ⇒ 基线 11-22
  assert.equal(compareIndex(periods, 3, 'season', '2026-11-21'), 2);
  // 当期即赛季首期 ⇒ 数据不足
  assert.equal(compareIndex(periods, 2, 'season', '2026-11-21'), -1);
  // 无赛季单源 ⇒ 不可用（不静默回退）
  assert.equal(compareIndex(periods, 3, 'season', null), -1);
  // 总 = 最早一期；当期即最早一期 ⇒ 数据不足
  assert.equal(compareIndex(periods, 3, 'all'), 0);
  assert.equal(compareIndex(periods, 0, 'all'), -1);
});

test('compareIndex：线上实况 11-20…11-26 七期即可点「近7天」（2026-11-26 用户口径）', () => {
  const periods = [
    '2026-11-20',
    '2026-11-21',
    '2026-11-22',
    '2026-11-23',
    '2026-11-24',
    '2026-11-25',
    '2026-11-26',
  ];
  // 当期 11-26：目标日 11-20 ⇒ 命中最早一期，窗口 = 7 期
  assert.equal(compareIndex(periods, 6, 'd7'), 0);
  // 近2周仍需 11-13 及更早的期次 ⇒ 未开放
  assert.equal(compareIndex(periods, 6, 'd14'), -1);
  assert.equal(compareIndex(periods, 6, 'd30'), -1);
  // 较上期不受端点归属影响
  assert.equal(compareIndex(periods, 6, 'prev'), 5);
});

test('familyDelta：both 给名次差与综合分差', () => {
  const points = [pt({ rank: 10, heat: 50 }), pt({ rank: 7, heat: 55.5, top1: 8000, viewCount: 25 })];
  const d = familyDelta(points, 0, 1, 218);
  assert.equal(d?.kind, 'both');
  assert.equal(d?.rankDelta, 3);
  assert.equal(d?.move, 3);
  assert.equal(d?.heatDelta, 5.5);
  assert.equal(d?.top1Delta, 1000);
  assert.equal(d?.viewCountDelta, 5);
});

test('familyDelta：新上榜按榜外 N+1 计名次幅度', () => {
  const points = [pt({ rank: 0, heat: 0, viewCount: 0, top1: 0, mean: 0, min: 0 }), pt({ rank: 96, heat: 44.5 })];
  const d = familyDelta(points, 0, 1, 218);
  assert.equal(d?.kind, 'new');
  assert.equal(d?.move, 123); // 219 - 96
  assert.equal(formatRankMove(d), '新上榜');
});

test('familyDelta：掉榜为负向等效变化', () => {
  const points = [pt({ rank: 100 }), pt({ rank: 0, heat: 0, viewCount: 0, top1: 0, mean: 0, min: 0 })];
  const d = familyDelta(points, 0, 1, 218);
  assert.equal(d?.kind, 'out');
  assert.equal(d?.move, -(219 - 100));
  assert.equal(formatRankMove(d), '掉榜');
});

test('familyDelta：两期都未上榜 = none', () => {
  const zero = pt({ rank: 0, heat: 0, viewCount: 0, top1: 0, mean: 0, min: 0 });
  const d = familyDelta([zero, zero], 0, 1, 218);
  assert.equal(d?.kind, 'none');
  assert.equal(formatRankMove(d), '—');
});

test('sparkSlice：不足 3 点补足，长窗口保留起点', () => {
  assert.deepEqual(sparkSlice(1, 2), { start: 0, end: 2 });
  assert.deepEqual(sparkSlice(0, 5), { start: 0, end: 5 });
  assert.deepEqual(sparkSlice(-1, 2), { start: 0, end: 2 });
});

test('buildMomentum：方向过滤 + 门槛 + 综合分排序', () => {
  const mk = (id: number, heat: number, rank: number): MomentumFamily => ({
    familyId: id,
    familyName: `族系${id}`,
    points: [
      pt({ rank: 50, heat: 40 }),
      pt({ rank, heat }),
    ],
  });
  const families = [
    mk(1, 40.3, 49), // 微涨 +0.3：不入榜
    mk(2, 45.5, 45), // +5.5
    mk(3, 33.2, 70), // -6.8
    mk(4, 34.9, 30), // -5.1
  ];
  const up = buildMomentum(families, 0, 1, 'up', 218);
  assert.deepEqual(up.map((e) => e.family.familyId), [2]);
  const down = buildMomentum(families, 0, 1, 'down', 218);
  assert.deepEqual(down.map((e) => e.family.familyId), [3, 4]);
  assert.equal(isMomentum(down[1].delta, 'down'), true);
  assert.equal(isMomentum(down[1].delta, 'up'), false);
});

test('buildMomentum：名次变化达到 5 但综合分微动也纳入', () => {
  const fam: MomentumFamily = {
    familyId: 9,
    familyName: '族系9',
    points: [pt({ rank: 60, heat: 40 }), pt({ rank: 54, heat: 40.2 })],
  };
  const up = buildMomentum([fam], 0, 1, 'up', 218);
  assert.equal(up.length, 1);
});

test('formatSigned：正负号与一位小数', () => {
  assert.equal(formatSigned(3.45), '+3.5');
  assert.equal(formatSigned(-1.2), '−1.2');
  assert.equal(formatSigned(0.01), '—');
  assert.equal(formatSigned(12, 0), '+12');
});
