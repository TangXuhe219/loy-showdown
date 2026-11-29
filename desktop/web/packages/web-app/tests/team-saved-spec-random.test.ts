/**
 * 队伍云同步 spec：随机槽必须随上传方向落进 `random_slots`（2026-11-01 P0 回归锁）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/team-saved-spec-random.test.ts
 *
 * 背景（真实事故）：`toSavedTeamSpec` 早就有「随机槽 → randomSlots」的收集循环，但组装返回体时
 * 漏了这个字段 ⇒ 上云 spec 恒无 random_slots；而发布快照（buildTeamSnapshotJson）有 ⇒
 * 「广场看得到随机槽，本地/下一次同步只剩固定位 + 空槽」。上传后脏标被清，下一轮合并判
 * take-remote，用缺随机槽的云端副本覆盖本地，随机阵容就此变「+」。
 *
 * 修复把「派生随机槽」与「写进 spec」合并到同一处（assembleSavedTeamSpec），本测试锁：
 * - 随机槽按原 slot_index 落位、random_type 透传（含 null = 纯随机）；
 * - 随机槽**不进 pets**（无 pet_name，服务端物化索引会过滤）；
 * - 无随机槽时字段仍显式存在（空数组），避免「缺省 = 未实现」与「已清空」两种语义混淆。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { assembleSavedTeamSpec } from '../src/api/teamSync.ts';
import type { Team, TeamSlot } from '../src/data/teamStore.ts';

const PET_AT_0: TeamSlot = {
  slotId: 's0',
  pet: {
    familyId: 1,
    name: '迪莫',
    iconUrl: null,
    formId: 1,
    nature: null,
    skills: [7050210],
  },
  slotType: 'normal',
  randomType: null,
};

function slot(slotId: string, over: Partial<TeamSlot> = {}): TeamSlot {
  return { slotId, pet: null, ...over } as TeamSlot;
}

function teamWith(slots: TeamSlot[]): Team {
  return {
    id: '1793041141173',
    name: '随机阵容测试',
    slots,
    magicId: 104002,
    tags: [],
    description: '',
    isShared: true,
    sharedLineupId: 'fd259373-7d1c-49b9-8576-0d02da49d365',
    updatedAt: 1793533227407,
  };
}

test('随机槽按 slot_index 上云，random_type 透传（null = 纯随机）', () => {
  const spec = assembleSavedTeamSpec({
    team: teamWith([
      PET_AT_0,
      slot('s1', { slotType: 'random', randomType: 'grass' }),
      slot('s2', { slotType: 'random', randomType: 'water' }),
      slot('s3', { slotType: 'random', randomType: null }),
      slot('s4', { slotType: 'random', randomType: 'machine' }),
      slot('s5', { slotType: 'random', randomType: 'phantom' }),
    ]),
    pets: [
      {
        slot_index: 0,
        form_id: 'form-dimo',
        skill_ids: ['天洪'],
        build_name: null,
        nature_name: null,
        bloodline: null,
        iv_hp: 60,
        iv_attack: 0,
        iv_magic_attack: 60,
        iv_defense: 0,
        iv_magic_defense: 0,
        iv_speed: 60,
        game_skill_ids: [7050210, null, null, null],
        pet_name: '迪莫',
        form_name: null,
      },
    ],
    petNames: ['迪莫'],
    packVersion: 'seed-x',
    resonanceMagic: '愿力强化',
  });

  assert.equal(spec.random_slots?.length, 5, '随机槽必须出现在上云 spec（事故字段）');
  assert.deepEqual(
    spec.random_slots?.map((r) => r.slot_index),
    [1, 2, 3, 4, 5],
    '槽位下标必须保持原顺序（恢复侧按 slot_index 落位）',
  );
  assert.equal(spec.random_slots?.[2].random_type, null, '纯随机不得被伪造成具体属性');
  assert.deepEqual(
    spec.pets.map((p) => p.slot_index),
    [0],
    '随机槽不进 pets（无 pet_name，服务端物化索引会过滤）',
  );
  assert.equal(spec.team_identity, '迪莫');
});

test('无随机槽时字段仍显式存在（空数组，不省略）', () => {
  const spec = assembleSavedTeamSpec({
    team: teamWith([PET_AT_0]),
    pets: [],
    petNames: ['迪莫'],
    packVersion: 'seed-x',
    resonanceMagic: null,
  });
  assert.ok(Array.isArray(spec.random_slots), 'random_slots 必须始终是数组');
  assert.equal(spec.random_slots?.length, 0);
});
