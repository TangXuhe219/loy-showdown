/**
 * 技能名权威修正回归（2026-11-20 · 用户「振翅显示成虫蛊，十个版本还在犯」）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/skillNameFixes.test.ts
 *
 * 锁两件事：已知错位 id 必须返回当前版本游戏名；真实名（7130280=虫蛊 / 7070270=相位移动）
 * 不得被误覆盖。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalSkillName } from '../src/data/skillNameFixes';

test('已知 id 错位按 SKILL_CONF 正名', () => {
  assert.equal(canonicalSkillName(7130330, '虫蛊'), '振翅');
  assert.equal(canonicalSkillName(7070290, '相位移动'), '过山车');
  assert.equal(canonicalSkillName(7120270, '腐化'), '溶解');
  assert.equal(canonicalSkillName(7200001, '大爆炸'), '水刃');
});

test('真实名不被覆盖', () => {
  assert.equal(canonicalSkillName(7130280, '虫蛊'), '虫蛊');
  assert.equal(canonicalSkillName(7070270, '相位移动'), '相位移动');
});

test('未知 id 保留原名', () => {
  assert.equal(canonicalSkillName(9999999, '撞击'), '撞击');
});
