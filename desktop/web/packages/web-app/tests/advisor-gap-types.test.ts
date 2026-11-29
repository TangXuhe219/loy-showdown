/**
 * 打击缺口排序纯函数单测（2026-10-06 根修 · 配队军师保底候选池 gap_types 契约）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/advisor-gap-types.test.ts
 *
 * 覆盖：
 * - 全覆盖（任一攻击属性在 1x 全通表下覆盖全部防守属性）→ 空数组（不上送字段）；
 * - 评分 = 能 2x 克制的「未覆盖」防守属性数，降序；0 分属性不入列；
 * - 已被 ≥1x 覆盖的防守属性不算缺口（0.5x 抵抗的算）；
 * - topN 截断与并列稳定（ALL_TYPES 顺序）；
 * - 产出为引擎属性键（小写英文），非本地化显示名（locale 无关契约）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ALL_TYPES, rankCoverageGapTypes, teamCoverage } from '../src/core/teamAnalysis.ts';
import type { TypeChart } from '../src/data/typeChartCatalog.ts';

/** 最小克制表 fixture：全 1x 基线 + 指定 (atk, def) 覆写 */
function chartWith(overrides: Array<[string, string, number]>): TypeChart {
  const chart: TypeChart = {};
  for (const atk of ALL_TYPES) {
    chart[atk] = {};
    for (const def of ALL_TYPES) chart[atk][def] = 1;
  }
  for (const [atk, def, v] of overrides) chart[atk][def] = v;
  return chart;
}

test('全覆盖 → 空数组（不上送 gap_types）', () => {
  const chart = chartWith([]);
  // 全 1x 表：任一攻击技能类型即覆盖全部 18 防守属性（≥1x 即 covered）
  const gaps = rankCoverageGapTypes(chart, ['normal'], 3);
  assert.deepEqual(gaps, []);
  assert.equal(teamCoverage(chart, ['normal']).covered.size, ALL_TYPES.length);
});

test('评分降序：能 2x 克制最多未覆盖属性的攻击属性排第一；0 分不入列', () => {
  // 我方只有 normal 攻击（全 1x 覆盖下不产生缺口）→ 改造为 normal 被 bug 抵抗：
  // bug 成为未覆盖缺口；fire 2x 克制 bug、grass 仅 1x 克制 bug、electric 无 2x 目标。
  const chart = chartWith([
    ['normal', 'bug', 0.5],
    ['fire', 'bug', 2],
    ['grass', 'bug', 1],
  ]);
  const gaps = rankCoverageGapTypes(chart, ['normal'], 3);
  assert.deepEqual(gaps, ['fire'], '只有 fire 能 2x 命中缺口；grass/electric 0 分不入列');
});

test('未覆盖口径：<1x（含 0.5x 抵抗）算缺口，≥1x 不算', () => {
  // normal 对 water 0.5x（缺口）、对 ice 1x（非缺口）；fire 对 water 2x。
  const chart = chartWith([
    ['normal', 'water', 0.5],
    ['fire', 'water', 2],
    ['ice', 'water', 2],
  ]);
  const gaps = rankCoverageGapTypes(chart, ['normal'], 3);
  // fire 与 ice 均 1 分并列 → ALL_TYPES 顺序（fire 在 ice 前）
  assert.deepEqual(gaps, ['fire', 'ice']);
});

test('topN 截断与并列稳定（ALL_TYPES 顺序）', () => {
  // 三个缺口 bug/ghost/dark；fire 三杀居首，ice 与 dragon 各 1 分并列取 ALL_TYPES 靠前者。
  const chart = chartWith([
    ['normal', 'bug', 0.5],
    ['normal', 'ghost', 0.5],
    ['normal', 'dark', 0.5],
    ['fire', 'bug', 2],
    ['fire', 'ghost', 2],
    ['fire', 'dark', 2],
    ['ice', 'bug', 2],
    ['dragon', 'dark', 2],
  ]);
  const top2 = rankCoverageGapTypes(chart, ['normal'], 2);
  assert.deepEqual(top2, ['fire', 'ice'], 'fire 3 分居首；并列 1 分按 ALL_TYPES 顺序取 ice');
  const all = rankCoverageGapTypes(chart, ['normal'], 99);
  assert.deepEqual(all, ['fire', 'ice', 'dragon'], '不截断时按分数+枚举序全量返回');
  assert.equal(all.every((t) => t === t.toLowerCase() && !t.includes('系')), true, '产出为引擎属性键');
});
