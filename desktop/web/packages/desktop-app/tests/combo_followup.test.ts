/**
 * ADR-433 D3：连击后续段判据守卫。
 *
 * 回归向量取自事故局 ledger_1796024449507_925548_1（虫群多段施放）：
 *   段1 damage=152 overflow=−89 实扣=63  ⇒ 真观测（目标未死）
 *   段2 damage=152 overflow=−152 实扣=0  ⇒ 打尸体（后续段，不喂反解）
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { isComboFollowup } from '../src/lib/comboFollowup.ts';

test('击杀首段（剩余血 > 0）不是后续段——仍要喂反解', () => {
  // 段1：剩余 63，伤害 152 ⇒ overflow = 63 − 152 = −89；和 = 63 > 0。
  assert.equal(isComboFollowup(152, -89), false);
  // 普通命中：剩余 200，伤害 100 ⇒ overflow = 100。
  assert.equal(isComboFollowup(100, 100), false);
  // 精确击杀：剩余 = 伤害 ⇒ overflow = 0，和 = damage > 0。
  assert.equal(isComboFollowup(300, 0), false);
});

test('打尸体段（剩余 0）是后续段——只入 trace', () => {
  // 段2：overflow = 0 − 152 = −152 ⇒ 和 = 0。
  assert.equal(isComboFollowup(152, -152), true);
  // 溢出显示值取反的形态（镜像层曾出现 −damage 之外的负值）同样判入。
  assert.equal(isComboFollowup(152, -200), true);
});

test('缺 overflow（旧帧/无伤害字段）不判后续段——宁缺不猜', () => {
  assert.equal(isComboFollowup(152, null), false);
  assert.equal(isComboFollowup(152, undefined), false);
  assert.equal(isComboFollowup(Number.NaN, -152), false);
});
