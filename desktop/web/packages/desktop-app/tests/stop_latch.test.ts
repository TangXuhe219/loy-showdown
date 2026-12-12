/**
 * 单测：ADR-468 D4 v3 停局闩清除判据（三审修复的回归锁）。
 *
 * 运行：`node --test tests/stop_latch.test.ts`（纯函数，零依赖）。
 *
 * 三审实锤链：stopAssistantAutoLoop 置闩 → 同链 settleBattle('unknown',…,'manual_stop')
 * → 无条件清闩 ⇒ 用户对局中停止后，语境②局中重边界穿透等值辅判自动重开（「刚关又开」）。
 * 修复 = 清除按收尾来源区分：只有本局真正结束（协议结算 / 新局边界 / 静默离开）才清；
 * manual_stop（ADR-252 未判定收尾，非真实结算）保持闩。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stopLatchShouldClear } from '../src/lib/assistantStopLatch.ts';

test('manual_stop 不清闩（用户「本局不再自动开」意图保持）', () => {
  assert.equal(stopLatchShouldClear('manual_stop'), false);
});

test('protocol_settle 清闩（本局权威结束，下一局恢复自动资格）', () => {
  assert.equal(stopLatchShouldClear('protocol_settle'), true);
});

test('new_game_boundary 清闩（下一局边界已收掉上一局）', () => {
  assert.equal(stopLatchShouldClear('new_game_boundary'), true);
});

test('silent_leave 清闩（本局已静默消失）', () => {
  assert.equal(stopLatchShouldClear('silent_leave'), true);
});
