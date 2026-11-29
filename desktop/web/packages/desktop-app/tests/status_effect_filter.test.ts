/**
 * 单测：状态栏/回合动态效果显示策略（2026-11-10 · 1.0.28 回归）。
 *
 * 运行：`cd desktop/web/packages/desktop-app && node --test tests/*.test.ts`
 * （Node 22.15+ 原生类型擦除；本模块零依赖）
 *
 * 回归背景：1.0.28 构建 `2ed4fdec2`（11-05）包含 11-04 `8ede23528`「印记按族上屏」的放宽，
 * `回合末印记转毒` / `离场时来源回能量` 作为机制触发说明被误当「印记」推上状态栏。
 * 这里锁住：触发说明不上屏，真印记/状态异常不回退。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDisplayableStatus, isInternalEffectName } from '../src/lib/statusDisplayPolicy.ts';

test('1.0.28 回归：机制触发说明不上屏', () => {
  assert.equal(isInternalEffectName('回合末印记转毒'), true);
  assert.equal(isInternalEffectName('离场时来源回能量'), true);
  assert.equal(isDisplayableStatus('回合末印记转毒', 'mark'), false);
  assert.equal(isDisplayableStatus('离场时来源回能量', 'mark'), false);
});

test('真印记 / 状态异常仍上屏（2026-11-04 口径不回退）', () => {
  assert.equal(isDisplayableStatus('湿润印记', 'mark'), true);
  assert.equal(isDisplayableStatus('中毒', 'debuff'), true);
  assert.equal(isDisplayableStatus('光合印记', 'mark'), true);
});

test('噪音族继续不上屏', () => {
  assert.equal(isDisplayableStatus('火系标记', 'mark'), false);
  assert.equal(isDisplayableStatus('免疫', 'mark'), false);
  assert.equal(isDisplayableStatus('物攻等级提升', 'stat_buff'), false);
});

test('局12 回归锚：属性标记变体与触发条件整句不上屏（单源）', () => {
  assert.equal(isDisplayableStatus('普通标记', 'mark'), false);
  assert.equal(isDisplayableStatus('草标记', 'mark'), false);
  assert.equal(isDisplayableStatus('能量为10时，获得防御buff', 'buff'), false);
  assert.equal(isDisplayableStatus('回合结束时获得护盾', 'buff'), false);
});

test('局12 回归锚：真印记不受「X标记」族误伤', () => {
  assert.equal(isDisplayableStatus('中毒印记', 'debuff'), true);
  assert.equal(isDisplayableStatus('湿润印记', 'mark'), true);
  assert.equal(isDisplayableStatus('星陨印记', 'mark'), true);
});
