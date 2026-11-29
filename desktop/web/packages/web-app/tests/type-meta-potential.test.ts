/**
 * 潜力精灵门槛过滤单测（ADR-133 P5 方向 c）。
 *
 * 覆盖面：六维综合分 ≥40 保留、低于门槛剔除、**无数据不猜直接剔除**（宁缺勿错）、
 * 保持服务端潜力降序、按 limit 截取。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { POTENTIAL_MIN_COMPOSITE, pickPotential } from '../src/core/typeMetaPotential';

const cands = [
  { name: '甲', form_name: '', counter_score: 80, potential_raw: 80 },
  { name: '乙', form_name: '觉醒', counter_score: 90, potential_raw: 70 },
  { name: '丙', form_name: '', counter_score: 60, potential_raw: 60 },
  { name: '丁', form_name: '', counter_score: 95, potential_raw: 50 },
];

test('潜力门槛：≥40 保留 / <40 剔除 / 无数据不猜剔除，保持潜力降序', () => {
  const composite = new Map<string, number>([
    ['甲|', 55],
    ['乙|觉醒', 39],
    ['丙|', 40],
    // 丁 无六维数据 → 剔除
  ]);
  const picked = pickPotential(cands, (c) => composite.get(`${c.name}|${c.form_name}`) ?? null);
  assert.deepEqual(
    picked.map((c) => c.name),
    ['甲', '丙'],
    '乙低于门槛剔除、丁无数据剔除；顺序保持服务端潜力降序',
  );
});

test('潜力门槛：limit 截取 + 默认阈值 40', () => {
  assert.equal(POTENTIAL_MIN_COMPOSITE, 40);
  const all = cands.map((c) => ({ ...c }));
  const composite = new Map<string, number>([
    ['甲|', 50],
    ['乙|觉醒', 50],
    ['丙|', 50],
    ['丁|', 50],
  ]);
  const picked = pickPotential(all, (c) => composite.get(`${c.name}|${c.form_name}`) ?? null, 40, 2);
  assert.deepEqual(
    picked.map((c) => c.name),
    ['甲', '乙'],
    '全过门槛时按潜力降序取前 2',
  );
});
