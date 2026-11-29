/**
 * 开发者模式连点解锁判定单测（2026-11-23 用户口径）
 *
 * 关注的行为契约：
 * - 3 秒滚动窗口内 7 次解锁；窗口外的旧点击作废（慢点永远解不开）；
 * - 第 4 下起给「再点 N 下」提示，remaining 递减；
 * - 解锁后提示清空；多余点击不影响解锁结论。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEV_UNLOCK_HINT_FROM,
  DEV_UNLOCK_TAP_COUNT,
  DEV_UNLOCK_WINDOW_MS,
  evaluateDevTaps,
} from '../src/utils/devUnlock';

test('常量即 2026-11-23 拍板口径：3 秒 / 7 次 / 第 4 下起提示', () => {
  assert.equal(DEV_UNLOCK_TAP_COUNT, 7);
  assert.equal(DEV_UNLOCK_WINDOW_MS, 3000);
  assert.equal(DEV_UNLOCK_HINT_FROM, 4);
});

test('窗内 7 次（200ms 间隔）解锁，提示清空', () => {
  const taps = [0, 200, 400, 600, 800, 1000, 1200];
  const state = evaluateDevTaps(taps, 1200);
  assert.equal(state.unlocked, true);
  assert.equal(state.hintRemaining, null);
  assert.equal(state.taps.length, 7);
});

test('慢点（每次间隔 1s）永远解不开：窗口内始终攒不满 7 下', () => {
  // 第 7 下落在 t=6000，窗口 [3000,6000]（闭区间）内只有 4 下（3000~6000）
  const at7 = evaluateDevTaps([0, 1000, 2000, 3000, 4000, 5000, 6000], 6000);
  assert.equal(at7.unlocked, false);
  assert.equal(at7.taps.length, 4);
  assert.equal(at7.hintRemaining, 3); // 会给提示，但继续慢点也到不了 7

  // 点到第 10 下（t=9000）依然只有窗口内 4 下，永远解不开
  const at10 = evaluateDevTaps([0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000], 9000);
  assert.equal(at10.unlocked, false);
  assert.equal(at10.taps.length, 4);
});

test('窗外点击作废重新计：前 5 下快、隔 4 秒再来 2 下 = 只剩 2 下', () => {
  const taps = [0, 100, 200, 300, 400, 4400, 4500];
  const state = evaluateDevTaps(taps, 4500);
  assert.equal(state.unlocked, false);
  assert.equal(state.taps.length, 2);
});

test('第 4 下起提示 remaining 递减，6 下时剩 1', () => {
  const at4 = evaluateDevTaps([0, 100, 200, 300], 300);
  assert.equal(at4.unlocked, false);
  assert.equal(at4.hintRemaining, 3);

  const at5 = evaluateDevTaps([0, 100, 200, 300, 400], 400);
  assert.equal(at5.hintRemaining, 2);

  const at6 = evaluateDevTaps([0, 100, 200, 300, 400, 500], 500);
  assert.equal(at6.hintRemaining, 1);
});

test('第 3 下不出提示（未到起始次数）', () => {
  const state = evaluateDevTaps([0, 100, 200], 200);
  assert.equal(state.unlocked, false);
  assert.equal(state.hintRemaining, null);
});

test('窗口内多余点击（8 下）不影响解锁结论', () => {
  const taps = [0, 100, 200, 300, 400, 500, 600, 700];
  const state = evaluateDevTaps(taps, 700);
  assert.equal(state.unlocked, true);
  assert.equal(state.hintRemaining, null);
});

test('窗口边界：恰好 3000ms 内的点击算数，未来时间戳作废', () => {
  const state = evaluateDevTaps([0, 3000], 3000);
  assert.equal(state.taps.length, 2);

  const future = evaluateDevTaps([9999], 100);
  assert.equal(future.taps.length, 0);
});
