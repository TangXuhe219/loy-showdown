/**
 * 横幅技能名视觉回填证据分档门测试（2026-12-28 实机修复）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/banner-vision-backfill-gate.test.ts
 *
 * 实机反例（ledger_1798445958812_21116_1）：敌方技能面全空 ⇒ 解析器零候选「保持原文」，
 * OCR 噪声「有1风阳」被当已对齐名采信 ⇒ 覆盖协议正确名「风隐」（#7150270）。同局
 * 「2泡的」×2、「合」。断言：① 原文透传不在册不采信；② fuzzy 兜底不覆盖已知名。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）、L1-020（视觉零权级：噪声不得写字段）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { alignedNameIsTrusted, backfillRankOf } from '../src/lib/bannerBackfillGate.ts';

test('已对齐名采信门：必须在图鉴在册——零候选透传的 OCR 原文不采信', () => {
  const dex = new Set(['风隐', '过山车', '力量增效']);
  const inDex = (n: string) => dex.has(n);
  // 实机反例：OCR 噪声「有1风阳」不在册 ⇒ 不采信（旧逻辑会采信并覆盖「风隐」）。
  assert.equal(alignedNameIsTrusted('有1风阳', inDex('有1风阳')), false);
  // F-43① 正例：映射脏（相位移动 ← 7070290）而横幅对齐出「过山车」在册 ⇒ 采信。
  assert.equal(alignedNameIsTrusted('过山车', inDex('过山车')), true);
  // 占位/空串恒不采信。
  assert.equal(alignedNameIsTrusted('', false), false);
  assert.equal(alignedNameIsTrusted('？？？', dex.has('？？？')), false);
  assert.equal(alignedNameIsTrusted('技能（未收录#7070290）', false), false);
});

test('回填分档门：fuzzy 兜底只许给未收录占位行命名，禁止覆盖已知名', () => {
  const known = { kind: 'skill', skillId: 7150270, cur: '风隐', name: '有1风阳' };
  // fuzzy（闭集最近邻兜底）⇒ 已知名行不处理（-1）——2026-12-28 实机教训。
  assert.equal(backfillRankOf({ ...known, tier: 'fuzzy' }), -1);
  // 强证据（aligned/exact）⇒ 已知名行可覆盖（F-43① 的映射纠错场景，档 1）。
  assert.equal(backfillRankOf({ ...known, tier: 'aligned' }), 1);
  assert.equal(backfillRankOf({ ...known, tier: 'exact' }), 1);
  // 未收录占位行 ⇒ 各档都可命名（档 0，最优先；改它不会误伤正确行）。
  const unknownRow = { kind: 'skill', skillId: 7070360, cur: '技能（未收录#7070360）', name: '任意候选' };
  assert.equal(backfillRankOf({ ...unknownRow, tier: 'fuzzy' }), 0);
  assert.equal(backfillRankOf({ ...unknownRow, tier: 'exact' }), 0);
});

test('回填分档门：非技能行 / 已回填行 / 无 skillId / 名字未变 ⇒ 不处理', () => {
  assert.equal(backfillRankOf({ kind: 'trait', cur: '', name: 'X', tier: 'exact' }), -1);
  assert.equal(
    backfillRankOf({ kind: 'skill', visionRecovered: true, cur: '旧', name: '新', tier: 'exact' }),
    -1,
  );
  assert.equal(backfillRankOf({ kind: 'skill', skillId: null, cur: '旧', name: '新', tier: 'exact' }), -1);
  assert.equal(backfillRankOf({ kind: 'skill', skillId: 1, cur: '同名', name: '同名', tier: 'exact' }), -1);
});
