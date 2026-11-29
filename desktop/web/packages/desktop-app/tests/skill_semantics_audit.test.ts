/**
 * ADR-358 纯函数守卫：技能语义 token 解析 + 伤害↔HP 自洽期望。
 *
 * 这两条是「自审计」的判据核心——它们错了会**静默误报/漏报**，所以必须有测试咬住。
 * 夹具取自真实数据：
 * - 吓退（7021130）desc = `减伤60%，<desc_id=1016>应对攻击</>：敌方<desc_id=1003>脱离</>。`
 * - 局20 实测同步块：伤害 91 / hpΔ -78 / 溢出 -13（击杀），伤害 37 / hpΔ -37（非击杀）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { auditSyncRows, expectedDamageFromSync, isCounterGated, parseForcedSwitchDirection } from '../src/lib/skillSemantics.ts';

test('parseForcedSwitchDirection：敌方脱离 ⇒ opposite（吓退真实 desc）', () => {
  const desc = '减伤60%，<desc_id=1016>应对攻击</>：敌方<desc_id=1003>脱离</>。';
  assert.equal(parseForcedSwitchDirection(desc), 'opposite');
});

test('parseForcedSwitchDirection：自身脱离 ⇒ self', () => {
  assert.equal(parseForcedSwitchDirection('<desc_id=1003>脱离</>：自身离场'), 'self');
  assert.equal(parseForcedSwitchDirection('我方<desc_id=1003>脱离</>'), 'self');
});

test('parseForcedSwitchDirection：方向不明 ⇒ either；未声明 ⇒ null', () => {
  assert.equal(parseForcedSwitchDirection('<desc_id=1003>脱离</>'), 'either');
  assert.equal(parseForcedSwitchDirection('造成物伤，回合结束时，本技能能耗永久-1。'), null);
  assert.equal(parseForcedSwitchDirection(''), null);
  assert.equal(parseForcedSwitchDirection(null), null);
});

test('isCounterGated：应对类技能必须识别（局21 假阳性：应对！吓退 未触发被误报）', () => {
  // 吓退 / 应对！吓退：desc 带 desc_id=1016（应对攻击）⇒ 门控，不做无条件因果审计
  assert.equal(isCounterGated('减伤60%，<desc_id=1016>应对攻击</>：敌方<desc_id=1003>脱离</>。'), true);
  // 闪电脱离：无应对 token ⇒ 无条件触发，可审计
  assert.equal(isCounterGated('自身<desc_id=1003>脱离</>。'), false);
  assert.equal(isCounterGated(''), false);
});

test('expectedDamageFromSync：非击杀 ⇒ damage === -hpChange', () => {
  assert.equal(expectedDamageFromSync({ damage: 37, hpChange: -37, overflow: 91 }), 37);
  // 缺 overflow 也按非击杀处理
  assert.equal(expectedDamageFromSync({ damage: 58, hpChange: -58 }), 58);
});

test('expectedDamageFromSync：击杀 ⇒ damage === -hpChange - overflow（局20 真实样本）', () => {
  // 敌方 78 血吃 91 伤害：hpΔ=-78，溢出=-13
  assert.equal(expectedDamageFromSync({ damage: 91, hpChange: -78, overflow: -13 }), 91);
});

test('expectedDamageFromSync：不构成样本 ⇒ null（不误报）', () => {
  assert.equal(expectedDamageFromSync({ damage: 10 }), null);
  assert.equal(expectedDamageFromSync({ hpChange: -10 }), null);
  assert.equal(expectedDamageFromSync({ damage: 10, hpChange: 0 }), null);
  assert.equal(expectedDamageFromSync({ damage: 10, hpChange: 5 }), null);
});

test('auditSyncRows：damage 行与 hpChange 行**同事件不同行**也能配对（局20 真实结构）', () => {
  // 真实样本：击杀 662 伤害 / 溢出 -152 ⇒ 实扣 510
  const killed = auditSyncRows([
    { target: 401, damage: 662, overflow: -152 },
    { target: 401, hpChange: -510, hpAfter: 0 },
  ]);
  assert.equal(killed.checks, 1);
  assert.deepEqual(killed.mismatches, []);

  // 非击杀：37 伤害 / 实扣 37
  const normal = auditSyncRows([
    { target: 2, damage: 37, overflow: 91 },
    { target: 2, hpChange: -37, hpAfter: 91 },
  ]);
  assert.equal(normal.checks, 1);
  assert.deepEqual(normal.mismatches, []);
});

test('auditSyncRows：数值不自洽 ⇒ 报出（期望 ≠ 实际伤害）', () => {
  const bad = auditSyncRows([
    { target: 5, damage: 50, overflow: 10 },
    { target: 5, hpChange: -40, hpAfter: 10 },
  ]);
  assert.equal(bad.checks, 1);
  assert.equal(bad.mismatches.length, 1);
  assert.equal(bad.mismatches[0].expect, 40);
});

test('auditSyncRows：多段伤害/缺一侧 ⇒ 不作样本（不猜）', () => {
  // 同 target 两条伤害行（多段）⇒ 跳过
  assert.equal(
    auditSyncRows([
      { target: 3, damage: 20, overflow: 5 },
      { target: 3, damage: 20, overflow: 5 },
      { target: 3, hpChange: -40, hpAfter: 5 },
    ]).checks,
    0,
  );
  // 只有伤害行 ⇒ 跳过
  assert.equal(auditSyncRows([{ target: 3, damage: 20 }]).checks, 0);
  // 只有 HP 行 ⇒ 跳过
  assert.equal(auditSyncRows([{ target: 3, hpChange: -20 }]).checks, 0);
});
