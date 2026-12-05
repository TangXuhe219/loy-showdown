/**
 * 奉献聚合单测（2026-12-01 本局账本实证回归）。
 * 关键不变量：base 族同侧多簇取 max（不得相加）；实例族同侧多簇求和；未知侧不聚合。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateDevotionsBySide, resolveDevotionTargetSide } from '../src/lib/devotionAggregate.ts';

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

// ── ADR-459 / 2026-12-06 实机：奉献 target 侧别证据链（含段基第四源）────────────

const noEvidence = {
  ownerOf: () => null,
  sideOfPlayer: () => 'unknown' as const,
  rosterSideOf: () => 'unknown' as const,
  enterLineupSideOf: () => 'unknown' as const,
  segmentSideOf: () => 'unknown' as const,
};

test('侧别证据优先级：owner > roster > enter_lineup > segment', () => {
  assert.deepEqual(
    resolveDevotionTargetSide(401, {
      ...noEvidence,
      ownerOf: () => 1001,
      sideOfPlayer: () => 'enemy',
      rosterSideOf: () => 'my',
      enterLineupSideOf: () => 'my',
      segmentSideOf: () => 'my',
    }),
    { side: 'enemy', source: 'owner' },
  );
  assert.deepEqual(
    resolveDevotionTargetSide(401, {
      ...noEvidence,
      rosterSideOf: () => 'enemy',
      enterLineupSideOf: () => 'my',
      segmentSideOf: () => 'my',
    }),
    { side: 'enemy', source: 'roster' },
  );
  assert.deepEqual(
    resolveDevotionTargetSide(401, {
      ...noEvidence,
      enterLineupSideOf: () => 'enemy',
      segmentSideOf: () => 'my',
    }),
    { side: 'enemy', source: 'enter_lineup' },
  );
});

test('owner 存在但玩家侧未知 ⇒ 继续下探（旧实现直接 unknown 整批丢弃）', () => {
  const r = resolveDevotionTargetSide(401, {
    ...noEvidence,
    ownerOf: () => 1001,
    sideOfPlayer: () => 'unknown',
    segmentSideOf: () => 'enemy',
  });
  assert.deepEqual(r, { side: 'enemy', source: 'segment' });
});

test('三源全缺 ⇒ 段基第四源兜底（实机 401~405 敌方奉献被跳过）', () => {
  const r = resolveDevotionTargetSide(401, { ...noEvidence, segmentSideOf: () => 'enemy' });
  assert.deepEqual(r, { side: 'enemy', source: 'segment' });
});

test('段基也无证据 ⇒ unknown（无证据不猜，L1-019）', () => {
  assert.deepEqual(resolveDevotionTargetSide(401, noEvidence), {
    side: 'unknown',
    source: 'none',
  });
});
