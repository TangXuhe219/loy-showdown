/**
 * 阵容快照解析双写侧契约测试（2026-10-27）。
 *
 * 背景：生产库 team_snapshot_json 存在两种写侧形态——
 * - Flutter/Android 契约：nature_name / iv_boosted_stats（中文键）/ skill_names / bloodline_type(+element)；
 * - Web 写侧（teamSync.buildTeamSnapshotJson）：nature / iv（英文键 0/60 对象）/ skills / bloodline 规格串。
 * 读侧（parseLineupSnapshot）必须归一两者（L1-019：禁止静默丢配置 → 详情面板「暂无快照配置数据」）。
 *
 * ✅ 符合 L2-004（纯函数可单测）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ivBoostedSummary, memberSkillNames, parseLineupSnapshot } from '../src/utils/lineupSnapshot.ts';

test('parseLineupSnapshot：Flutter/Android 契约形态照常解析', () => {
  const json = JSON.stringify({
    members: [
      {
        pet_form_uid: 'abc',
        pet_name: '迪莫',
        form_name: '圣灵形态',
        nature_name: '固执 物攻+ 魔攻-',
        iv_boosted_stats: ['物攻', '速度'],
        bloodline_type: 'type',
        bloodline_element: 'fire',
        skill_names: ['火花', null, '疾风刃', null],
        types: ['火', '飞行'],
      },
    ],
  });
  const { members } = parseLineupSnapshot(json);
  assert.equal(members.length, 1);
  assert.equal(members[0].nature_name, '固执 物攻+ 魔攻-');
  assert.deepEqual(members[0].iv_boosted_stats, ['物攻', '速度']);
  assert.equal(members[0].bloodline_type, 'type');
  assert.equal(members[0].bloodline_element, 'fire');
  assert.deepEqual(memberSkillNames(members[0]), ['火花', null, '疾风刃', null]);
  assert.equal(ivBoostedSummary(members[0]), '物攻+速度');
});

test('parseLineupSnapshot：Web 写侧形态（nature/iv/skills/bloodline）归一', () => {
  const json = JSON.stringify({
    members: [
      {
        pet_form_uid: '4ecd54dad7bb2595',
        pet_name: '梦想三三',
        nature: '聪明',
        bloodline: 'leader',
        skills: ['示弱', '叠势', '破罐破摔', '防御反击'],
        iv: { hp: 60, attack: 0, defense: 60, magic_attack: 60, magic_defense: 0, speed: 0 },
      },
      {
        pet_name: '寂灭骨龙',
        nature: '固执',
        bloodline: 'type:fire',
        skills: ['先发制人', '电弧'],
        iv: { hp: 60, attack: 60, defense: 0, magic_attack: 0, magic_defense: 60, speed: 0 },
      },
    ],
  });
  const { members } = parseLineupSnapshot(json);
  assert.equal(members.length, 2);

  // 首领血脉成员：性格 / IV 加点（>0 键）/ 技能名 / 血脉 leader
  assert.equal(members[0].nature_name, '聪明');
  assert.deepEqual([...(members[0].iv_boosted_stats ?? [])].sort(), ['defense', 'hp', 'magic_attack']);
  assert.equal(members[0].bloodline_type, 'leader');
  assert.equal(members[0].bloodline_element, undefined);
  assert.deepEqual(memberSkillNames(members[0]), ['示弱', '叠势', '破罐破摔', '防御反击']);
  // hp 中文正名 =「生命」（用户口径 2026-10-27，禁止「体力」）
  assert.equal(ivBoostedSummary(members[0]), '生命+防御+魔攻');

  // 属性系血脉成员：'type:fire' → bloodline_type='type' + element='fire'
  assert.equal(members[1].bloodline_type, 'type');
  assert.equal(members[1].bloodline_element, 'fire');
  assert.deepEqual(memberSkillNames(members[1]), ['先发制人', '电弧']);
});

test('parseLineupSnapshot：契约字段优先于 Web 回退字段', () => {
  const json = JSON.stringify({
    members: [
      {
        pet_name: '双写成员',
        nature_name: '开朗 速度+',
        nature: '聪明',
        iv_boosted_stats: ['速度'],
        iv: { hp: 60, attack: 60 },
        skill_names: ['契约技能'],
        skills: ['回退技能'],
        bloodline_type: 'leader',
        bloodline: 'type:water',
      },
    ],
  });
  const { members } = parseLineupSnapshot(json);
  assert.equal(members[0].nature_name, '开朗 速度+');
  assert.deepEqual(members[0].iv_boosted_stats, ['速度']);
  assert.deepEqual(memberSkillNames(members[0]), ['契约技能']);
  assert.equal(members[0].bloodline_type, 'leader');
  assert.equal(members[0].bloodline_element, undefined);
});

test('parseLineupSnapshot：Web iv 全 0 / skills 全空 → 视为无数据（undefined）', () => {
  const json = JSON.stringify({
    members: [{ pet_name: '空配置', iv: { hp: 0, attack: 0 }, skills: ['', ''] }],
  });
  const { members } = parseLineupSnapshot(json);
  assert.equal(members[0].iv_boosted_stats, undefined);
  assert.equal(members[0].skill_names, undefined);
  assert.equal(ivBoostedSummary(members[0]), '');
  assert.deepEqual(memberSkillNames(members[0]), []);
});

test('parseLineupSnapshot：坏数据兜底不抛异常', () => {
  assert.deepEqual(parseLineupSnapshot(null).members, []);
  assert.deepEqual(parseLineupSnapshot('').members, []);
  assert.deepEqual(parseLineupSnapshot('not-json').members, []);
  assert.deepEqual(parseLineupSnapshot('{"members":"bad"}').members, []);
  assert.deepEqual(parseLineupSnapshot('{"members":[null,42]}').members.map((m) => m.pet_name), [undefined, undefined]);
});
