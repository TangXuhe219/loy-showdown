/**
 * ADR-367：技能格伤害展示口径 + 类别归一的纯函数守卫（局26 实机两缺陷回归锁）。
 *
 * ①「50（12.1~12.6）」「341（87.8~124.8）」单位错位根因 = HP% 区间（wasm
 *   hp_percent_min/max）被挂在绝对值主值旁 ⇒ formatSkillDamage 锁「区间只与百分比配对」。
 * ②「蝙蝠/火云车/极限撕裂显『变化』」根因 = bareCell/wishCell 硬编码 category='status'
 *   ⇒ normalizeSkillCategory 锁「缺失/未知 = undefined（渲染『—』），不冒充『变化』」。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { formatSkillDamage, normalizeSkillCategory } from '../src/overlay/pageModel.ts';

test('formatSkillDamage：my 方向主值=百分比（区间配对百分比），副值=绝对值', () => {
  const r = formatSkillDamage({ typical: 341, pct: 89, pctMin: 87.8, pctMax: 124.8 }, 'my');
  assert.deepEqual(r, { main: '89%（87.8~124.8）', sub: '341' });
});

test('formatSkillDamage：enemy 方向主值=绝对值，副值=百分比（区间只跟百分比走）', () => {
  const r = formatSkillDamage({ typical: 50, pct: 13, pctMin: 12.1, pctMax: 12.6 }, 'enemy');
  assert.deepEqual(r, { main: '50', sub: '13%（12.1~12.6）' });
});

test('formatSkillDamage：区间缺失/相等不显示；pct=0 时无百分比副行', () => {
  assert.deepEqual(formatSkillDamage({ typical: 120, pct: 30 }, 'enemy'), {
    main: '120',
    sub: '30%',
  });
  assert.deepEqual(formatSkillDamage({ typical: 120, pct: 30, pctMin: 30, pctMax: 30 }, 'enemy'), {
    main: '120',
    sub: '30%',
  });
  assert.deepEqual(formatSkillDamage({ typical: 130, pct: 0 }, 'enemy'), { main: '130', sub: '' });
});

test('normalizeSkillCategory：physical/magical→attack；缺失/未知=undefined（不冒充 status）', () => {
  assert.equal(normalizeSkillCategory('physical'), 'attack');
  assert.equal(normalizeSkillCategory('magical'), 'attack');
  assert.equal(normalizeSkillCategory('defense'), 'defense');
  assert.equal(normalizeSkillCategory('status'), 'status');
  assert.equal(normalizeSkillCategory(''), undefined);
  assert.equal(normalizeSkillCategory(null), undefined);
  assert.equal(normalizeSkillCategory('unknown'), undefined);
});
