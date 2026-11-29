/**
 * 全局搜索「显式条件」契约测试（ADR-382 · 2026-11-22）。
 *
 * 锁三件事：
 * 1. 默认**严格交集**：每个条件词都必须命中（不再 AND 全空自动回退 OR）。
 * 2. `loose: true` 时才是并集（任一命中）。
 * 3. 技能结果按 `name + description` 去重（30 组同名技能数据债的展示兜底）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/global-search-terms.test.ts
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { performGlobalSearchByTerms } from '../src/core/globalSearch.ts';
import { filterItemsAll, filterItemsAny, normalizeTermList } from '../src/core/search/searchCore.ts';
import type { PetFamily } from '../src/data/petCatalog.ts';
import type { SkillEntry } from '../src/data/skillCatalog.ts';

function makeForm(petName: string, primaryType: string, traitName: string, traitDesc: string) {
  return {
    formId: 1,
    pokedexNo: 1,
    formUid: null,
    traitUid: null,
    gameBaseConfId: null,
    petName,
    formName: '',
    formType: 'default',
    primaryType,
    secondaryType: null,
    baseStats: {},
    spriteUrl: null,
    shinySpriteUrl: null,
    iconUrl: null,
    bwikiLink: null,
    description: null,
    hasShiny: false,
    obtainable: null,
    isPrimaryForm: true,
    evolutionStage: 1,
    evolvesFromId: null,
    evolutionChain: [],
    skills: [],
    trait: { name: traitName, description: traitDesc, iconId: null, isEffectContainer: false, traitUid: '' },
  };
}

function makeFamily(id: number, name: string, primaryType: string, traitName: string, traitDesc: string): PetFamily {
  const form = makeForm(name, primaryType, traitName, traitDesc);
  return {
    id,
    name,
    familyId: `family_${id}`,
    mainForm: form,
    forms: [form],
    formCount: 1,
    statTotal: 0,
  } as unknown as PetFamily;
}

function makeSkill(id: number, name: string, description: string, type = 'fire'): SkillEntry {
  return { id, name, description, type, category: 'physical', power: null } as unknown as SkillEntry;
}

const families = [
  makeFamily(1, '甲兽', 'fire', '回合结束特性', '回合结束时回复能量。'),
  makeFamily(2, '乙兽', 'water', '能量特性', '回合结束获得能量。'),
  makeFamily(3, '丙兽', 'grass', '无关特性', '入场时提升防御。'),
];
const skills = [
  makeSkill(1, '技能甲', '回合结束时返场。'),
  makeSkill(2, '技能乙', '消耗能量造成伤害。'),
  makeSkill(3, '技能丙', '入场时提升攻击。'),
  makeSkill(6, '技能丁', '回合结束时消耗能量。'),
  // 同名同描述（数据债）——应去重
  makeSkill(4, '重启', '造成魔伤，回合结束时使敌方精灵返场。'),
  makeSkill(5, '重启', '造成魔伤，回合结束时使敌方精灵返场。'),
];

test('默认严格交集：两个条件词都必须命中', () => {
  const res = performGlobalSearchByTerms(['回合结束', '能量'], families, skills);
  assert.deepEqual(res.traits.map((t) => t.traitName).sort(), ['能量特性', '回合结束特性'].sort());
  // 只有「技能丁」同时含两个条件词；技能甲/乙各含一个，均被排除
  assert.deepEqual(res.skills.map((s) => s.name), ['技能丁']);
});

test('默认严格交集：条件词无交集时结果为空（不自动回退并集）', () => {
  const res = performGlobalSearchByTerms(['回合结束', '丙兽'], families, skills);
  assert.equal(res.pets.length, 0);
  assert.equal(res.traits.length, 0);
  assert.equal(res.skills.length, 0);
});

test('loose=true 才是并集（任一命中）', () => {
  const res = performGlobalSearchByTerms(['回合结束', '丙兽'], families, skills, { loose: true });
  assert.deepEqual(res.pets.map((p) => p.petName), ['丙兽']);
});

test('技能按 name + description 去重（保留首条）', () => {
  const res = performGlobalSearchByTerms(['重启'], families, skills);
  assert.equal(res.skills.length, 1);
  assert.equal(res.skills[0].name, '重启');
});

test('空条件词返回空结果（不误判为全量）', () => {
  const res = performGlobalSearchByTerms([], families, skills);
  assert.equal(res.pets.length + res.traits.length + res.skills.length, 0);
});

// ── ADR-382 扩展：技能图鉴「显式条件」过滤（严格交集 / 显式并集 / 分隔符拆分） ──

const LIST = [
  { name: '甲技', desc: '回合结束时返场。' },
  { name: '乙技', desc: '消耗能量造成伤害。' },
  { name: '丙技', desc: '回合结束时消耗能量。' },
];

test('filterItemsAll：默认严格交集（每个条件词都要命中）', () => {
  const hit = filterItemsAll(LIST, ['回合结束', '能量'], (s) => [s.name, s.desc]);
  assert.deepEqual(hit.map((s) => s.name), ['丙技']);
});

test('filterItemsAny：显式并集（任一命中），供「放宽」使用', () => {
  const hit = filterItemsAny(LIST, ['返场', '消耗能量'], (s) => [s.name, s.desc]);
  assert.deepEqual(hit.map((s) => s.name), ['甲技', '乙技', '丙技']);
});

test('normalizeTermList：一次输入含分隔符时拆成多条条件词（去重保序）', () => {
  assert.deepEqual(normalizeTermList(['虫蛊 振翅,虫蛊']), ['虫蛊', '振翅']);
  assert.deepEqual(normalizeTermList([]), []);
});

