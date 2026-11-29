/**
 * 对位分析「进化链去重」单测（2026-09-21）。
 *
 * 运行（Node 24 原生 TS 类型擦除，零依赖；--import 钩子补「无扩展名 / 工作区别名 / import.meta.env」）：
 *   node --import ./tests/ts-resolve-hook.mjs --test tests/matchup-chain-grouping.test.ts
 *
 * 背景（用户报告 2026-09-21）：图鉴详情 · 数据 tab 的「理想 / 实战」对位列表把最高阶与
 * 低阶物种**混排**。根因是 Web 目录的 `PetFamily` = 图鉴条目（单物种），链上各物种各自成条
 * （小草虫 99 / 草衣虫 100 / 花衣蝶 101 共享 `family_41`），而分析器按 `family.id`（条目 id）
 * 分组 ⇒ 一条链可能产出多行；且 `maxStage` 各条目各算 ⇒ 低阶物种在自己条目内恒为「最高阶」，
 * 择优退化为「同强度取首个」。用户 2026-07-24 已确认口径：**同一 familyId 只保留一个最优结果**。
 *
 * 覆盖：
 * - 单链只出行（三条链各自只出现一次；修复前 chain A 可产 3 行）
 * - 链代表 = 最高阶物种（同强度时最高阶优先）
 * - subject 自身所属整条链不参与（含同链其他物种）
 * - 首领形态不入对位候选；仅首领形态的条目回退全形态（不清空该链）
 * - 实战模式与理想模式的链级结论一致（两分析器同修）
 */
import { test } from 'node:test';
import { __setBattleWasmForTests } from '../src/wasm/battleCore';
import assert from 'node:assert/strict';

import type { PetFamily, PetFormEntry } from '../src/data/petCatalog.ts';
import type { SkillEntry } from '../src/data/skillCatalog.ts';
import type { TypeChart } from '../src/data/typeChartCatalog.ts';
import {
  analyzeAllMatchups,
  analyzeAllMatchupsWithBuilds,
  type MatchupSummary,
} from '../src/core/matchupAnalyzer.ts';

// ---------- 构造辅助 ----------

/** 默认种族值（六项均 > 0；同强度设计见各链路注释） */
const STATS = { hp: 100, attack: 100, magicAttack: 100, defense: 100, magicDefense: 100, speed: 100 };

/** 攻击技能（物攻 80 威力 / 能耗 3 —— 满足 attackSkillsOf 的全部过滤） */
const ATTACK_SKILL: SkillEntry = {
  id: 9001,
  gameSkillId: 9001,
  skillUid: null,
  name: '测试撞击',
  type: 'normal',
  category: 'physical',
  usage: 'active',
  costBase: 3,
  costTurnReduction: 0,
  power: 80,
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
  hasAdditionalEffects: false,
  counterType: 'none',
  counterDamageMultiplier: 1,
} as SkillEntry;

const SKILL_MAP = new Map<number, SkillEntry>([[ATTACK_SKILL.id, ATTACK_SKILL]]);

/** 克制表：空表 ⇒ 全部 1x（对位关系稳定为均势，测试只关注链级归并） */
const CHART: TypeChart = {};

/** 形态工厂（仅填必要字段，其余占位） */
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
    skills: [{ skillId: ATTACK_SKILL.id, learnMethod: 'level_up' }],
    hasBranchEvolution: false,
    leaderForms: [],
    leaderTraitName: null,
    ...overrides,
  };
}

/** 家族（图鉴条目）工厂——`familyId` = 进化链键（同链多条目共享） */
function makeFamily(id: number, chain: string, name: string, forms: PetFormEntry[]): PetFamily {
  return {
    id,
    name,
    familyId: chain,
    mainForm: forms[0],
    forms,
    formCount: forms.length,
    statTotal: forms.reduce((sum, f) => sum + f.baseStats.hp + f.baseStats.speed, 0),
  };
}

/** 单形态条目工厂（id = 图鉴编号 = 链上物种序号） */
function makeSpecies(id: number, chain: string, name: string, stage: number, formType = 'default'): PetFamily {
  return makeFamily(id, chain, name, [
    makeForm({
      formId: id * 10,
      pokedexNo: id,
      petName: name,
      formType,
      evolutionStage: stage,
      isPrimaryForm: formType === 'default',
    }),
  ]);
}

/** 结果三桶拍平（测试不关心分桶归属，只关心「哪条链出行 / 行的代表是谁」） */
function flatten(s: MatchupSummary) {
  return [...s.predators, ...s.preys, ...s.neutrals];
}

// ---------- 图鉴夹具 ----------

/** subject：独立链（family_10，单物种） */
const SUBJECT_CHAIN = 'family_10';
const subject = makeSpecies(10, SUBJECT_CHAIN, '我方精灵', 1);

/** chain A：三阶进化链（同强度三物种 ⇒ 修复前会产出 3 行混排） */
const chainA = [
  makeSpecies(20, 'family_20', '甲一阶', 1),
  makeSpecies(21, 'family_20', '甲二阶', 2),
  makeSpecies(22, 'family_20', '甲三阶', 3),
];

/** chain B：单物种 + 首领形态（首领不入候选，普通形态仍出行） */
const chainB = makeFamily(30, 'family_30', '乙族', [
  makeForm({ formId: 301, pokedexNo: 30, petName: '乙普通', formType: 'default', evolutionStage: 1 }),
  makeForm({ formId: 302, pokedexNo: 30, petName: '乙首领', formType: 'leader', evolutionStage: 2 }),
]);

/** chain C：**仅首领形态**的条目（异常数据 ⇒ 回退全形态，保证该链仍有代表） */
const chainC = [
  makeFamily(40, 'family_40', '丙族', [
    makeForm({ formId: 401, pokedexNo: 40, petName: '丙首领', formType: 'leader', evolutionStage: 1 }),
  ]),
];

const CATALOG: PetFamily[] = [...chainA, chainB, ...chainC, subject];
const SUBJECT_FORM = subject.mainForm;

/** 条目 id → 链键（断言「同链只出行一次」用） */
const CHAIN_OF_ENTRY = new Map(CATALOG.map((f) => [f.id, f.familyId]));

// ---------- 断言 ----------

/** 核心回归断言：每条链最多出现在结果里一次；subject 自身整链不出现 */
function assertChainDeduped(rows: ReturnType<typeof flatten>): void {
  const chains = rows.map((r) => CHAIN_OF_ENTRY.get(r.familyId));
  const dup = chains.filter((c, i) => chains.indexOf(c) !== i);
  assert.deepEqual(dup, [], `同链出现多行（混排）：${chains.join(', ')}`);
  assert.ok(!chains.includes(SUBJECT_CHAIN), 'subject 自身所属链不得参与对位');
}


// node 测试环境无真实 battle WASM：注入通用桩——伤害 = 技能威力（分组/代表
// 选取逻辑与数值无关，桩保证调用链可用）
__setBattleWasmForTests({
  battle_preview_damage_between: (snapJson: string) => {
    const snap = JSON.parse(snapJson) as {
      my: { pets: Array<{ skills: Array<{ name: string; power: number }> }> };
    };
    const pet = snap.my.pets[0];
    return JSON.stringify(
      (pet?.skills ?? []).map((s) => ({
        name: s.name, power: s.power, type: 'normal', category: 'physical',
        damage: s.power, hp_percent: 0, is_choice_skill: false,
      })),
    );
  },
});
test('理想模式：同链只出一行，且代表为最高阶物种', () => {
  const summary = analyzeAllMatchups(subject, SUBJECT_FORM, CATALOG, SKILL_MAP, CHART);
  const rows = flatten(summary);

  assertChainDeduped(rows);

  // 三条链各出一行（chain A 折叠 3→1、chain B 1、chain C 1）
  assert.equal(rows.length, 3, `应只出行 3 行（三条链各一），实际 ${rows.length}`);

  // chain A 的代表 = 最高阶物种（同强度时最高阶优先；修复前会取到条目序首个 = 一阶）
  const rowA = rows.find((r) => CHAIN_OF_ENTRY.get(r.familyId) === 'family_20');
  assert.ok(rowA, 'chain A 应有一行');
  assert.equal(rowA.familyId, 22);
  assert.equal(rowA.name, '甲三阶');
});

test('理想模式：首领形态不入候选，仅首领的条目回退全形态', () => {
  const summary = analyzeAllMatchups(subject, SUBJECT_FORM, CATALOG, SKILL_MAP, CHART);
  const rows = flatten(summary);

  const rowB = rows.find((r) => CHAIN_OF_ENTRY.get(r.familyId) === 'family_30');
  assert.ok(rowB, 'chain B 应有一行');
  assert.notEqual(rowB.attackerForm.formType, 'leader', '对位候选不得取首领形态');

  // chain C 只有首领形态：回退全形态（该链仍应有代表，而非整链消失）
  const rowC = rows.find((r) => CHAIN_OF_ENTRY.get(r.familyId) === 'family_40');
  assert.ok(rowC, '仅首领形态的条目应回退全形态参与对位');
  assert.equal(rowC.name, '丙首领');
});

test('理想/实战两分析器的链级结论一致（两处同修）', () => {
  const ideal = flatten(analyzeAllMatchups(subject, SUBJECT_FORM, CATALOG, SKILL_MAP));
  const real = flatten(
    analyzeAllMatchupsWithBuilds(subject, SUBJECT_FORM, CATALOG, SKILL_MAP, null, () => null),
  );

  assertChainDeduped(real);
  assert.deepEqual(
    real.map((r) => [CHAIN_OF_ENTRY.get(r.familyId), r.familyId]).sort(),
    ideal.map((r) => [CHAIN_OF_ENTRY.get(r.familyId), r.familyId]).sort(),
    '实战模式（敌方配置全 null）应与理想模式逐行同链同代表',
  );
});
