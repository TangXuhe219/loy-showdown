/**
 * 配队阵容分析「点击系别轻提示」反查纯函数单测（ADR-312，2026-11-07）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-type-hints.test.ts
 *
 * 覆盖：
 * - `defenseCounteredBy`（打击面 chip = 防守属性）→ 只列 2x 克制它的攻击属性，ALL_TYPES 顺序；
 * - `attackResistedBy`（抵抗面 chip = 攻击属性）→ 只列 0.5x 抵抗它的防守属性，ALL_TYPES 顺序；
 * - 方向不可互换（火被水克 ⇏ 火克水）；
 * - 0x（免疫）不计入「抵抗」；缺省行/空表一律空列表（提示层回退「无」）；
 * - 产出为引擎属性键（小写英文），非本地化显示名（locale 无关契约）。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ALL_TYPES, attackResistedBy, defenseCounteredBy } from '../src/core/teamAnalysis.ts';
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

/** 火系 fixture（与 assets/seed_data/type_chart.json 一致的方向样本）：
 *  水/地面 克制火；水/地面/龙 抵抗火（火打它们 0.5x）。 */
const FIRE_CHART = chartWith([
  ['water', 'fire', 2],
  ['ground', 'fire', 2],
  ['fire', 'water', 0.5],
  ['fire', 'ground', 0.5],
  ['fire', 'dragon', 0.5],
]);

test('defenseCounteredBy：只列 2x 克制该防守属性的攻击属性（ALL_TYPES 顺序）', () => {
  assert.deepEqual(defenseCounteredBy(FIRE_CHART, 'fire'), ['water', 'ground']);
  // 方向不可互换：火没有被自己克制（chart[fire][fire] 缺省 1x）
  assert.ok(!defenseCounteredBy(FIRE_CHART, 'fire').includes('fire'));
});

test('attackResistedBy：只列 0.5x 抵抗该攻击属性的防守属性（ALL_TYPES 顺序）', () => {
  assert.deepEqual(attackResistedBy(FIRE_CHART, 'fire'), ['water', 'ground', 'dragon']);
});

test('两个方向互不替代：火被水克制 ≠ 水抵抗火之外的任何方向', () => {
  // 「克制火的属性」= 攻击方视角（水/地面）
  assert.deepEqual(defenseCounteredBy(FIRE_CHART, 'fire'), ['water', 'ground']);
  // 「抵抗水的属性」= 防守方视角，fixture 里只有火打水 0.5x，水被谁抵抗仍为全 1x
  assert.deepEqual(attackResistedBy(FIRE_CHART, 'water'), []);
});

test('无关系属性：克制/抵抗列表均为空（提示层回退「无」）', () => {
  assert.deepEqual(defenseCounteredBy(FIRE_CHART, 'grass'), []);
  assert.deepEqual(attackResistedBy(FIRE_CHART, 'normal'), []);
  assert.deepEqual(defenseCounteredBy({}, 'fire'), []);
  assert.deepEqual(attackResistedBy({}, 'fire'), []);
});

test('0x（免疫）不计入抵抗，也不计入克制', () => {
  const chart = chartWith([['bug', 'ghost', 0]]);
  assert.deepEqual(attackResistedBy(chart, 'bug'), []);
  assert.deepEqual(defenseCounteredBy(chart, 'ghost'), []);
});
