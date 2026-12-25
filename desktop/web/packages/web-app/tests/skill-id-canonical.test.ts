/**
 * 技能 id 协议空间归一回归（2026-12-25 · 用户反馈 撞鬼/冷凝 找不到 + 技能图鉴无精灵可学习）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/skill-id-canonical.test.ts
 *
 * 锁四件事：
 * 1. 技能目录按协议 id 归一 + 去重（撞鬼 7170290 / 冷凝 7090430 必须存在，旧 7999xxx 镜像行不再出现）；
 * 2. 冥古龙学习面协议 id（撞鬼 7170290）能在归一后的目录行里命中（配队 picker 不再丢技能）；
 * 3. findSkillLearners 两侧按协议 id 比较（旧 id / 协议 id 查询都能反查到冷凝学习者）；
 * 4. 左右互搏开局快照透传双方共鸣魔法（否则引擎次数 0，共鸣入口永不显示）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { dedupeSkillRows, type RawSkill } from '../src/data/skillCatalog.ts';
import { findSkillLearners, type PetFamily } from '../src/data/petCatalog.ts';
import { canonicalSkillGameId } from '../src/data/skillNameFixes.ts';
import { buildSelfCombatStartSnapshot } from '../src/components/selfCombat/selfCombatStartSnapshot.ts';

const DATA_DIR = path.resolve(import.meta.dirname, '../public/data');

interface RawPetFamily {
  id: number;
  name: string;
  forms: Array<{
    id: number;
    pet_name: string;
    form_name: string;
    skills?: Array<{ skill_id: number; learn_method?: string }>;
  }>;
}

function readRawSkills(): RawSkill[] {
  const raw = JSON.parse(readFileSync(path.join(DATA_DIR, 'skills.json'), 'utf8')) as { skills: RawSkill[] };
  return raw.skills;
}

function readRawPets(): RawPetFamily[] {
  const raw = JSON.parse(readFileSync(path.join(DATA_DIR, 'pets.json'), 'utf8')) as { pets: RawPetFamily[] };
  return raw.pets;
}

test('技能目录按协议 id 归一并去重：撞鬼/冷凝已以协议 id 存在，旧镜像行被收掉', () => {
  const rows = dedupeSkillRows(readRawSkills());
  const byId = new Map(rows.map((r) => [r.canonicalId, r.s]));
  assert.equal(byId.get(7170290)?.name, '撞鬼');
  assert.equal(byId.get(7090430)?.name, '冷凝');
  assert.equal(byId.has(7999113), false, '旧撞鬼 id 不应再作为目录键出现');
  assert.equal(byId.has(7999123), false, '旧冷凝 id 不应再作为目录键出现');
  // 规范 id 唯一（无重复条目）
  assert.equal(rows.length, byId.size);
  // 同技能新旧双行的协议 id 只保留一行（过山车 7070290 不再与 7999184 并列）
  assert.equal(rows.filter((r) => r.s.name === '过山车').length, 1);
});

test('冥古龙学习面协议 id（撞鬼）能在归一后的技能目录命中', () => {
  const skillIds = new Set(dedupeSkillRows(readRawSkills()).map((r) => r.canonicalId));
  const family = readRawPets().find((p) => p.name === '冥古龙');
  assert.ok(family, '冥古龙应存在于 pets.json');
  const form = family.forms[0];
  const canonicalLearned = (form.skills ?? []).map((s) => canonicalSkillGameId(s.skill_id));
  assert.ok(canonicalLearned.includes(7170290), '冥古龙形态学习面应含撞鬼协议 id 7170290');
  for (const sid of canonicalLearned) {
    assert.ok(skillIds.has(sid), `冥古龙学习面技能 ${sid} 应能在归一后的目录中找到`);
  }
});

test('findSkillLearners 两侧按协议 id 比较：冷凝旧/协议 id 都能反查到学习者', () => {
  // 用原始 pets.json 链接（仍含旧 7999xxx）构造目录，模拟旧数据；查询传协议 id。
  const catalog = readRawPets().map((family) => ({
    id: family.id,
    name: family.name,
    forms: family.forms.map((form) => ({
      formId: form.id,
      petName: form.pet_name,
      formName: form.form_name,
      skills: (form.skills ?? []).map((s) => ({
        skillId: s.skill_id,
        learnMethod: s.learn_method ?? 'level_up',
      })),
    })),
  })) as unknown as PetFamily[];

  const byProtocol = findSkillLearners(catalog, 7090430);
  assert.ok(byProtocol.all.length > 0, '冷凝 7090430 应反查到学习者');
  assert.ok(byProtocol.all.some((l) => l.form.petName === '卡瓦重'), '冷凝学习者应包含卡瓦重（雪山形态）');

  const byLegacy = findSkillLearners(catalog, 7999123);
  assert.equal(byLegacy.all.length, byProtocol.all.length, '旧 id 查询应与协议 id 同结果');
});

test('左右互搏开局快照透传双方共鸣魔法（引擎初始化剩余次数）', () => {
  const snap = buildSelfCombatStartSnapshot({
    myPets: ['a', 'b'],
    enemyPets: ['c', 'd'],
    starter0: 1,
    starter1: 0,
    homeSideIdx: 0,
    team0MagicId: 104002, // 愿力强化
    team1MagicId: 104001, // 光合治愈
  });
  assert.equal(snap.my_resonance_magic, 'willpower_enhance');
  assert.equal(snap.enemy_resonance_magic, 'photosynthesis_heal');
  assert.deepEqual(snap.my.pets, ['b', 'a']);
  assert.deepEqual(snap.enemy.pets, ['c', 'd']);
  assert.equal(snap.home_side_idx, 0);

  const none = buildSelfCombatStartSnapshot({
    myPets: ['a'],
    enemyPets: ['b'],
    starter0: 0,
    starter1: 0,
    homeSideIdx: null,
    team0MagicId: null,
    team1MagicId: undefined,
  });
  assert.equal('my_resonance_magic' in none, false, '未携带时不应写共鸣键');
  assert.equal('enemy_resonance_magic' in none, false);
});
