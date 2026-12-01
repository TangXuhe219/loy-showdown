/**
 * 奉献聚合单测（2026-12-01 本局账本实证回归）。
 * 关键不变量：base 族同侧多簇取 max（不得相加）；实例族同侧多簇求和；未知侧不聚合。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateDevotionsBySide } from '../src/lib/devotionAggregate.ts';

const sideOf = (target: number): 'my' | 'enemy' | 'unknown' =>
  target === 1 || target === 3 ? 'my' : target >= 401 ? 'enemy' : 'unknown';

test('base 族同侧多簇取 max：本局 1/3 两簇不得相加（吸血 5+4 ≠ 9）', () => {
  const rows = [
    { target: 1, devotions: { poison: 1, power: 1, energy: 1, lifesteal: 5, combo: 2 }, base: ['poison', 'power', 'energy', 'lifesteal', 'combo'] },
    { target: 3, devotions: { power: 2, poison: 3, energy: 3, lifesteal: 4, combo: 1 }, base: ['poison', 'power', 'energy', 'lifesteal', 'combo'] },
  ];
  const r = aggregateDevotionsBySide(rows, sideOf);
  assert.deepEqual(r.my, { poison: 3, power: 2, energy: 3, lifesteal: 5, combo: 2 },
    '队伍级真值 = 两簇最大值（旧实现相加得 4/3/4/9/3）');
  assert.deepEqual(r.enemy, {});
  assert.deepEqual(r.mapped, { my: 2, enemy: 0 });
});

test('纯实例族同侧多簇求和：获得次数口径', () => {
  const rows = [
    { target: 1, devotions: { power: 2, combo: 1 } },
    { target: 3, devotions: { power: 3 } },
  ];
  const r = aggregateDevotionsBySide(rows, sideOf);
  assert.deepEqual(r.my, { power: 5, combo: 1 }, '实例族 = 各簇获得次数之和');
});

test('混源：某 kind 有 base 就压过实例（只取 base 的 max），其余 kind 仍按实例求和', () => {
  const rows = [
    { target: 1, devotions: { power: 2, poison: 1 }, base: ['power'] },
    { target: 3, devotions: { power: 7, poison: 2 }, base: [] },
  ];
  const r = aggregateDevotionsBySide(rows, sideOf);
  assert.deepEqual(r.my, { power: 2, poison: 3 },
    'power：target3 的 7 是实例值，不得压过 base 真值 2；poison 全实例 ⇒ 1+2');
});

test('侧别未知的 target 不聚合且留痕；空输入安全', () => {
  const r = aggregateDevotionsBySide([
    { target: 9, devotions: { power: 4 }, base: ['power'] },
    { target: 401, devotions: { power: 1 }, base: ['power'] },
  ], sideOf);
  assert.deepEqual(r.my, {});
  assert.deepEqual(r.enemy, { power: 1 });
  assert.deepEqual(r.unmapped, [9]);
  assert.deepEqual(aggregateDevotionsBySide(null, sideOf), {
    my: {}, enemy: {}, mapped: { my: 0, enemy: 0 }, unmapped: [], resolved: [],
  });
});
