/**
 * 双方阵容「已知信息」读取器单测（core/battleRoster.ts）。
 *
 * 覆盖点：
 * - 富快照（助手实战局 / 本地 AI 局）→ 性格/血脉/特性/技能全部读出，来源 = team_config；
 * - 只有名字（AI 种子队 / 旧记录）→ 来源 = name_only，字段留空（不推断）；
 * - 顶层 `random_slots` 叠加真实形态且保留 isRandom；
 * - 坏 JSON / 空快照 → 全空 6 槽（不猜）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  anyRosterDetails,
  hasRosterDetails,
  richSlotsFromSnapshot,
  rosterFromCloudLineup,
} from '../src/core/battleRoster.ts';

test('富快照：性格/血脉/特性/技能全读出，来源 team_config', () => {
  const json = JSON.stringify({
    pets: [
      {
        name: '迪莫',
        form_name: '光之继承者',
        slot_index: 0,
        nature_name: '聪明 魔攻+ 物攻-',
        bloodline_type: 'type',
        bloodline_element: 'light',
        trait_name: '光之指引',
        skills: [{ name: '光之刃' }, { name: '聚能' }],
      },
    ],
  });
  const slots = richSlotsFromSnapshot(json);
  assert.equal(slots.length, 6);
  const s = slots[0]!;
  assert.equal(s.name, '迪莫');
  assert.equal(s.formName, '光之继承者');
  assert.equal(s.natureName, '聪明 魔攻+ 物攻-');
  assert.equal(s.bloodlineType, 'type');
  assert.equal(s.bloodlineElement, 'light');
  assert.equal(s.traitName, '光之指引');
  assert.deepEqual(s.skillNames, ['光之刃', '聚能']);
  assert.equal(s.provenance, 'team_config');
  assert.equal(s.slotIndex, 0);
  assert.ok(hasRosterDetails(s));
});

test('只有名字（AI 种子队）：来源 name_only，配置字段全空', () => {
  const json = JSON.stringify({
    pets: [{ name: '火神', form_name: '', slot_index: 2 }],
  });
  const slots = richSlotsFromSnapshot(json);
  const s = slots[2]!;
  assert.equal(s.name, '火神');
  assert.equal(s.natureName, null);
  assert.equal(s.bloodlineType, null);
  assert.equal(s.traitName, null);
  assert.deepEqual(s.skillNames, []);
  assert.equal(s.provenance, 'name_only');
  assert.equal(hasRosterDetails(s), false);
  assert.equal(anyRosterDetails(slots), false);
});

test('协议观测（有特性/技能、无性格血脉）：来源 protocol', () => {
  const json = JSON.stringify({
    pets: [
      {
        name: '帕帕斯卡',
        slot_index: 1,
        trait_name: '雷之铠甲',
        skills: [{ name: '十万伏特' }],
      },
    ],
  });
  const slots = richSlotsFromSnapshot(json);
  const s = slots[1]!;
  assert.equal(s.provenance, 'protocol');
  assert.equal(s.natureName, null);
});

test('random_slots 叠加：真实形态覆盖占位并保留 isRandom', () => {
  const json = JSON.stringify({
    pets: [{ name: '随机位', slot_index: 3 }],
    random_slots: [{ slot_index: 3, name: '真实形态', form_name: '水灵' }],
  });
  const slots = richSlotsFromSnapshot(json);
  const s = slots[3]!;
  assert.equal(s.name, '真实形态');
  assert.equal(s.formName, '水灵');
  assert.equal(s.isRandom, true);
});

test('坏 JSON / 空快照 → 全空 6 槽（不猜）', () => {
  for (const bad of [undefined, null, '', '{not json', '[]', '{"pets":"x"}']) {
    const slots = richSlotsFromSnapshot(bad);
    assert.equal(slots.length, 6);
    assert.ok(slots.every((s) => s === null));
  }
});

test('无名字的条目被跳过（名字是唯一必要锚）', () => {
  const json = JSON.stringify({
    pets: [{ name: '', slot_index: 0 }, { name: '有名字', slot_index: 1 }],
  });
  const slots = richSlotsFromSnapshot(json);
  assert.equal(slots[0], null);
  assert.equal(slots[1]?.name, '有名字');
});

test('slots:[{pet}] 历史形态也可读', () => {
  const json = JSON.stringify({
    slots: [{ pet: { name: '旧记录宠', slot_index: 4 } }],
  });
  const slots = richSlotsFromSnapshot(json);
  assert.equal(slots[4]?.name, '旧记录宠');
});

// ── 云端 lineup 映射（ADR-419 云端分支） ──

test('云端：我方按数组序配 myTeamConfig；敌方按名字匹配 adversaryObserved', () => {
  const pets = [
    { side: 'my', slot: 0, petName: '迪莫', formName: '光之继承者', isRandom: false },
    { side: 'my', slot: 1, petName: '火神', formName: null, isRandom: false },
    { side: 'enemy', slot: 0, petName: '帕帕斯卡', formName: null, isRandom: false },
    { side: 'enemy', slot: 1, petName: '未知宠', formName: null, isRandom: false },
  ];
  const lineup = {
    myTeamConfig: [
      { formUid: 'u1', nature: '聪明', skillIds: [7000010, 7021020] },
      { formUid: 'u2', nature: null, skillIds: [] },
    ],
    adversaryObserved: [
      {
        slot: 0,
        name: '帕帕斯卡',
        natureName: '稳重',
        bloodlineType: 'type',
        bloodlineElement: 'thunder',
        skillNames: ['十万伏特', '电磁炮'],
        sources: ['0x1316/0x131a', 'f7', 'et35'],
      },
    ],
    resonanceMagic: '光之共鸣',
  };
  const r = rosterFromCloudLineup(pets, lineup);
  assert.equal(r.my.length, 6);
  assert.equal(r.my[0]?.name, '迪莫');
  assert.equal(r.my[0]?.natureName, '聪明');
  assert.deepEqual(r.my[0]?.skillIds, [7000010, 7021020]);
  assert.equal(r.my[0]?.provenance, 'team_config');
  assert.equal(r.my[1]?.natureName, null);
  assert.equal(r.my[1]?.provenance, 'name_only');

  assert.equal(r.opp[0]?.name, '帕帕斯卡');
  assert.equal(r.opp[0]?.natureName, '稳重');
  assert.equal(r.opp[0]?.bloodlineType, 'type');
  assert.deepEqual(r.opp[0]?.skillNames, ['十万伏特', '电磁炮']);
  assert.equal(r.opp[0]?.provenance, 'protocol');
  // 名字匹配不到 ⇒ 只有名字
  assert.equal(r.opp[1]?.name, '未知宠');
  assert.equal(r.opp[1]?.provenance, 'name_only');

  assert.equal(r.resonanceMagic, '光之共鸣');
});

test('云端：pets 缺席时用 adversaryObserved 自身落位兜底', () => {
  const r = rosterFromCloudLineup(null, {
    adversaryObserved: [{ slot: 2, name: '单独观测', natureName: '天真', skillNames: [] }],
  });
  assert.equal(r.opp[0]?.name, '单独观测');
  assert.equal(r.opp[0]?.natureName, '天真');
  assert.equal(r.opp[0]?.provenance, 'protocol');
});

test('云端：无 lineup（旧记录）→ 全 name_only，不推断', () => {
  const pets = [{ side: 'my', slot: 0, petName: '迪莫' }];
  const r = rosterFromCloudLineup(pets, null);
  assert.equal(r.my[0]?.name, '迪莫');
  assert.equal(r.my[0]?.provenance, 'name_only');
  assert.equal(r.resonanceMagic, null);
  assert.equal(anyRosterDetails(r.my), false);
});
