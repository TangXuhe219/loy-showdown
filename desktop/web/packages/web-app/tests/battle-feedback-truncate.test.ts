/**
 * 反馈载荷截断契约测试（ADR-337）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-feedback-truncate.test.ts
 *
 * 断言的是「超限不静默」：进预算就原样返回；超了必须**显式标记** truncated/droppedTurns，
 * 且优先丢最早回合（最近几回合最可能是出问题的地方）。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { truncateTurnsToBudget, utf8Bytes, FEEDBACK_PAYLOAD_MAX_BYTES } from '../src/data/battleFeedbackTruncate.ts';

/** 造一个「序列化后刚好 ≈ size」的回合事件。 */
const bigEvent = (size: number): unknown => ({ pad: 'x'.repeat(size) });

test('未超限 ⇒ 原样返回，无截断标记', () => {
  const payload = { turns: [{ turn: 1, events: [bigEvent(10)] }] };
  const out = truncateTurnsToBudget(payload, undefined, 1024);
  assert.equal(out.truncated, undefined);
  assert.equal(out.droppedTurns, undefined);
  assert.equal(out.turns.length, 1);
});

test('超限 ⇒ 从最早回合开始丢，并显式标记', () => {
  const payload = {
    turns: [
      { turn: 1, events: [bigEvent(400)] },
      { turn: 2, events: [bigEvent(400)] },
      { turn: 3, events: [bigEvent(400)] },
    ],
  };
  const out = truncateTurnsToBudget(payload, undefined, 1000);
  assert.equal(out.truncated, true, '必须显式标记截断');
  assert.ok((out.droppedTurns ?? 0) >= 1, '必须报告丢了几回合');
  assert.equal(out.turns.at(-1)?.turn, 3, '保留最近回合');
  assert.ok(utf8Bytes(JSON.stringify(out)) <= 1000, '截断后必须进预算');
});

test('单回合仍超限 ⇒ 丢事件内容但保留回合号（不返回空载荷）', () => {
  const payload = { turns: [{ turn: 7, events: [bigEvent(5000)] }] };
  const out = truncateTurnsToBudget(payload, undefined, 500);
  assert.equal(out.truncated, true);
  assert.equal(out.turns.length, 1);
  assert.equal(out.turns[0].turn, 7);
  assert.deepEqual(out.turns[0].events, []);
});

test('上限常量 = 2MB（与服务端 ENV_INFO_MAX_BYTES 同值）', () => {
  assert.equal(FEEDBACK_PAYLOAD_MAX_BYTES, 2 * 1024 * 1024);
});

test('utf8Bytes 按字节计（中文 3 字节）', () => {
  assert.equal(utf8Bytes('abc'), 3);
  assert.equal(utf8Bytes('伤害'), 6);
});
