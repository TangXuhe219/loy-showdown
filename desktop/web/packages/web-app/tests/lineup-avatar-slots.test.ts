/**
 * 阵容快照 → 小头像槽位展开（2026-11-01 随机槽补齐回归）。
 *
 * 用户口径：随机精灵位必须在**小头像层级**出现（小爪子 + 属性图标），
 * 不得在小头像行被整段丢弃（阵容卡「6 人只画 1 个头像」）。
 *
 * 断言口径：槽位序（随机槽必须落在原 slot_index）、成员优先、旧快照兜底。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/lineup-avatar-slots.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineupAvatarSlots } from '../src/lib/lineupSnapshotNames.ts';

test('按 slot_index 展开：固定位与随机槽保持原位', () => {
  const json = JSON.stringify({
    members: [
      { slot_index: 0, pet_name: '迪莫' },
      { slot_index: 2, pet_name: '音速犬' },
    ],
    random_slots: [
      { slot_index: 1, random_type: 'grass' },
      { slot_index: 3, random_type: null },
    ],
  });
  assert.deepEqual(lineupAvatarSlots(json), [
    { kind: 'member', name: '迪莫' },
    { kind: 'random', randomType: 'grass' },
    { kind: 'member', name: '音速犬' },
    { kind: 'random', randomType: null },
  ]);
});

test('成员优先：同 slot_index 冲突时随机槽不覆盖已占位', () => {
  const json = JSON.stringify({
    members: [{ slot_index: 4, pet_name: '迪莫' }],
    random_slots: [{ slot_index: 4, random_type: 'fire' }],
  });
  assert.deepEqual(lineupAvatarSlots(json), [{ kind: 'member', name: '迪莫' }]);
});

test('旧快照无 slot_index：成员按数组顺序落位，随机槽落剩余位', () => {
  const json = JSON.stringify({
    members: [{ pet_name: '甲' }, { pet_name: '乙' }],
    random_slots: [{ slot_index: 2, random_type: 'water' }],
  });
  assert.deepEqual(lineupAvatarSlots(json), [
    { kind: 'member', name: '甲' },
    { kind: 'member', name: '乙' },
    { kind: 'random', randomType: 'water' },
  ]);
});

test('纯随机阵容：无 members 也能出满随机槽', () => {
  const json = JSON.stringify({
    members: [],
    random_slots: [
      { slot_index: 0, random_type: 'grass' },
      { slot_index: 1, random_type: 'fire' },
    ],
  });
  assert.deepEqual(lineupAvatarSlots(json), [
    { kind: 'random', randomType: 'grass' },
    { kind: 'random', randomType: 'fire' },
  ]);
});

test('模板卡入参（已解析对象）同口径', () => {
  const snapshot = {
    members: [{ slot_index: 0, pet_name: '迪莫' }],
    random_slots: [{ slot_index: 5, random_type: 'dark' }],
  };
  assert.deepEqual(lineupAvatarSlots(snapshot), [
    { kind: 'member', name: '迪莫' },
    { kind: 'random', randomType: 'dark' },
  ]);
});

test('形态名透出（2026-11-06 修「卡面串形态」）：form_name 随成员槽带出，默认形态不带该键', () => {
  const json = JSON.stringify({
    members: [
      { slot_index: 1, pet_name: '卡瓦重', form_name: '雪山附近的样子' },
      { slot_index: 4, pet_name: '音速犬' },
      { slot_index: 5, pet_name: '海枝枝', form_name: '  翠绿纶布  ' },
    ],
  });
  assert.deepEqual(lineupAvatarSlots(json), [
    { kind: 'member', name: '卡瓦重', formName: '雪山附近的样子' },
    { kind: 'member', name: '音速犬' }, // 快照默认形态省略 form_name ⇒ 不带 formName 键
    { kind: 'member', name: '海枝枝', formName: '翠绿纶布' }, // 首尾空白归一
  ]);
});

test('脏数据兜底：非法 JSON / 空 / 越界 slot_index 不抛错（越界按 0..5 截断，与详情页 plazaDetailSlots 同口径）', () => {
  assert.deepEqual(lineupAvatarSlots(null), []);
  assert.deepEqual(lineupAvatarSlots(''), []);
  assert.deepEqual(lineupAvatarSlots('{not json'), []);
  assert.deepEqual(lineupAvatarSlots({ members: [{ pet_name: '' }] }), []);
  assert.deepEqual(lineupAvatarSlots(JSON.stringify({
    members: [{ slot_index: 99, pet_name: '越界' }],
    random_slots: [{ slot_index: -3, random_type: 'grass' }],
  })), [
    { kind: 'random', randomType: 'grass' }, // -3 截断到 0
    { kind: 'member', name: '越界' }, // 99 截断到 5
  ]);
});
