/**
 * 簇槽解码回归（2026-12-02 实机：水炮实测 286 未上屏）。
 *
 * 根因：实测对位曾把 1..6 硬编码成 my、401..406 硬编码成 enemy；本局我方 base=401，
 * 我方 actor=406 被当成敌方，实测被拒，面板回落模型 233。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeClusterSlotWithBase,
  normalizeClusterBase,
} from '../src/lib/clusterSlotDecode.ts';

test('base=401：我方 401..406 / 敌方 1..6', () => {
  assert.deepEqual(decodeClusterSlotWithBase(401, 401), { side: 'my', slot: 0 });
  assert.deepEqual(decodeClusterSlotWithBase(406, 401), { side: 'my', slot: 5 });
  assert.deepEqual(decodeClusterSlotWithBase(1, 401), { side: 'enemy', slot: 0 });
  assert.deepEqual(decodeClusterSlotWithBase(6, 401), { side: 'enemy', slot: 5 });
});

test('base=1：我方 1..6 / 敌方 401..406', () => {
  assert.deepEqual(decodeClusterSlotWithBase(1, 1), { side: 'my', slot: 0 });
  assert.deepEqual(decodeClusterSlotWithBase(6, 1), { side: 'my', slot: 5 });
  assert.deepEqual(decodeClusterSlotWithBase(401, 1), { side: 'enemy', slot: 0 });
  assert.deepEqual(decodeClusterSlotWithBase(406, 1), { side: 'enemy', slot: 5 });
});

test('段外 / 供给簇 / 非法值 ⇒ null（不猜）', () => {
  for (const n of [0, -1, 7, 8, 9, 400, 407, 408, 409, 1000]) {
    assert.equal(decodeClusterSlotWithBase(n, 401), null, `base=401 cluster=${n}`);
    assert.equal(decodeClusterSlotWithBase(n, 1), null, `base=1 cluster=${n}`);
  }
  assert.equal(decodeClusterSlotWithBase(406.5, 401), null);
});

test('normalizeClusterBase：非 401 归 1（与 myClusterBase 值域一致）', () => {
  assert.equal(normalizeClusterBase(401), 401);
  assert.equal(normalizeClusterBase(1), 1);
  assert.equal(normalizeClusterBase(0), 1);
});
