/**
 * 技能池分组纯函数单测（2026-10-04，技能选择器「按类型分类」模式）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/skill-pool-grouping.test.ts
 *
 * 覆盖：
 * - learn_method 模式三节（基础/技能石/血脉）顺序与归桶——锁现状行为不回归；
 * - category 模式四节（攻击/状态/防御/血脉单列）：血脉技能不出现在类型节；
 * - 攻击节 = physical + magical 合并；未知 category 兜底归攻击；
 * - 同一技能多途径习得去重归首桶（基础→技能石→血脉），不重复出卡；
 * - 血脉节属性门禁（showAllBloodlineSkills / bloodlineType 匹配）沿用旧语义；
 * - 空节保留返回（筛选标签需要），节顺序即「全部」渲染顺序。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildSkillSections, type SkillPoolEntry, type SkillPoolSection } from '../src/data/skillPoolGrouping.ts';
import type { SkillEntry } from '../src/data/skillCatalog.ts';

/** 构造最小 SkillEntry（分组只消费 id/category/type，其余字段给中性默认值） */
function makeSkill(id: number, overrides: Partial<SkillEntry> = {}): SkillEntry {
  return {
    id,
    gameSkillId: id,
    skillUid: null,
    name: `技能${id}`,
    type: 'fire',
    category: 'physical',
    usage: 'active',
    costBase: 0,
    costTurnReduction: 0,
    power: 50,
    priority: 0,
    description: '',
    maxHits: null,
    transmission: 0,
    isChargeSkill: false,
    isCombo: false,
    isInterrupt: false,
    isCommon: false,
    hasBurst: false,
    isSwift: false,
    qiaoBianScope: null,
    selfCooldown: 0,
    hasAdditionalEffects: false,
    counterType: 'none',
    counterDamageMultiplier: 1,
    counterPowerBonus: 0,
    counterHitMultiplier: 1,
    counterHitOverride: null,
    defenseDamageReduction: 0,
    counterTypeLabel: 'none',
    effects: [],
    ...overrides,
  };
}

function entry(id: number, method: string, overrides: Partial<SkillEntry> = {}): SkillPoolEntry {
  return { skill: makeSkill(id, overrides), method };
}

function ids(sections: SkillPoolSection[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const s of sections) out[s.id] = s.skills.map((k) => k.id);
  return out;
}

test('learn_method 模式：三节顺序（基础→技能石→血脉）与归桶（现状行为回归锁）', () => {
  const pool = [
    entry(1, 'level_up'),
    entry(2, 'skill_stone'),
    entry(3, 'bloodline', { type: 'fire' }),
  ];
  const sections = buildSkillSections(pool, 'learn_method', 'fire', false);
  assert.deepEqual(sections.map((s) => s.id), ['base', 'stone', 'bloodline']);
  const byId = ids(sections);
  assert.deepEqual(byId.base, [1]);
  assert.deepEqual(byId.stone, [2]);
  assert.deepEqual(byId.bloodline, [3]);
});

test('category 模式：四节（攻击/状态/防御/血脉），血脉单列且不出现在类型节', () => {
  const pool = [
    entry(1, 'level_up', { category: 'physical' }),
    entry(2, 'skill_stone', { category: 'magical' }),
    entry(3, 'level_up', { category: 'status' }),
    entry(4, 'level_up', { category: 'defense' }),
    entry(5, 'bloodline', { type: 'fire', category: 'physical' }),
  ];
  const sections = buildSkillSections(pool, 'category', 'fire', false);
  assert.deepEqual(sections.map((s) => s.id), ['attack', 'status', 'defense', 'bloodline']);
  const byId = ids(sections);
  // 攻击节 = physical + magical 合并
  assert.deepEqual(byId.attack, [1, 2]);
  assert.deepEqual(byId.status, [3]);
  assert.deepEqual(byId.defense, [4]);
  // 血脉技能归血脉节，不重复出现在攻击节（尽管其 category=physical）
  assert.deepEqual(byId.bloodline, [5]);
  assert.ok(!byId.attack.includes(5));
});

test('category 未知值兜底归攻击节（normalizeCategory→physical 先例）', () => {
  const pool = [entry(1, 'level_up', { category: 'weird' as SkillEntry['category'] })];
  const sections = buildSkillSections(pool, 'category', null, false);
  assert.deepEqual(ids(sections).attack, [1]);
});

test('同一技能多途径习得：去重归首桶（基础→技能石→血脉），不重复出卡', () => {
  const pool = [
    // 技能1：基础+技能石双途径 → 归基础
    entry(1, 'level_up'),
    entry(1, 'skill_stone'),
    // 技能2：技能石+血脉双途径 → 归技能石
    entry(2, 'skill_stone'),
    entry(2, 'bloodline', { type: 'fire' }),
    // 技能3：仅血脉 → 归血脉
    entry(3, 'bloodline', { type: 'fire' }),
  ];
  const byId = ids(buildSkillSections(pool, 'learn_method', 'fire', false));
  assert.deepEqual(byId.base, [1]);
  assert.deepEqual(byId.stone, [2]);
  assert.deepEqual(byId.bloodline, [3]);
  // 全部视图 = 各节顺次拼接，同一技能只出现一次
  const all = buildSkillSections(pool, 'learn_method', 'fire', false).flatMap((s) => s.skills.map((k) => k.id));
  assert.deepEqual(all, [1, 2, 3]);
});

test('血脉节属性门禁：未匹配血脉属性且未放开全属性时不出现在任何节（旧语义）', () => {
  const pool = [entry(1, 'bloodline', { type: 'water' })];
  // bloodlineType=fire 与技能 type=water 不匹配
  const gated = buildSkillSections(pool, 'learn_method', 'fire', false);
  assert.deepEqual(ids(gated).bloodline, []);
  // 未选血脉（bloodlineType=null）同样门禁
  const noBloodline = buildSkillSections(pool, 'learn_method', null, false);
  assert.deepEqual(ids(noBloodline).bloodline, []);
  // showAllBloodlineSkills=true 放开门禁（TeamEdit 语义）
  const open = buildSkillSections(pool, 'learn_method', 'fire', true);
  assert.deepEqual(ids(open).bloodline, [1]);
  // 属性匹配时正常进入血脉节
  const matched = buildSkillSections(pool, 'learn_method', 'water', false);
  assert.deepEqual(ids(matched).bloodline, [1]);
});

test('category 模式血脉门禁同样生效（被挡技能不入类型节）', () => {
  const pool = [entry(1, 'bloodline', { type: 'water', category: 'physical' })];
  const gated = buildSkillSections(pool, 'category', 'fire', false);
  const byId = ids(gated);
  assert.deepEqual(byId.bloodline, []);
  assert.deepEqual(byId.attack, []);
});

test('空节保留返回（筛选标签需要），节顺序即全部视图渲染顺序', () => {
  const pool = [entry(1, 'level_up', { category: 'status' })];
  const learnSections = buildSkillSections(pool, 'learn_method', null, false);
  assert.equal(learnSections.length, 3);
  assert.deepEqual(learnSections.map((s) => s.skills.length), [1, 0, 0]);

  const categorySections = buildSkillSections(pool, 'category', null, false);
  assert.equal(categorySections.length, 4);
  assert.deepEqual(categorySections.map((s) => s.skills.length), [0, 1, 0, 0]);
  // labelKey 与节 id 对应（i18n key 约定）
  assert.deepEqual(categorySections.map((s) => s.labelKey), [
    'pet_build_edit_filter_attack',
    'pet_build_edit_filter_status',
    'pet_build_edit_filter_defense',
    'pet_build_edit_filter_bloodline',
  ]);
});
