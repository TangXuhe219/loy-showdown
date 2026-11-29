/**
 * 共鸣魔法口径归一化（2026-11-11 实机事故回归）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/resonance-kind-normalize.test.ts
 *
 * 事故：用户装备「进化之力」后**按钮和背包什么都没有**。
 * 根因：快照 `my_resonance_magic` 给**中文名**（进化之力），而界面按引擎类型
 * （`evolution_power`）查主题与背包列表 ⇒ 两处都匹配不上，看着像没装备。
 *
 * 本测试锁三件事：三种口径都能归一、未知值返回 null（不猜）、id 与中文名互不串味。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizeResonanceKind } from '../src/components/battle/resonanceKind.ts';

test('中文名可归一（快照口径）', () => {
  assert.equal(normalizeResonanceKind('进化之力'), 'evolution_power');
  assert.equal(normalizeResonanceKind('愿力强化'), 'willpower_enhance');
  assert.equal(normalizeResonanceKind('光合治愈'), 'photosynthesis_heal');
});

test('item_id 可归一（队伍配置口径）', () => {
  assert.equal(normalizeResonanceKind(104007), 'evolution_power');
  assert.equal(normalizeResonanceKind(104002), 'willpower_enhance');
  assert.equal(normalizeResonanceKind(104001), 'photosynthesis_heal');
  assert.equal(normalizeResonanceKind('104007'), 'evolution_power', '数字字符串也要认');
});

test('引擎类型原样透传', () => {
  assert.equal(normalizeResonanceKind('evolution_power'), 'evolution_power');
  assert.equal(normalizeResonanceKind('willpower_enhance'), 'willpower_enhance');
  assert.equal(normalizeResonanceKind('photosynthesis_heal'), 'photosynthesis_heal');
});

test('未知值 ⇒ null（不猜成某一型）', () => {
  assert.equal(normalizeResonanceKind(null), null);
  assert.equal(normalizeResonanceKind(undefined), null);
  assert.equal(normalizeResonanceKind(''), null);
  assert.equal(normalizeResonanceKind('未知魔法'), null);
  assert.equal(normalizeResonanceKind(999999), null);
});

test('不串味：进化之力不会落到愿力/光合', () => {
  const k = normalizeResonanceKind('进化之力');
  assert.notEqual(k, 'willpower_enhance');
  assert.notEqual(k, 'photosynthesis_heal');
});
