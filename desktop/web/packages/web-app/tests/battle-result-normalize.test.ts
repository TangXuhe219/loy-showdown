/**
 * 对局结果读侧归一单测（ADR-252：取消「平局」第三态）
 *
 * 口径来源（用户拍板）：
 * - 2026-10-30「逃跑就是输，这个游戏就是这样，这个游戏没有平局，本质就是个 0 和游戏」
 * - 2026-11-01「未判定」文案 + 「只算 0 和，不然这种没法统计的会污染池子」
 *
 * 覆盖：
 * - 存量 `draw`（历史别名）→ `unknown`（未判定），刷新即生效、无需迁移库；
 * - `result` 缺失 / 脏值 → `unknown`（旧实现 `?? 'draw'` 会**静默造平局**）；
 * - 旧拼写 `lose` → `loss`（既有兼容不回归）；
 * - `win` / `loss` 原样保留（已判定局不受影响）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeBattleRecord } from '../src/data/battleRecordStore.ts';

test('存量 draw 折叠为未判定 unknown', () => {
  const r = normalizeBattleRecord({ id: 'b1', result: 'draw', endedAt: 1, turns: [] });
  assert.equal(r.result, 'unknown');
});

test('result 缺失不静默补平局', () => {
  const r = normalizeBattleRecord({ id: 'b2', endedAt: 1, turns: [] });
  assert.equal(r.result, 'unknown');
});

test('脏 result 值折叠为未判定', () => {
  const r = normalizeBattleRecord({ id: 'b3', result: 'WIN', endedAt: 1, turns: [] });
  assert.equal(r.result, 'unknown');
});

test('旧拼写 lose 仍归一为 loss（既有兼容）', () => {
  const r = normalizeBattleRecord({ id: 'b4', result: 'lose', endedAt: 1, turns: [] });
  assert.equal(r.result, 'loss');
});

test('已判定局原样保留', () => {
  assert.equal(normalizeBattleRecord({ id: 'w', result: 'win' }).result, 'win');
  assert.equal(normalizeBattleRecord({ id: 'l', result: 'loss' }).result, 'loss');
});
