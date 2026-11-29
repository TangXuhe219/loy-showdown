/**
 * PVE 回合观测构建语义单测（ADR-292 · 2026-11-06）。
 *
 * 覆盖（全部为「算错会静默污染推断结果」的方向性断言）：
 * - 本回合属性修正：我方攻击 +20% ⇒ 喂给引擎的面板攻击 ×1.2；
 * - 敌方防御 +25% ⇒ 观测伤害必须 **乘** 1.25 折回裸面板口径（伤害 ∝ 1/防御）；
 * - 敌方攻击 +20% ⇒ 野怪伤害必须 **除** 1.2 折回裸面板口径；
 * - **野怪面板系数已下线**（ADR-310/311）：除增减益折算外不得再乘/除任何常数；
 * - 「打掉敌方血量%」⇒ 自动反推剩余% 产生 wild_hp_percent（百分比口径优先）；
 * - 全局增益（骰子目录）与回合修正叠加。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildObservations,
  emptyRoundRow,
  DEFAULT_SIDE_BUFFS,
  type PveMyConfig,
  type PveRoundRow,
} from '../src/components/calculator/pve/pveModel.ts';
import type { SkillEntry } from '../src/data/skillCatalog.ts';

const SKILLS = new Map<number, SkillEntry>([
  [1, { id: 1, name: '热砂', type: 'ground', category: 'magical', power: 80 } as SkillEntry],
  [2, { id: 2, name: '潮涌', type: 'water', category: 'physical', power: 80 } as SkillEntry],
]);

const CONFIG: PveMyConfig = {
  familyId: 1,
  formIndex: 0,
  nature: null,
  ivs: {},
  level: 60,
  stage: 10,
  growth: 50,
  skills: [1, 2],
  sourceId: null,
  sourceLabel: null,
};

const STATS = { hp: 400, attack: 200, magicAttack: 210, defense: 180, magicDefense: 190, speed: 220 };

function build(rounds: PveRoundRow[]) {
  return buildObservations({
    config: CONFIG,
    stats: STATS,
    rounds,
    firstMover: 'unknown',
    myTypes: ['light'],
    wildTypes: ['fire'],
    skillMap: SKILLS,
    chart: null,
    ourBuffs: DEFAULT_SIDE_BUFFS,
    enemyBuffs: DEFAULT_SIDE_BUFFS,
  });
}

const round = (patch: Partial<PveRoundRow>): PveRoundRow => ({ ...emptyRoundRow(), ...patch });

test('我方攻击修正按百分比放大喂给引擎的面板攻击', () => {
  const base = build([round({ ourSkillId: 1, ourDamage: 100 })]);
  const boosted = build([round({ ourSkillId: 1, ourDamage: 100, ourStatPct: 20 })]);
  const baseObs = base.observations[0];
  const boostedObs = boosted.observations[0];
  assert.equal(baseObs.kind, 'our_skill_damage');
  assert.equal(boostedObs.kind, 'our_skill_damage');
  assert.equal(baseObs.our_offensive_stat, 210);
  assert.equal(boostedObs.our_offensive_stat, 252); // 210 × 1.2
});

test('敌方防御修正：观测伤害乘防御倍率折回裸面板口径', () => {
  const plain = build([round({ ourSkillId: 1, ourDamage: 100 })]);
  const guarded = build([round({ ourSkillId: 1, ourDamage: 100, enemyStatPct: 25 })]);
  assert.equal(plain.observations[0].observed_damage, 100);
  // 敌方防御 +25% 时实测伤害偏低 ⇒ 折回裸口径要放大
  assert.equal(guarded.observations[0].observed_damage, 125);
});

test('敌方攻击修正：野怪伤害除以其攻击倍率折回裸面板口径', () => {
  const plain = build([round({ wildSkillId: 2, wildDamage: 120 })]);
  const buffed = build([round({ wildSkillId: 2, wildDamage: 120, enemyStatPct: 20 })]);
  assert.equal(plain.observations[0].observed_damage, 120);
  assert.equal(buffed.observations[0].observed_damage, 100);
});

test('我方防御修正放大我方受击观测的面板防御', () => {
  const plain = build([round({ wildSkillId: 2, wildDamage: 120 })]);
  const buffed = build([round({ wildSkillId: 2, wildDamage: 120, ourStatPct: 20 })]);
  assert.equal(plain.observations[0].our_defensive_stat, 180);
  assert.equal(buffed.observations[0].our_defensive_stat, 216); // 180 × 1.2
});

test('打掉血量% 自动反推剩余% 并产生 HP 百分比观测', () => {
  const bundle = build([
    round({ ourSkillId: 1, ourDamage: 100, ourDamagePct: 30 }),
    round({ ourSkillId: 1, ourDamage: 50, ourDamagePct: 20 }),
  ]);
  const hp = bundle.observations.filter((o) => o.kind === 'wild_hp_percent');
  assert.equal(hp.length, 2);
  assert.deepEqual(hp[0], { kind: 'wild_hp_percent', our_damage_cumulative: 100, remaining_percent: 70 });
  assert.deepEqual(hp[1], { kind: 'wild_hp_percent', our_damage_cumulative: 150, remaining_percent: 50 });
});

test('未填打掉% 时回退手填剩余%，两者都填时百分比口径优先', () => {
  const manual = build([round({ ourSkillId: 1, ourDamage: 100, remainingPercent: 88 })]);
  assert.deepEqual(
    manual.observations.find((o) => o.kind === 'wild_hp_percent'),
    { kind: 'wild_hp_percent', our_damage_cumulative: 100, remaining_percent: 88 },
  );
  const both = build([round({ ourSkillId: 1, ourDamage: 100, ourDamagePct: 25, remainingPercent: 60 })]);
  assert.deepEqual(
    both.observations.find((o) => o.kind === 'wild_hp_percent'),
    { kind: 'wild_hp_percent', our_damage_cumulative: 100, remaining_percent: 75 },
  );
});

test('全局增益（骰子固守）与回合修正在同一观测上叠加', () => {
  const bundle = buildObservations({
    config: CONFIG,
    stats: STATS,
    rounds: [round({ ourSkillId: 1, ourDamage: 100, enemyStatPct: 20 })],
    firstMover: 'unknown',
    myTypes: ['light'],
    wildTypes: ['fire'],
    skillMap: SKILLS,
    chart: null,
    ourBuffs: DEFAULT_SIDE_BUFFS,
    enemyBuffs: { effectIds: ['dice_guard'], coeffMode: 'chart' }, // 敌方物防魔防 +25%
  });
  // 敌方魔防 +25%（全局）× 本回合敌方 +20% ⇒ 折回系数 1.25 × 1.2 = 1.5
  assert.equal(bundle.observations[0].observed_damage, 150);
});

test('勾「有状态/攻防变化」的回合不产伤害观测，但血量%仍采用', () => {
  const bundle = build([
    round({ ourSkillId: 1, ourDamage: 100, ourDamagePct: 10, hasStatus: true }),
  ]);
  assert.equal(bundle.observations.filter((o) => o.kind === 'our_skill_damage').length, 0);
  assert.equal(bundle.observations.filter((o) => o.kind === 'wild_hp_percent').length, 1);
});
