/**
 * 综合总分镜像纯函数单测（ADR-111 §4.4，2026-10-14 综合批次）。
 *
 * 覆盖面：
 * 1. compositeScoreOf：权重按非空维归一（特性缺席 → 五维 / 0.75；有特性 → 全量），
 *    黄金值与 Rust pet_rating::composite_score 单测同锚点；
 * 2. 归一不变量：全维同分 → 总分恒等该分；维度保序；
 * 3. compositeTierOf：档位锚点 78/60/40/22（对齐社区评级 scoreToTier）；
 * 4. getCompositeWeights：产物未加载 → null（综合排序回落五维 composite）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  compositeScoreOf,
  compositeTierOf,
  getCompositeWeights,
} from '../src/data/petDimensionScores';

/** 与产物 composite_weights 同值的测试权重（Rust 常数表镜像）。 */
const W = { output: 0.2, durability: 0.15, speed: 0.2, type: 0.1, skill: 0.1, trait: 0.25 };
const dims = { output: 100, durability: 50, speed: 50, type: 50, skill: 50 };

test('六维综合：权重归一（特性缺席 → 五维 / 0.75；有特性 → 全量）', () => {
  // (0.20×100 + 0.15×50 + 0.20×50 + 0.10×50 + 0.10×50) / 0.75 = 63.33… → 63.3
  assert.equal(compositeScoreOf(dims, null, W), 63.3);
  // (47.5 + 0.25×50) / 1.0 = 60.0
  assert.equal(compositeScoreOf(dims, 50, W), 60.0);
});

test('六维综合：全维同分恒等（归一不变量）+ 维度保序', () => {
  const flat = { output: 80, durability: 80, speed: 80, type: 80, skill: 80 };
  assert.equal(compositeScoreOf(flat, null, W), 80);
  assert.equal(compositeScoreOf(flat, 80, W), 80);
  const hi = compositeScoreOf({ output: 90, durability: 40, speed: 50, type: 50, skill: 50 }, null, W);
  const lo = compositeScoreOf({ output: 60, durability: 40, speed: 50, type: 50, skill: 50 }, null, W);
  assert.ok(hi > lo, '仅输出维更高 → 综合分更高');
});

test('综合档位锚点 78/60/40/22（对齐社区评级 scoreToTier）', () => {
  assert.equal(compositeTierOf(78), 'S');
  assert.equal(compositeTierOf(77.9), 'A');
  assert.equal(compositeTierOf(60), 'A');
  assert.equal(compositeTierOf(40), 'B');
  assert.equal(compositeTierOf(22), 'C');
  assert.equal(compositeTierOf(21.9), 'D');
});

test('产物权重访问器：未加载返回 null（综合排序回落五维 composite）', () => {
  assert.equal(getCompositeWeights(), null);
});
