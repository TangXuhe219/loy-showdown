/**
 * ADR-361 首发名单按槽归一守卫（局22「敌方第一只出现在两个格子」）。
 *
 * 真实形状：大师以下敌白名单只有 1 名（`["古卷执政官"]`），而 0x1316 enter 行带
 * `petId=3`（第 3 槽）——名字必须落槽 2，不能放 starter[0]。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeSeamNamesBySlot, starterNamesBySlot } from '../src/lib/starterSlots.ts';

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

test('实机回归（2026-12-25 春岚鸟）：1 名敌方白名单已在槽 5 ⇒ 不再补进槽 0', () => {
  // 0x1316 enter 行 petId=6（槽 5）+ creature 已把岚鸟落在槽 5；接缝白名单只有 1 名。
  const roster = ['', '', '', '', '', '岚鸟'];
  const enterRows = [{ petId: 6, name: '岚鸟' }];
  const merged = mergeSeamNamesBySlot(roster, ['岚鸟'], enterRows);
  assert.deepEqual(merged, ['', '', '', '', '', '岚鸟']);
  // 不按数组下标把唯一白名单塞进槽 0（旧实现从这里造出第二只岚鸟）。
  assert.equal(merged[0], '');
});

test('mergeSeamNamesBySlot：部分白名单只补真实槽位空槽（同名不同槽 = 独立个体，不去重）', () => {
  // CORR-RECOG-003（多形态同名口径修订 ADR-545 的按名去重）：槽位证据不同
  // （petId 不同）即不同个体——槽 0 与槽 5 各有独立证据的同名必须都保留
  //（4×卡瓦重 类队伍按名折叠会丢槽）。「同一只复制进两槽」由 petId 落槽 +
  // 只补空槽结构保证（同 petId 恒同槽），不靠名字去重。
  assert.deepEqual(
    mergeSeamNamesBySlot(['岚鸟', '', '', '', '', ''], ['岚鸟'], [{ petId: 6, name: '岚鸟' }]),
    ['岚鸟', '', '', '', '', '岚鸟'], // 槽 0 / 槽 5 独立槽位证据 ⇒ 两只都保留
  );
  assert.deepEqual(
    mergeSeamNamesBySlot(['', '', '', '', '', ''], ['岚鸟'], [{ petId: 6, name: '岚鸟' }]),
    ['', '', '', '', '', '岚鸟'], // 空名单 → 按真实槽 5 落位
  );
  assert.deepEqual(
    mergeSeamNamesBySlot(['', '', '', '', '', ''], ['岚鸟'], []),
    ['', '', '', '', '', ''], // 无 enter 槽位证据 → 留空不猜
  );
  // 完整 6 名白名单按槽序直接合并
  const six = ['A', 'B', 'C', 'D', 'E', 'F'];
  assert.deepEqual(mergeSeamNamesBySlot(['', '', '', '', '', ''], six, []), six);
});

test('多形态同名（4×卡瓦重）：部分白名单按 petId 各落其槽，不被按名折叠（CORR-RECOG-003）', () => {
  const enter = [
    { petId: 1, name: '卡瓦重' },
    { petId: 2, name: '卡瓦重' },
    { petId: 3, name: '卡瓦重' },
    { petId: 4, name: '卡瓦重' },
    { petId: 5, name: '花衣蝶' },
    { petId: 6, name: '迪莫' },
  ];
  // 部分白名单（<6 名）+ enter 行全量：4 只同名卡瓦重必须 4 槽全落（旧按名去重只留 1 只）。
  const merged = mergeSeamNamesBySlot(['', '', '', '', '', ''], ['卡瓦重', '花衣蝶'], enter);
  assert.deepEqual(merged, ['卡瓦重', '卡瓦重', '卡瓦重', '卡瓦重', '花衣蝶', '迪莫']);
  // roster 已有槽 0 卡瓦重（同名不同形态的第 1 只）：其余 3 只仍按各自 petId 落位。
  const merged2 = mergeSeamNamesBySlot(['卡瓦重', '', '', '', '', ''], ['卡瓦重', '花衣蝶'], enter);
  assert.deepEqual(merged2, ['卡瓦重', '卡瓦重', '卡瓦重', '卡瓦重', '花衣蝶', '迪莫']);
});
