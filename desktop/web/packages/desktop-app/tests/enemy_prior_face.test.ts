/**
 * ADR-362 判定守卫：敌方槽是否需要补先验技能面。
 *
 * 真实形状（局22）：大师以下敌方槽由名单只带名字播种 ⇒ 引擎里技能为空/只有默认动作
 * ⇒ 面板「配置未知」+ 无「敌方→我方」伤害预估。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { needsPriorSkillFace } from '../src/lib/enemyPriorFace.ts';

test('空技能 / 只有引擎默认动作 ⇒ 需要补先验面', () => {
  assert.equal(needsPriorSkillFace([]), true);
  assert.equal(needsPriorSkillFace(['撞击']), true);
  assert.equal(needsPriorSkillFace(['撞击', '聚能']), true);
  assert.equal(needsPriorSkillFace([null, undefined, '']), true);
});

test('有任一真实技能 ⇒ 不需要补（观测/配置面已就绪）', () => {
  assert.equal(needsPriorSkillFace(['斩断']), false);
  assert.equal(needsPriorSkillFace(['撞击', '龙之舞']), false);
});

test('内部效果名不算真实技能', () => {
  assert.equal(needsPriorSkillFace(['效果#21460180']), true);
});
