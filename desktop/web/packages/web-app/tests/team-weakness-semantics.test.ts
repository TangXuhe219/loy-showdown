/**
 * 队伍弱点/抵抗计数的双属性复合口径单测（CORR-LINEUP-008 · DBT-ENGINE-011 收敛）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-weakness-semantics.test.ts
 *
 * 口径：复合倍率 = 克制加法叠加 `1+weak` × 抵抗乘法叠加 `0.5^resist`，一克一抗 = 1.0
 * 自然抵消——**不计**伪弱点/伪抵抗（旧「任一被克/被抵抗即计」已废弃）。
 *
 * 与 Android PetPositionAnalyzerWeaknessTest 七用例镜像（同名同义契约 L1-012）。
 *
 * ✅ 符合 L2-004（纯逻辑可独立测试）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ALL_TYPES, teamWeaknessCounts, teamResistanceCounts } from '../src/core/teamAnalysis.ts';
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

test('一克一抗抵消：不计伪弱点也不计伪抵抗（实机熔岩布丁 水/火 vs 草）', () => {
  // grass 克 water(2x) 且被 fire 抵抗(0.5x) → 复合 2.0×0.5 = 1.0 中性。
  const chart = chartWith([
    ['grass', 'water', 2],
    ['grass', 'fire', 0.5],
  ]);
  const members = [{ types: ['water', 'fire'] }];
  assert.equal(teamWeaknessCounts(chart, members)['grass'], undefined, '1.0x 中性不得计为被克制');
  assert.equal(teamResistanceCounts(chart, members)['grass'], undefined, '1.0x 中性不得计为抵抗');
});

test('一克一抗反向同样抵消（实机炮米花 草/火 vs 冰）', () => {
  const chart = chartWith([
    ['ice', 'grass', 2],
    ['ice', 'fire', 0.5],
  ]);
  const members = [{ types: ['grass', 'fire'] }];
  assert.equal(teamWeaknessCounts(chart, members)['ice'], undefined);
  assert.equal(teamResistanceCounts(chart, members)['ice'], undefined);
});

test('单克 2x 计弱', () => {
  const chart = chartWith([['grass', 'water', 2]]);
  assert.equal(teamWeaknessCounts(chart, [{ types: ['water'] }])['grass'], 1);
});

test('双克 3x 同样计弱（≥2 阈值覆盖 2x/3x 两档）', () => {
  const chart = chartWith([
    ['fire', 'grass', 2],
    ['fire', 'bug', 2],
  ]);
  assert.equal(teamWeaknessCounts(chart, [{ types: ['grass', 'bug'] }])['fire'], 1);
});

test('单抗 0.5 计抗', () => {
  const chart = chartWith([['grass', 'fire', 0.5]]);
  assert.equal(teamResistanceCounts(chart, [{ types: ['fire'] }])['grass'], 1);
});

test('双抗 0.25 同样计抗（≤0.5 阈值覆盖 0.5x/0.25x 两档）', () => {
  const chart = chartWith([
    ['grass', 'fire', 0.5],
    ['grass', 'flying', 0.5],
  ]);
  assert.equal(teamResistanceCounts(chart, [{ types: ['fire', 'flying'] }])['grass'], 1);
});

test('实机回归钉：测试队伍1 草系 0 只被克、冰系 3 只（旧口径草=1/冰=4）', () => {
  // 魔力猫草 / 寂灭骨龙龙幽 / 熔岩布丁水火 / 春花兔草 / 炮米花草火——
  // 旧「取较大倍率」口径：草=1（熔岩布丁伪弱点）、冰=4（炮米花伪弱点）；
  // 复合口径：草=0、冰=3（魔力猫/寂灭骨龙/春花兔）、火=3（魔力猫/春花兔/炮米花）。
  const chart = chartWith([
    // 草行（对齐 damage-core full_type_chart）
    ['grass', 'water', 2],
    ['grass', 'fire', 0.5],
    ['grass', 'dragon', 0.5],
    // 冰行
    ['ice', 'grass', 2],
    ['ice', 'dragon', 2],
    ['ice', 'fire', 0.5],
    // 火行
    ['fire', 'grass', 2],
    ['fire', 'water', 0.5],
    ['fire', 'dragon', 0.5],
  ]);
  const members = [
    { name: '魔力猫', types: ['grass'] },
    { name: '寂灭骨龙', types: ['dragon', 'ghost'] },
    { name: '熔岩布丁', types: ['water', 'fire'] },
    { name: '春花兔', types: ['grass'] },
    { name: '炮米花', types: ['grass', 'fire'] },
  ];
  const weakness = teamWeaknessCounts(chart, members);
  assert.equal(weakness['grass'] ?? 0, 0, '草系不得再报伪弱点（熔岩布丁一克一抗已抵消）');
  assert.equal(weakness['ice'], 3, '冰系 3 只真实被克（炮米花一克一抗不计）');
  assert.equal(weakness['fire'], 3);
});
