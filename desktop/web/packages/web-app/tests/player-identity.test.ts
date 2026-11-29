/**
 * 我方身份抽取单测（ADR-333 P1 · 2026-11-10）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/player-identity.test.ts
 *
 * 覆盖：
 * - 快照 `game{uid,name}` → 观测（uid 字符串/数值两种形态）；
 * - 缺档案 / 空名 / 脏 uid 一律 null（不猜，L1-019）；
 * - 去重判定（同 uid+nickname 相等；改名/换号视为不同）。
 *
 * ✅ 符合 L2-004（纯函数零 IO）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractPlayerIdentity,
  sameIdentity,
  PLAYER_IDENTITY_SOURCE_PROTOCOL,
} from '../src/core/playerIdentity';

test('抽取：快照 game.uid 为字符串（生产形态）', () => {
  const snapshot = { game: { uid: '604988215', account: '12345678901', name: '棒棒糖味猫猫' } };
  assert.deepEqual(extractPlayerIdentity(snapshot), {
    uid: 604988215,
    nickname: '棒棒糖味猫猫',
  });
});

test('抽取：uid 为数值（兼容形态）+ 昵称 trim', () => {
  assert.deepEqual(extractPlayerIdentity({ game: { uid: 907128850, name: '  味猫猫  ' } }), {
    uid: 907128850,
    nickname: '味猫猫',
  });
});

test('抽取：未采到档案（game 各字段 null）⇒ null', () => {
  const snapshot = {
    game: { uid: null, account: null, name: null, uid_source: null },
    pets: [],
  };
  assert.equal(extractPlayerIdentity(snapshot), null);
});

test('抽取：脏 uid（0 / 负 / 非数 / 小数 / 超安全整数）⇒ null', () => {
  for (const uid of [0, -3, 'abc', '12.5', '', '9007199254740993', null, undefined]) {
    assert.equal(extractPlayerIdentity({ game: { uid, name: '味猫猫' } }), null, String(uid));
  }
});

test('抽取：空名 / 全空白 / 超 64 字 / 非字符串 ⇒ null（不报空名）', () => {
  for (const name of ['', '   ', 'x'.repeat(65), null, 42]) {
    assert.equal(extractPlayerIdentity({ game: { uid: 604988215, name } }), null, String(name));
  }
});

test('抽取：非对象入参 ⇒ null（不抛）', () => {
  for (const input of [null, undefined, 'x', 42, [], { game: 'oops' }, {}]) {
    assert.equal(extractPlayerIdentity(input), null);
  }
});

test('去重：同 uid+昵称相等；改名或换号视为不同', () => {
  const a = { uid: 1, nickname: '味猫猫' };
  assert.equal(sameIdentity(a, { uid: 1, nickname: '味猫猫' }), true);
  assert.equal(sameIdentity(a, { uid: 1, nickname: '棒棒糖味猫猫' }), false, '改名需重报');
  assert.equal(sameIdentity(a, { uid: 2, nickname: '味猫猫' }), false, '换号需重报');
  assert.equal(sameIdentity(null, null), true);
  assert.equal(sameIdentity(a, null), false);
});

test('来源标识：唯一合法值（契约冻结）', () => {
  assert.equal(PLAYER_IDENTITY_SOURCE_PROTOCOL, 'protocol_0x0102_profile');
});
