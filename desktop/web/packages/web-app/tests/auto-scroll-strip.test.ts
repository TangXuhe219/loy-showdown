/**
 * 横滑条自动轮播纯计算单测（首页文章条 / 旧文章轮播共用，2026-11-25）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/auto-scroll-strip.test.ts
 *
 * 回归背景：2026-11-22 首页 IA 重排把自动轮播换成静态横滑，用户报「文章不自动滚了」。
 * 恢复后这两条纯函数是轮播的「翻页方向」与「从哪张继续」判定，做反了表现为
 * 「卡住不动 / 一直跳回第一张」这类静默缺陷，故在此钉成可回归断言。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { nearestStripIndex, nextStripIndex } from '../src/hooks/autoScrollStrip.ts';

test('nextStripIndex 顺序前进', () => {
  assert.equal(nextStripIndex(0, 8), 1);
  assert.equal(nextStripIndex(5, 8), 6);
});

test('nextStripIndex 末尾回卷到 0', () => {
  assert.equal(nextStripIndex(7, 8), 0);
  assert.equal(nextStripIndex(0, 1), 0);
});

test('nextStripIndex 越界 / 负数入参归一（列表刷新变短时不越界）', () => {
  assert.equal(nextStripIndex(9, 8), 2); // 9 % 8 = 1 → 前进到 2
  assert.equal(nextStripIndex(-1, 8), 0); // -1 归一为 7 → 回卷到 0
  assert.equal(nextStripIndex(3, 0), 0); // 空条返回 0，不抛错
});

test('nearestStripIndex 取贴齐可视起点的那张', () => {
  // 手动滑动到第 2 张（左侧已滑出 -520px，第 2 张正好贴齐 0）
  assert.equal(nearestStripIndex([-520, -16, 232, 728]), 1);
  // 首屏：第 0 张贴齐
  assert.equal(nearestStripIndex([0, 248, 496]), 0);
});

test('nearestStripIndex 亚像素抖动不换卡（0.5px 容差）', () => {
  assert.equal(nearestStripIndex([0.4, 247.6]), 0);
  assert.equal(nearestStripIndex([-247.8, -0.2]), 1);
});

test('nearestStripIndex 空列表回落到 0', () => {
  assert.equal(nearestStripIndex([]), 0);
});
