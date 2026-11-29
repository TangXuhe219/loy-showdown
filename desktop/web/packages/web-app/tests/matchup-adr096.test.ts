/**
 * ADR-096 对位语义与缓存单测（2026-10-11）。
 *
 * 运行（Node 24 原生 TS 类型擦除）：
 *   node --import ./tests/ts-resolve-hook.mjs --test tests/matchup-adr096.test.ts
 *
 * 覆盖（用户 2026-10-11 三项语义裁定）：
 * ① 实战模拟 HP 镜像修正：applySimulationToResult 以真实我方 HP 判定——
 *    「换入吃对方最高伤害技能被一击带走（承伤 ≥100%）」不得再判 counter（修正前
 *    参考端把敌方 HP 当我方 HP 用，承伤判定整体镜像）；三个百分比分母归位。
 * ② 升级后重分桶：reflowMatchupSummary 把徽章已变的行送回正确的桶（优势列表不得
 *    挂着 Countered 徽章）。
 * ③ 排序 tie-break：确1档内对敌伤害无区分度（用户裁定「只要能确1，200% 与 100%
 *    等价」）→ 同关系同击杀发数档内按**承受伤害% 升序**（换入被打得越少越前），
 *    familyId 尾键保证确定性。
 * ④ 结果缓存：内容指纹稳定（键序无关）+ 内存层命中不重算（改 WASM 桩伤害值后
 *    仍返回旧结果 = 未重算）+ 指纹变化（形态变）不命中。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { __setBattleWasmForTests } from '../src/wasm/battleCore';

import type { PetFamily, PetFormEntry } from '../src/data/petCatalog.ts';
import type { SkillEntry } from '../src/data/skillCatalog.ts';
import {
  applySimulationToResult,
  reflowMatchupSummary,
  type MatchupResult,
  type MatchupSimulationPair,
  type MatchupSummary,
} from '../src/core/matchupAnalyzer.ts';
import {
  contentFingerprint,
  loadMatchupCache,
  storeMatchupCache,
  getIdealMatchupSummary,
} from '../src/core/matchupCache.ts';

// ---------- 构造辅助 ----------

const STATS = { hp: 100, attack: 100, magicAttack: 100, defense: 100, magicDefense: 100, speed: 100 };

const ATTACK_SKILL: SkillEntry = {
  id: 9001,
  name: '测试撞击',
  type: 'normal',
  category: 'physical',
  costBase: 3,
  power: 80,
  priority: 0,
} as unknown as SkillEntry;

const SKILL_MAP = new Map<number, SkillEntry>([[ATTACK_SKILL.id, ATTACK_SKILL]]);

function makeForm(overrides: Partial<PetFormEntry> = {}): PetFormEntry {
  return {
    formId: 1,
    pokedexNo: 1,
    petName: '占位精灵',
    formName: '',
    formType: 'default',
    primaryType: 'normal',
    secondaryType: null,
    baseStats: { ...STATS },
    evolutionStage: 1,
    isPrimaryForm: true,
    skills: [{ skillId: ATTACK_SKILL.id, learnMethod: 'level_up' }],
    ...overrides,
  } as PetFormEntry;
}

function makeFamily(id: number, chain: string, name: string, forms: PetFormEntry[]): PetFamily {
  return { id, name, familyId: chain, mainForm: forms[0], forms, formCount: forms.length } as PetFamily;
}

/** 完整对位行工厂（排序/分桶测试用；数值字段显式给定） */
function makeRow(overrides: Partial<MatchupResult> & { familyId: number }): MatchupResult {
  return {
    relationship: 'counter',
    name: `对手${overrides.familyId}`,
    familyName: `对手族${overrides.familyId}`,
    attackerForm: makeForm({ formId: overrides.familyId * 10, petName: `对手${overrides.familyId}` }),
    defenderBestSkillName: '我方技',
    defenderToAttackerDamage: 100,
    defenderToAttackerDamagePercent: 100,
    defenderKoHits: 1,
    attackerBestSkillName: '敌方技',
    attackerToDefenderDamage: 30,
    attackerToDefenderDamagePercent: 30,
    attackerKoHits: 4,
    defenderSpeed: 200,
    attackerSpeed: 100,
    defenderIsFaster: true,
    defenderHpAfterSwitchIn: 70,
    defenderHpPercentAfterSwitchIn: 70,
    ...overrides,
  };
}

/** 模拟双向结果工厂 */
function makePair(
  myToEnemy: { damage: number; hitCount: number; defenderHp: number; koHits: number | null },
  enemyToMe: { damage: number; hitCount: number; defenderHp: number; koHits: number | null },
): MatchupSimulationPair {
  return { myToEnemy, enemyToMe };
}

// node 测试环境无真实 battle WASM / localStorage：桩伤害经全局变量可篡改（缓存「不重算」断言用）
let stubDamage = 80;
__setBattleWasmForTests({
  battle_preview_damage_between: (snapJson: string) => {
    const snap = JSON.parse(snapJson) as { my: { pets: Array<{ skills: Array<{ name: string }> }> } };
    const pet = snap.my.pets[0];
    return JSON.stringify(
      (pet?.skills ?? []).map((s) => ({
        name: s.name, power: 0, type: 'normal', category: 'physical',
        damage: stubDamage, hp_percent: 0, is_choice_skill: false,
      })),
    );
  },
});

// ---------- ① 镜像修正 ----------

test('镜像修正：换入被一击带走（承伤 ≥100%）不得判 counter', () => {
  // 场景：敌方 HP=1000、我方 HP=100（我方更脆）；敌方对我每回合 120 ≥ 我方 HP；
  // 我方对敌每回合 250（需 4 发）。修正前参考端把敌方 HP(1000) 当我方 HP 用：
  // 1000-120=880 安全且 250*4≥1000 满足先手 2HKO 档 ⇒ 误判 counter。
  const original = makeRow({ familyId: 90, relationship: 'counter', defenderIsFaster: true });
  const pair = makePair(
    { damage: 500, hitCount: 2, defenderHp: 1000, koHits: 4 }, // 我→敌：敌方 HP=1000
    { damage: 120, hitCount: 1, defenderHp: 100, koHits: 1 }, // 敌→我：我方 HP=100，一击带走
  );
  const r = applySimulationToResult(original, pair);

  assert.notEqual(r.relationship, 'counter', '我方换入被一击带走，不得判 counter');
  assert.equal(r.relationship, 'counteredBy', '敌方确1我方 ⇒ 应判 counteredBy');
});

test('镜像修正：三个百分比分母归位（我方伤害%/敌方HP，敌方伤害%/我方HP）', () => {
  const original = makeRow({ familyId: 91, relationship: 'neutral' });
  // 我→敌：累计 300 / 3 回合 = 100/回合；敌方 HP=800
  // 敌→我：累计 200 / 2 回合 = 100/回合；我方 HP=400
  const pair = makePair(
    { damage: 300, hitCount: 3, defenderHp: 800, koHits: 8 },
    { damage: 200, hitCount: 2, defenderHp: 400, koHits: 4 },
  );
  const r = applySimulationToResult(original, pair);

  assert.equal(r.defenderToAttackerDamagePercent.toFixed(1), (100 / 800 * 100).toFixed(1), '我方伤害% 应除敌方 HP');
  assert.equal(r.attackerToDefenderDamagePercent.toFixed(1), (100 / 400 * 100).toFixed(1), '敌方伤害% 应除我方 HP');
  assert.equal(r.defenderHpPercentAfterSwitchIn.toFixed(1), (300 / 400 * 100).toFixed(1), '换入后 HP% 应基于我方 HP');
  assert.equal(r.defenderHpAfterSwitchIn, 300, '换入后 HP = 我方 HP - 敌方每回合伤害');
});

test('镜像修正：正常换入存活场景仍可判 counter（守卫不误伤）', () => {
  // 我方 HP=400，敌方每回合 100（换入后 300 = 75% 存活）；我方先手且 2 发击杀敌方(HP 200)
  const original = makeRow({ familyId: 92, relationship: 'counter', defenderIsFaster: true });
  const pair = makePair(
    { damage: 200, hitCount: 1, defenderHp: 200, koHits: 1 },
    { damage: 100, hitCount: 1, defenderHp: 400, koHits: 4 },
  );
  const r = applySimulationToResult(original, pair);
  assert.equal(r.relationship, 'counter', '先手确2 + 换入后 75% 血 ⇒ counter');
  assert.equal(r.defenderHpPercentAfterSwitchIn.toFixed(1), '75.0');
});

// ---------- ② 升级后重分桶 ----------

test('reflow：徽章已变的行送回正确的桶（优势列表不挂 Countered 徽章）', () => {
  const preyStill = makeRow({ familyId: 1, relationship: 'counter' });
  const preyFallen = makeRow({ familyId: 2, relationship: 'counteredBy' }); // 升级后掉档
  const predatorFallen = makeRow({ familyId: 3, relationship: 'check' }); // 升级后反而成优势
  const neutralRow = makeRow({ familyId: 4, relationship: 'neutral' });

  const reflowed = reflowMatchupSummary({
    predators: [predatorFallen, neutralRow],
    preys: [preyStill, preyFallen],
    neutrals: [],
  });

  assert.ok(reflowed.preys.some((r) => r.familyId === 3), '升级后变 check 的行应进优势桶');
  assert.ok(reflowed.predators.some((r) => r.familyId === 2), '升级后变 counteredBy 的行应进劣势桶');
  assert.ok(reflowed.neutrals.some((r) => r.familyId === 4), 'neutral 行入均势桶');
  assert.ok(reflowed.preys.every((r) => r.relationship === 'counter' || r.relationship === 'check'), '优势桶内不得残留 Countered/Checked 徽章');
});

// ---------- ③ 排序 tie-break ----------

test('排序：确1档内按承受伤害% 升序（被打得越少越前）', () => {
  const rows: MatchupResult[] = [
    makeRow({ familyId: 11, relationship: 'counter', defenderKoHits: 1, attackerToDefenderDamagePercent: 50 }),
    makeRow({ familyId: 12, relationship: 'counter', defenderKoHits: 1, attackerToDefenderDamagePercent: 30 }),
    makeRow({ familyId: 13, relationship: 'counter', defenderKoHits: 1, attackerToDefenderDamagePercent: 40 }),
  ];
  const reflowed = reflowMatchupSummary({ predators: [], preys: rows, neutrals: [] });
  assert.deepEqual(reflowed.preys.map((r) => r.familyId), [12, 13, 11], '同确1档内承伤 30% < 40% < 50%');
});

test('排序：击杀发数档位优先于承伤（确1永远先于确2）', () => {
  const rows: MatchupResult[] = [
    makeRow({ familyId: 21, relationship: 'counter', defenderKoHits: 2, attackerToDefenderDamagePercent: 5 }),
    makeRow({ familyId: 22, relationship: 'counter', defenderKoHits: 1, attackerToDefenderDamagePercent: 90 }),
  ];
  const reflowed = reflowMatchupSummary({ predators: [], preys: rows, neutrals: [] });
  assert.deepEqual(reflowed.preys.map((r) => r.familyId), [22, 21], '确1(22) 先于确2(21)，对敌伤害 200% 与 100% 等价（档位内才比承伤）');
});

test('排序：counter 优先于 check；劣势列表 counteredBy 优先', () => {
  const rows: MatchupResult[] = [
    makeRow({ familyId: 31, relationship: 'check', defenderKoHits: 1 }),
    makeRow({ familyId: 32, relationship: 'counter', defenderKoHits: 3 }),
  ];
  const reflowed = reflowMatchupSummary({ predators: [], preys: rows, neutrals: [] });
  assert.equal(reflowed.preys[0].familyId, 32, 'counter 档优先于 check 档（先于比发数）');

  const preds: MatchupResult[] = [
    makeRow({ familyId: 41, relationship: 'checkedBy', attackerKoHits: 1 }),
    makeRow({ familyId: 42, relationship: 'counteredBy', attackerKoHits: 3 }),
  ];
  const reflowed2 = reflowMatchupSummary({ predators: preds, preys: [], neutrals: [] });
  assert.equal(reflowed2.predators[0].familyId, 42, 'counteredBy 档优先于 checkedBy 档');
});

// ---------- ④ 缓存 ----------

test('指纹：内容相同键序不同 ⇒ 同指纹；内容变 ⇒ 异指纹', () => {
  const a = { b: 2, a: 1, list: [{ y: 2, x: 1 }] };
  const b = { a: 1, b: 2, list: [{ x: 1, y: 2 }] };
  const c = { a: 1, b: 3, list: [{ x: 1, y: 2 }] };
  assert.equal(contentFingerprint(a), contentFingerprint(b), '键序无关');
  assert.notEqual(contentFingerprint(a), contentFingerprint(c), '内容变化必须改变指纹');
});

test('缓存：内存层命中不重算（改 WASM 桩伤害仍返回旧结果）', async () => {
  const subject = makeFamily(60, 'family_60', '缓存主体', [makeForm({ formId: 6001, petName: '缓存主体' })]);
  const enemy = makeFamily(61, 'family_61', '缓存对手', [makeForm({ formId: 6101, petName: '缓存对手' })]);
  const catalog = [subject, enemy];
  const firstRowOf = (s: MatchupSummary) => [...s.predators, ...s.preys, ...s.neutrals][0];

  stubDamage = 80;
  const first = await getIdealMatchupSummary(subject, subject.mainForm, catalog, SKILL_MAP);
  assert.equal(firstRowOf(first).defenderToAttackerDamage, 80, '桩伤害 80 应反映在首次计算结果');

  stubDamage = 999; // 若重算，伤害会变 999
  const second = await getIdealMatchupSummary(subject, subject.mainForm, catalog, SKILL_MAP);
  assert.equal(firstRowOf(second).defenderToAttackerDamage, 80, '命中缓存 ⇒ 未重算（桩篡改不影响结果）');
});

test('缓存：指纹变化（形态变）不命中；store/load 内存往返保形', async () => {
  const fa = makeForm({ formId: 7001, petName: '形态甲' });
  const fb = makeForm({ formId: 7002, petName: '形态乙' });
  const familyA = makeFamily(70, 'family_70', '甲', [fa]);
  const familyB = makeFamily(71, 'family_71', '乙', [fb]);
  const catalog = [familyA, familyB];

  const summary: MatchupSummary = {
    predators: [makeRow({ familyId: 71, relationship: 'counteredBy' })],
    preys: [makeRow({ familyId: 72, relationship: 'counter' })],
    neutrals: [],
  };
  await storeMatchupCache({ formId: fa.formId, mode: 'ideal' }, summary);

  const hit = await loadMatchupCache({ formId: fa.formId, mode: 'ideal' }, catalog);
  assert.ok(hit, '同指纹应命中');
  assert.equal(hit.predators[0].familyId, 71, '命中结果保形');

  const miss = await loadMatchupCache({ formId: fb.formId, mode: 'ideal' }, catalog);
  assert.equal(miss, null, '不同形态（指纹变）不得命中');

  const missReal = await loadMatchupCache({ formId: fa.formId, mode: 'real', subjectBuildFingerprint: 's1', enemyBuildsFingerprint: 'e1' }, catalog);
  assert.equal(missReal, null, '模式/配置指纹不同不得命中');
});
