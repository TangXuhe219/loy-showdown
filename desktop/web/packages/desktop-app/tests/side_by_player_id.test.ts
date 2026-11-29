/**
 * 归属 P0 守卫（2026-11-12 局4）：playerId 判侧纯函数。
 *
 * 背景：本局 909 条 perform 内层事件里 actorSlot 仅 8.8%、actorSide 枚举更少，
 * 而 Rust 已从 `f37.f1` 抽出施放者 playerId（>1e8 无歧义）。两军对局只有两个 playerId。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { sideByPlayerId } from '../src/lib/sideByPlayerId.ts';

test('playerId 与 myPlayerId 相同 ⇒ my', () => {
  assert.equal(sideByPlayerId(123, 123), 'my');
});

test('playerId 不同 ⇒ enemy', () => {
  assert.equal(sideByPlayerId(999, 123), 'enemy');
});

test('playerId 缺省 ⇒ null（不猜，回落槽位/枚举）', () => {
  assert.equal(sideByPlayerId(null, 123), null);
  assert.equal(sideByPlayerId(undefined, 123), null);
  assert.equal(sideByPlayerId(0, 123), null);
});

test('myPlayerId 未判定 ⇒ null（不猜）', () => {
  assert.equal(sideByPlayerId(123, null), null);
  assert.equal(sideByPlayerId(123, 0), null);
});
