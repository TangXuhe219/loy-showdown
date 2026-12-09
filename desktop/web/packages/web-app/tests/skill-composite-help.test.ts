/**
 * ADR-462 S2 纯函数单测：每日窗口队列推进（utils/dailyQuizQueue）+
 * 组合版本锚（api/skillFeedback compositeAnchor）。
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  initialQuizPhase,
  phaseAfterTrait,
  phaseAfterSkillSubmit,
  phaseAfterReveal,
} = await import('../src/utils/dailyQuizQueue');
const { compositeAnchor } = await import('../src/api/skillFeedback');

// ── dailyQuizQueue（ADR-462 D3：任一类有题即弹；队列 trait → skill0..N → reveal → done） ──

test('initialQuizPhase：两类都无题 → null（整窗不出现）', () => {
  assert.equal(initialQuizPhase(false, 0), null);
});

test('initialQuizPhase：仅特性有题 → trait（ADR-462 撤销「无特性题不弹」的对偶面）', () => {
  assert.deepEqual(initialQuizPhase(true, 0), { kind: 'trait' });
});

test('initialQuizPhase：仅技能有题 → 直接 skill[0]（不再被特性题有无门控）', () => {
  assert.deepEqual(initialQuizPhase(false, 2), { kind: 'skill', index: 0 });
});

test('initialQuizPhase：两类都有题 → trait 先行', () => {
  assert.deepEqual(initialQuizPhase(true, 2), { kind: 'trait' });
});

test('phaseAfterTrait：有待答技能 → skill[0]；无 → done', () => {
  assert.deepEqual(phaseAfterTrait(2), { kind: 'skill', index: 0 });
  assert.deepEqual(phaseAfterTrait(0), { kind: 'done' });
});

test('phaseAfterSkillSubmit → reveal（同 index），phaseAfterReveal 推进到下一题或 done', () => {
  const reveal = phaseAfterSkillSubmit(0, { my_verdict: 'ok' } as never);
  assert.equal(reveal.kind, 'reveal');
  assert.deepEqual(phaseAfterReveal(0, 2), { kind: 'skill', index: 1 });
  assert.deepEqual(phaseAfterReveal(1, 2), { kind: 'done' });
});

// 旧 3 槽分配日兼容：队列按 N 条通用处理（服务端原样下发 3 条时逐题推进到 done）。
test('旧 3 槽日：3 条技能题逐题推进不越界', () => {
  assert.deepEqual(phaseAfterReveal(0, 3), { kind: 'skill', index: 1 });
  assert.deepEqual(phaseAfterReveal(1, 3), { kind: 'skill', index: 2 });
  assert.deepEqual(phaseAfterReveal(2, 3), { kind: 'done' });
});

// ── compositeAnchor（ADR-462 D7：组合锚 {score_version}:{correction_version}） ──

test('compositeAnchor：两段齐 → 组合锚字符串', () => {
  assert.equal(
    compositeAnchor({ score_version: '1796851674', correction_version: 1 }),
    '1796851674:1',
  );
});

test('compositeAnchor：score_version null（服务端目录缺失）→ null（调用方回落本地产物版本）', () => {
  assert.equal(compositeAnchor({ score_version: null, correction_version: 1 }), null);
});

test('compositeAnchor：correction_version null（旧服务端）→ null', () => {
  assert.equal(compositeAnchor({ score_version: '1796851674', correction_version: null }), null);
});
