/**
 * ADR-454 后续守卫：状态 tick 家族 → 展示名。
 *
 * 事故形态：中毒/灼烧的 et=4 伤害行 skillId 被 /100 截成 200700，子型丢失；
 * 展示层只能从 et=3 的 effectBase（2007001x / 2007002x / 2058001x）补来源。
 *
 * 2026-12-04 更正：冻结家族是 2058001x，2007003x 是黑魔法诅咒（旧实现误标为冻结）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { statusFamilyName } from '../src/lib/statusDamage.ts';

test('中毒/灼烧/冻结/诅咒家族可识别', () => {
  assert.equal(statusFamilyName(2007001), '中毒');
  assert.equal(statusFamilyName(2007002), '灼烧');
  assert.equal(statusFamilyName(2058001), '冻结');
  assert.equal(statusFamilyName(2007003), '诅咒');
});

test('带子型的 effectId（20070010/20070020/20580010）同样按家族识别', () => {
  assert.equal(statusFamilyName(20070010), '中毒');
  assert.equal(statusFamilyName(20070020), '灼烧');
  assert.equal(statusFamilyName(20580010), '冻结');
  assert.equal(statusFamilyName(20070030), '诅咒');
});

test('截断后的 200700 不冒充具体状态（交调用方用通用「状态伤害」）', () => {
  assert.equal(statusFamilyName(200700), null);
  assert.equal(statusFamilyName(205800), null);
  assert.equal(statusFamilyName(null), null);
  assert.equal(statusFamilyName(undefined), null);
  assert.equal(statusFamilyName(0), null);
});

test('非状态 id 不误判', () => {
  assert.equal(statusFamilyName(2017088), null);
  assert.equal(statusFamilyName(2007004), null);
});
