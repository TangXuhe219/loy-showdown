/**
 * 薄预估键空间换算单测（2026-12-01 实机：首发旋转下浮窗读错宠的估算）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { remapQuickDamageBySlot } from '../src/lib/quickDamageSlots.ts';

test('旋转槽表：引擎下标键 → 名单槽键（本局 敌[3,4,1,5,2,0] / 我[1,2,3,4,5,0]）', () => {
  const src = {
    my: { '0': 'm0', '1': 'm1', '2': 'm2', '3': 'm3', '4': 'm4', '5': 'm5' },
    enemy: { '0': 'e0', '1': 'e1', '2': 'e2', '3': 'e3', '4': 'e4', '5': 'e5' },
  };
  const out = remapQuickDamageBySlot(src, {
    my: [1, 2, 3, 4, 5, 0],
    enemy: [3, 4, 1, 5, 2, 0],
  });
  assert.ok(out);
  // 我：槽0=引擎1、槽4=引擎5、槽5=引擎0
  assert.deepEqual(out.my, { '0': 'm1', '1': 'm2', '2': 'm3', '3': 'm4', '4': 'm5', '5': 'm0' });
  // 敌：槽0=引擎3、槽2=引擎1、槽5=引擎0
  assert.deepEqual(out.enemy, { '0': 'e3', '1': 'e4', '2': 'e1', '3': 'e5', '4': 'e2', '5': 'e0' });
});

test('无槽表 ⇒ 恒等（未播种时引擎序 = 名单序）；缺失条目不带键', () => {
  const out = remapQuickDamageBySlot(
    { my: { '2': 'only-2' }, enemy: {} },
    { my: null, enemy: null },
  );
  assert.deepEqual(out, { my: { '2': 'only-2' }, enemy: {} });
});

test('非法槽表值（-1/非整数）该槽回落恒等，不丢别的槽', () => {
  const out = remapQuickDamageBySlot(
    { my: { '1': 'identity-1', '5': 'from-5' }, enemy: {} },
    { my: [-1, 1, NaN, 3, 3, 5], enemy: null },
  );
  // 槽0（-1）与槽2（NaN）回落恒等 → src 无 '0'/'2' ⇒ 不带键；槽1/5 正常映射。
  assert.deepEqual(out?.my, { '1': 'identity-1', '5': 'from-5' });
});

test('空输入 ⇒ null；两侧都无结果 ⇒ null', () => {
  assert.equal(remapQuickDamageBySlot(null, { my: null, enemy: null }), null);
  assert.equal(remapQuickDamageBySlot({ my: {}, enemy: {} }, { my: null, enemy: null }), null);
});
