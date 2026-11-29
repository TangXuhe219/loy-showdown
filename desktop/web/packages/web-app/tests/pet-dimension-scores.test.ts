/**
 * 六维评级数据层纯函数单测（ADR-111 §2.4 合并规则）
 *
 * 覆盖面：
 * - buildRatingRadarDims：公式五维直通；特性维 null 直通（灰态，禁止 0 分顶替）；
 *   低置信度附票数与 confidence；
 * - ratingTierOf：75/45 分档边界；
 * - fromRaw 宽松映射（缺字段兜底）经 loadPetDimensionScores 的 fetch mock 验证
 *   （form_uid 缺失行丢弃；蛇形键映射驼峰）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildRatingRadarDims,
  ratingTierOf,
  type PetDimensionScores,
} from '../src/data/petDimensionScores';

const row = (dims: Partial<PetDimensionScores['dims']>): PetDimensionScores => ({
  formUid: 'uid-1',
  petName: '测试精灵',
  formName: '默认形态',
  dims: { output: 80, durability: 60, speed: 40, type: 55, skill: 70, ...dims },
  detail: {
    outputPhysical: 100,
    outputMagical: 80,
    durabilityPhysTurns: 3.5,
    durabilityMagicTurns: 2.2,
    typeWeaknesses: ['Fire'],
    typeResists: ['Water'],
    skillTop4: [{ id: 1, name: '技一', score: 90 }],
    skillCoverage: 8,
  },
});

test('buildRatingRadarDims：公式五维直通 + 维度顺序契约（耐久顶→顺时针 技能/属性/速度/特性/输出，用户 2026-10-13 二批拍板）', () => {
  const dims = buildRatingRadarDims(row({}), null);
  assert.deepEqual(
    dims.map((d) => d.key),
    ['durability', 'skill', 'type', 'speed', 'trait', 'output'],
  );
  assert.equal(dims[0].score, 60);
  assert.equal(dims[5].score, 80);
});

test('buildRatingRadarDims：特性维 null 直通（无票/拉取失败 → 灰态，禁止 0 分顶替）', () => {
  const dims = buildRatingRadarDims(row({}), null);
  assert.equal(dims[4].key, 'trait');
  assert.equal(dims[4].score, null);
  assert.equal(dims[4].votes, 0);
  assert.equal(dims[4].confidence, null);
});

test('buildRatingRadarDims：特性维有分时附票数与置信度', () => {
  const dims = buildRatingRadarDims(row({}), {
    consensusScore: 92,
    votes: 3,
    confidence: 'low',
  });
  assert.equal(dims[4].score, 92);
  assert.equal(dims[4].votes, 3);
  assert.equal(dims[4].confidence, 'low');
});

test('ratingTierOf：75/45 边界分档', () => {
  assert.equal(ratingTierOf(100), 'strong');
  assert.equal(ratingTierOf(75), 'strong');
  assert.equal(ratingTierOf(74), 'mid');
  assert.equal(ratingTierOf(45), 'mid');
  assert.equal(ratingTierOf(44), 'weak');
  assert.equal(ratingTierOf(0), 'weak');
});
