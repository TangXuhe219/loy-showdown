/**
 * useSortableDrag 边缘自动滚动（ADR-386 补充）纯函数单测。
 *
 * 口径：进入可视区上下 64px 内按距离线性加速（最大 12px/帧），中心区不滚动；
 * 触摸端拖动期间 touchmove 被拦截，自动滚动是唯一能继续翻页的通道。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeAutoScrollStep } from '../src/hooks/useSortableDrag.ts';

test('中心区不滚动', () => {
  assert.equal(computeAutoScrollStep(400, 100, 800), 0);
});

test('靠近上边缘向上滚，越靠边越快', () => {
  const near = computeAutoScrollStep(150, 100, 800); // 距上边 50
  const edge = computeAutoScrollStep(101, 100, 800); // 距上边 1
  assert.ok(near < 0);
  assert.ok(edge < 0);
  assert.ok(Math.abs(edge) > Math.abs(near), `edge=${edge} near=${near}`);
});

test('靠近下边缘向下滚，贴边取最大步长', () => {
  const near = computeAutoScrollStep(750, 100, 800); // 距下边 50（边缘区间内）
  const edge = computeAutoScrollStep(799, 100, 800);
  assert.ok(near > 0);
  assert.equal(edge, 12);
});

test('边缘区间外（恰好 64px）不触发', () => {
  assert.equal(computeAutoScrollStep(164, 100, 800), 0);
  assert.equal(computeAutoScrollStep(736, 100, 800), 0);
});

test('非法区间/非有限值不滚动', () => {
  assert.equal(computeAutoScrollStep(400, 800, 100), 0);
  assert.equal(computeAutoScrollStep(Number.NaN, 100, 800), 0);
});
