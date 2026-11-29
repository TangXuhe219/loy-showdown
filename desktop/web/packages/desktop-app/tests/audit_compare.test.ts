/**
 * ADR-359 纯判据守卫：技能面多重集合 / 敌方观测子集 / 施放↔行闭合等式。
 *
 * 这些判据错了会**静默误报或漏报**（正是自审计要避免的），所以用真实形状夹具咬住。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditActionShapes,
  classifyPerformParity,
  compareObservedSubset,
  compareSkillFace,
  multisetDiff,
} from '../src/lib/auditCompare.ts';

test('multisetDiff：按重复计数比较，不比顺序', () => {
  assert.deepEqual(multisetDiff([1, 2, 2, 3], [3, 2, 1, 2]), { onlyA: [], onlyB: [] });
  assert.deepEqual(multisetDiff([1, 2, 2], [1, 2]), { onlyA: [2], onlyB: [] });
  assert.deepEqual(multisetDiff([1], [1, 5]), { onlyA: [], onlyB: [5] });
});

test('compareSkillFace：协议传动前序 vs 面板传动后序 ⇒ 视为一致（只比集合）', () => {
  // 冲撞/吓退/休息回复/落石：传动后顺序变了，但成员相同 ⇒ match
  const r = compareSkillFace([7020420, 7021130, 7020640, 7080290], [7021130, 7020420, 7020640, 7080290]);
  assert.equal(r.verdict, 'match');
});

test('compareSkillFace：缺面/被抑制 ⇒ unjudgeable（不报假警）', () => {
  assert.equal(compareSkillFace([1, 2, 3, 4], []).verdict, 'unjudgeable');
  assert.equal(compareSkillFace([], [1, 2, 3, 4]).verdict, 'unjudgeable');
  assert.equal(compareSkillFace([1, 2, 3, 4], [1, 2, 3, 4], true).verdict, 'unjudgeable');
});

test('compareSkillFace：多一个/少一个 ⇒ mismatch 并分别列出', () => {
  const r = compareSkillFace([1, 2, 3, 9], [1, 2, 3, 4]);
  assert.equal(r.verdict, 'mismatch');
  assert.deepEqual(r.onlyPanel, [9]);
  assert.deepEqual(r.onlyProtocol, [4]);
});

test('compareObservedSubset：敌方只做「面板 ⊆ 观测∪学习面」的部分证据', () => {
  assert.deepEqual(compareObservedSubset([1, 2], [1], [2]).unexplained, []);
  assert.deepEqual(compareObservedSubset([1, 9], [1], [2]).unexplained, [9]);
  // 无任何证据 ⇒ 不可解释（不判）
  assert.equal(compareObservedSubset([1, 2], [], []).explainable, false);
});

function counters(over: Partial<Parameters<typeof classifyPerformParity>[0]> = {}) {
  return {
    rawEt1: 10, keyEt1: 10, logicalEt1: 10, csRows: 10,
    dropCatalogsNotReady: 0, dropBatchException: 0, dropRetryPendingAtEnd: 0,
    dropRetryBudgetExceeded: 0, dropRetryQueueOverflow: 0, dropActionSeen: 0,
    et1NullSkill: 0, dedupSeenKey: 0, dedupReplayWindow: 0, tailFlushLoss: 0,
    pendingRetry: 0,
    ...over,
  };
}

test('classifyPerformParity：全成行 ⇒ 无未归因、不告警', () => {
  const c = classifyPerformParity(counters());
  assert.equal(c.unexplained, 0);
  assert.equal(c.warn, false);
  assert.equal(c.investigate, false);
});

test('classifyPerformParity：已归因丢弃不算未归因，但仍要 investigate', () => {
  const c = classifyPerformParity(counters({ csRows: 8, dropActionSeen: 2 }));
  assert.equal(c.attributedDrops, 2);
  assert.equal(c.unexplained, 0);
  assert.equal(c.investigate, true);
  assert.equal(c.warn, true); // 2/10 = 20% ≥ 2%
});

test('classifyPerformParity：未归因差额 ⇒ investigate（审计要抓的洞）', () => {
  const c = classifyPerformParity(counters({ csRows: 7, logicalEt1: 10 }));
  assert.equal(c.unexplained, 3);
  assert.equal(c.investigate, true);
  assert.equal(c.warn, true);
});

test('classifyPerformParity：批次异常/尾丢/重试残留 ⇒ investigate 但比率低时只 info', () => {
  const c = classifyPerformParity(counters({ logicalEt1: 100, csRows: 100, dropBatchException: 1 }));
  assert.equal(c.unexplained, 0);
  assert.equal(c.investigate, true);
  assert.equal(c.warn, false); // 0% 丢失率，但 investigate 让调用方记 info
});

test('classifyPerformParity：零样本 ⇒ 不告警（不拿 0/0 当绿也不当红）', () => {
  const c = classifyPerformParity(counters({ logicalEt1: 0, csRows: 0, rawEt1: 0, keyEt1: 0 }));
  assert.equal(c.lossRatio, 0);
  assert.equal(c.warn, false);
});

test('auditActionShapes：伤害行（kind=skill + damageLine）不算语义可疑（局21 假阳性实锤）', () => {
  const bad = auditActionShapes([
    { kind: 'skill', text: '我方蹦床松鼠 受到 63 伤害（剩 409）', damageLine: true },
    { kind: 'skill', text: '我方利灯鱼 使用了【疫病吐息】' },
  ]);
  assert.deepEqual(bad, []);
});

test('auditActionShapes：无归属动作（供给了【X】）仍被咬住', () => {
  const bad = auditActionShapes([{ kind: 'switch', text: '我方机幕方舟 供给了【蹦床松鼠】' }]);
  assert.deepEqual(bad, ['我方机幕方舟 供给了【蹦床松鼠】']);
});

test('auditActionShapes：换人行三种合法形态 + 结构化字段', () => {
  assert.deepEqual(
    auditActionShapes([
      { kind: 'switch', text: '我方 机幕方舟 → 蹦床松鼠（换人）' },
      { kind: 'switch', text: '敌方 换上【燃薪虫】（补位上场）' },
      { kind: 'switch', text: '任意文本', switchToName: '燃薪虫' },
    ]),
    [],
  );
});
