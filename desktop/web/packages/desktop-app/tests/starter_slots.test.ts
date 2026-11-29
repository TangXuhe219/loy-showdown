/**
 * ADR-361 首发名单按槽归一守卫（局22「敌方第一只出现在两个格子」）。
 *
 * 真实形状：大师以下敌白名单只有 1 名（`["古卷执政官"]`），而 0x1316 enter 行带
 * `petId=3`（第 3 槽）——名字必须落槽 2，不能放 starter[0]。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { starterNamesBySlot } from '../src/lib/starterSlots.ts';

test('单人敌白名单 + petId=3 ⇒ 落槽 2（不落槽 0）', () => {
  const out = starterNamesBySlot(['古卷执政官'], [{ petId: 3, name: '古卷执政官' }]);
  assert.deepEqual(out, ['', '', '古卷执政官', '', '', '']);
});

test('完整 6 名 ⇒ 视为槽序名单，原样使用（enter 提示不覆盖）', () => {
  const six = ['A', 'B', 'C', 'D', 'E', 'F'];
  assert.deepEqual(starterNamesBySlot(six, [{ petId: 3, name: 'X' }]), six);
});

test('高段 petId（401..406）同样按槽归位', () => {
  assert.deepEqual(
    starterNamesBySlot([], [{ petId: 405, name: '海豹船长' }]),
    ['', '', '', '', '海豹船长', ''],
  );
});

test('无 enter 提示 ⇒ 全空（未揭示不填假名，L1-019）', () => {
  assert.deepEqual(starterNamesBySlot(['古卷执政官'], []), ['', '', '', '', '', '']);
});

test('越界 petId / 空名 ⇒ 丢弃', () => {
  assert.deepEqual(
    starterNamesBySlot([], [{ petId: 0, name: 'X' }, { petId: 3, name: '' }, { petId: 9, name: 'Y' }]),
    ['', '', '', '', '', ''],
  );
});
