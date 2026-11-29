/**
 * 威胁/候选池「进化链收敛」单测（2026-10-06 Web/Windows 同步修复）。
 *
 * 运行（Node 24 原生 TS 类型擦除，零依赖；--import 钩子补「无扩展名 / 工作区别名 / import.meta.env」）：
 *   node --import ./tests/ts-resolve-hook.mjs --test tests/threat-pool-chain-final.test.ts
 *
 * 背景（用户口径 2026-09-30，Android 已落地 commit 77acb1f0；Web/Windows 本次同步）：
 * 「热门威胁」与反制候选池遍历全部图鉴条目（PetFamily = 单物种），同一进化链的低阶
 * 物种各自入池 ⇒ 少数链霸占 6 个威胁位；首领形态为战斗内临时进化不可携带，应排除。
 * 修复 = `chainFinalFamilies`：按链键分组，每链只留常驻最高阶（normalMaxStage 最大，
 * 并列取目录序在前者——与 Android poolByChain「严格大于才替换」一致）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { PetFamily, PetFormEntry } from '../src/data/petCatalog.ts';
import { chainFinalFamilies } from '../src/data/petCatalog.ts';

// ---------- 构造辅助（口径同 matchup-chain-grouping.test.ts） ----------

const STATS = { hp: 100, attack: 100, magicAttack: 100, defense: 100, magicDefense: 100, speed: 100 };

function makeForm(overrides: Partial<PetFormEntry> = {}): PetFormEntry {
  return {
    formId: 1,
    pokedexNo: 1,
    formUid: null,
    traitUid: null,
    gameBaseConfId: null,
    petName: '测试精灵',
    formName: '',
    formType: 'default',
    primaryType: 'normal',
    secondaryType: null,
    baseStats: { ...STATS },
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
    heightMin: null,
    heightMax: null,
    weightMin: null,
    weightMax: null,
    starValue: null,
    reviewPrice: null,
    trait: null,
    skills: [],
    hasBranchEvolution: false,
    leaderForms: [],
    leaderTraitName: null,
    ...overrides,
  };
}

/** 单物种条目工厂：normalMaxStage 显式注入（生产由 loadPetCatalog 预计算） */
function makeSpecies(
  id: number,
  chain: string,
  name: string,
  stage: number,
  formType = 'default',
): PetFamily {
  const form = makeForm({
    formId: id * 10,
    pokedexNo: id,
    petName: name,
    formType,
    evolutionStage: stage,
    isPrimaryForm: formType === 'default',
  });
  return {
    id,
    name,
    familyId: chain,
    mainForm: form,
    forms: [form],
    formCount: 1,
    statTotal: 600,
    normalMaxStage: stage,
  };
}

// ---------- 用例 ----------

test('三阶链只留常驻最高阶（低阶收敛，防少数链霸占威胁位）', () => {
  const families = [
    makeSpecies(20, 'family_20', '甲一阶', 1),
    makeSpecies(21, 'family_20', '甲二阶', 2),
    makeSpecies(22, 'family_20', '甲顶点', 3),
    makeSpecies(30, 'family_30', '乙顶点', 2),
  ];
  const out = chainFinalFamilies(families);
  assert.deepEqual(
    out.map((f) => f.name).sort(),
    ['乙顶点', '甲顶点'],
    `每链只留最高阶: ${out.map((f) => f.name).join(',')}`,
  );
});

test('首领形态条目排除（战斗内临时进化不可携带）', () => {
  const families = [
    makeSpecies(40, 'family_40', '乙一阶', 1),
    makeSpecies(41, 'family_40', '乙顶点', 2),
    // 同链首领化条目（stage 更高也不入池）
    makeSpecies(42, 'family_40', '乙首领化', 3, 'leader'),
    // mainForm 为首领形态的条目同样跳过
    makeSpecies(50, 'family_50', '丙首领化', 4, 'leader'),
    makeSpecies(51, 'family_50', '丙顶点', 2),
  ];
  const out = chainFinalFamilies(families);
  assert.deepEqual(
    out.map((f) => f.name),
    ['乙顶点', '丙顶点'],
    'leader 条目不入池',
  );
});

test('无链条目（familyId 空）各自保留，不折叠成一组', () => {
  const families = [
    makeSpecies(60, '', '散兵甲', 1),
    makeSpecies(61, '', '散兵乙', 1),
  ];
  const out = chainFinalFamilies(families);
  assert.equal(out.length, 2, '异常数据（无链键）退化为条目自身');
});

test('分支进化同阶并列取目录序在前者（对齐 Android 严格大于才替换）', () => {
  const families = [
    makeSpecies(70, 'family_70', '分支一', 2),
    makeSpecies(71, 'family_70', '分支二', 2),
  ];
  const out = chainFinalFamilies(families);
  assert.equal(out.length, 1, '同链并列只出一条');
  assert.equal(out[0].name, '分支一', '并列取目录序在前者');
});

test('normalMaxStage 缺失（旧缓存）退化为 1：同链只留首条目，不误删', () => {
  const a = makeSpecies(80, 'family_80', '退化甲', 3);
  const b = makeSpecies(81, 'family_80', '退化乙', 1);
  delete (a as Partial<PetFamily>).normalMaxStage;
  delete (b as Partial<PetFamily>).normalMaxStage;
  const out = chainFinalFamilies([a, b]);
  assert.equal(out.length, 1, '缺失时按并列处理（保留首条目）');
});
