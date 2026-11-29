/**
 * 全局搜索「属性中文名」契约测试（ADR-430 · 2026-11-29）。
 *
 * 锁四件事：
 * 1. 不注入 `typeNamesOf` 时维持原行为（只比英文键）——保障纯函数无数据依赖；
 * 2. 注入后中文属性名（水）与「水系」都能命中该属性的家族；
 * 3. 副属性同样参与匹配；
 * 4. 属性命中时 matchedFormIndex 锁主形态（不误走「按形态名找」的回落）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/global-search-type-names.test.ts
 *
 * ✅ 符合 L2-004（纯函数可独立单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { performGlobalSearchByTerms } from '../src/core/globalSearch.ts';
import { buildTypeSearchAliases } from '../src/data/typeSearchAliases.ts';
import type { PetFamily } from '../src/data/petCatalog.ts';
import type { SkillEntry } from '../src/data/skillCatalog.ts';

function makeForm(petName: string, primaryType: string, secondaryType: string | null = null) {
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
    secondaryType,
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
    trait: null,
  };
}

function makeFamily(id: number, name: string, primaryType: string, secondaryType: string | null = null): PetFamily {
  const form = makeForm(name, primaryType, secondaryType);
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

const skills: SkillEntry[] = [];

// 名字不含「水」字的水系家族——中文属性名若未参与匹配就搜不到
const families = [
  makeFamily(1, '波波拉', 'water'),
  makeFamily(2, '喷火兽', 'fire'),
  makeFamily(3, '双属兽', 'fire', 'water'),
];

const typeAliases = buildTypeSearchAliases([
  { name_en: 'normal', name_zh: '普通' },
  { name_en: 'water', name_zh: '水' },
  { name_en: 'fire', name_zh: '火' },
]);

const withTypes = { typeNamesOf: (type: string) => typeAliases[type] ?? [] };

test('不注入 typeNamesOf：维持原行为，中文属性名不命中', () => {
  const res = performGlobalSearchByTerms(['水'], families, skills);
  assert.deepEqual(res.pets.map((p) => p.petName), []);
});

test('注入 typeNamesOf：中文属性名命中该属性家族（名字不含「水」也算）', () => {
  const res = performGlobalSearchByTerms(['水'], families, skills, withTypes);
  // 主属性水系（波波拉）+ 副属性水系（双属兽）
  assert.deepEqual(res.pets.map((p) => p.petName).sort(), ['双属兽', '波波拉'].sort());
});

test('「水系」口语别名同样命中', () => {
  const res = performGlobalSearchByTerms(['水系'], families, skills, withTypes);
  assert.deepEqual(res.pets.map((p) => p.petName).sort(), ['双属兽', '波波拉'].sort());
});

test('英文属性键仍可命中（中英双通道，不回归旧口径）', () => {
  const res = performGlobalSearchByTerms(['water'], families, skills, withTypes);
  assert.deepEqual(res.pets.map((p) => p.petName).sort(), ['双属兽', '波波拉'].sort());
});

test('属性命中时 matchedFormIndex 锁主形态（forms[0] 非主形态时也不漂移）', () => {
  const family = families[0] as unknown as PetFamily;
  const leader = { ...family.forms[0], formId: 9, formType: 'leader', formName: '首领形态', isPrimaryForm: false };
  const tricky = { ...family, forms: [leader, family.forms[0]] } as unknown as PetFamily;
  const res = performGlobalSearchByTerms(['水'], [tricky], skills, withTypes);
  assert.equal(res.pets.length, 1);
  assert.equal(res.pets[0].matchedFormIndex, 1);
  assert.equal(res.pets[0].petName, '波波拉');
});
