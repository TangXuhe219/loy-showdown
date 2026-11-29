/**
 * 队伍检查 5 卡 view model 测试（ADR-380）。
 * ✅ 符合 L2-004（纯函数，不依赖 DOM / WASM 运行时）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildTeamCheckCards,
  costBins,
  incompleteSkillSlots,
  skillCheckTone,
  threatCheckTone,
  typeCheckTone,
} from '../src/core/teamCheckViewModel';
import type { Team, TeamSlot } from '../src/data/teamStore';
import type { SkillEntry } from '../src/data/skillCatalog';
import type { LineupAnalysis } from '../src/wasm/lineupAnalysis';

function slot(id: string, skillIds: number[], pet = true): TeamSlot {
  return {
    slotId: id,
    slotType: 'normal',
    pet: pet
      ? {
          familyId: 1,
          name: id,
          iconUrl: null,
          nature: null,
          skills: skillIds,
        }
      : null,
  };
}

const team: Team = {
  id: 't1',
  name: 'test',
  slots: [slot('s1', [1, 2, 3, 4]), slot('s2', [5, 6, 7, 8]), slot('s3', [9, 10, 11])],
  magicId: 104002,
  tags: [],
  description: '',
  updatedAt: 0,
};

const skills = new Map<number, SkillEntry>(
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((id) => [
    id,
    { id, costBase: id % 4 === 0 ? 4 : 2 } as SkillEntry,
  ]),
);

function fakeAnalysis(overrides: Partial<LineupAnalysis> = {}): LineupAnalysis {
  return {
    version: 1,
    engine_rev: 'test',
    analysis_id: 'a',
    source: 'test',
    degraded: false,
    summary: {
      archetype: { primary: { key: 'balanced', label: '平衡队', score: 1, confidence: 1, evidence: [] } },
      headline: '',
      win_conditions: [],
      biggest_risk: '普通系缺稳定解',
    },
    profile: {
      attack_direction: { physical: 3, magical: 2, mixed: 1, none: 0 },
      speed_band: { min: 0, median: 0, max: 0, p50: 0, p75: 0, p90: 0, p95: 0 },
      coverage: {
        super_effective_types: Array.from({ length: 14 }, (_, i) => `t${i}`),
        uncovered_types: ['normal', 'electric', 'poison', 'phantom'],
        resisted_types: [],
      },
      bulk: { physical: 0, magical: 0 },
      functions: {},
      energy: {
        avg_cost: 2.75,
        high_cost_count: 2,
        zero_cost_pets: 0,
        energy_recovery_pets: 0,
        counter_skills: 0,
        cost_curve: [],
        checks: [],
      },
    },
    packages: [],
    playbooks: [],
    pets: [],
    speed: {
      env_percentiles: [],
      rows: [
        { side: 'team', slot: 0, pet: '火神', speed: 236, known: true },
        { side: 'team', slot: 1, pet: '鸭吉吉', speed: 214, known: true },
        { side: 'team', slot: 2, pet: '喵喵', known: false },
      ],
      key_relations: [],
      order_mode: 'normal',
      notes: [],
    },
    threats: [
      { threat: '水泡壳', threat_types: ['water'], weight: 1, answers: [{ slot: 0, pet: '喵喵', skill: '叶绿光束', kills_in: 2, survives_hits: 2, assessment: '稳定解' }] },
      { threat: '火神', threat_types: ['fire'], weight: 1, answers: [{ slot: 1, pet: '波波拉', skill: '水炮', kills_in: 2, survives_hits: 3, assessment: '稳定解' }] },
      { threat: '鸭吉吉', threat_types: ['normal'], weight: 1, answers: [] },
    ],
    plan: {} as LineupAnalysis['plan'],
    optimizations: [],
    projection: {} as LineupAnalysis['projection'],
    rule_modifiers: [],
    data_quality: { missing: [], inferred: [], approximations: [], unsupported: [] },
    basis: '',
    ...overrides,
  } as LineupAnalysis;
}

test('属性卡：无法 2x 克制的系 = 18 - super；4 个 → warn', () => {
  const cards = buildTeamCheckCards({ analysis: fakeAnalysis(), status: 'ready', team, skillMap: skills });
  const type = cards.find((c) => c.key === 'type')!;
  assert.equal(type.status, 'ready');
  assert.equal(type.superCount, 14);
  assert.equal(type.uncoveredCount, 4);
  assert.equal(type.tone, 'warn');
  assert.equal(typeCheckTone(18), 'ok');
  assert.equal(typeCheckTone(9), 'bad');
});

test('速度卡：取队内最快；未知性格/个体时用 min~max 区间', () => {
  const cards = buildTeamCheckCards({ analysis: fakeAnalysis(), status: 'ready', team, skillMap: skills });
  const speed = cards.find((c) => c.key === 'speed')!;
  assert.equal(speed.fastest?.pet, '火神');
  assert.equal(speed.fastest?.speed, 236);
  assert.equal(speed.status, 'ready');

  const range = buildTeamCheckCards({
    analysis: fakeAnalysis({
      speed: {
        env_percentiles: [],
        rows: [
          { side: 'team', slot: 0, pet: '火神', speed_min: 210, speed_max: 240, known: false },
          { side: 'team', slot: 1, pet: '鸭吉吉', speed_min: 190, speed_max: 220, known: false },
        ],
        key_relations: [],
        order_mode: 'normal',
        notes: [],
      },
    }),
    status: 'ready',
    team,
    skillMap: skills,
  });
  const ranged = range.find((c) => c.key === 'speed')!;
  assert.equal(ranged.fastest?.pet, '火神');
  assert.equal(ranged.fastest?.speed, undefined);
  assert.equal(ranged.fastest?.speedMax, 240);
  assert.equal(ranged.status, 'ready');

  const noSpeed = buildTeamCheckCards({
    analysis: fakeAnalysis({ speed: { env_percentiles: [], rows: [], key_relations: [], order_mode: 'normal', notes: [] } }),
    status: 'ready',
    team,
    skillMap: skills,
  });
  assert.equal(noSpeed.find((c) => c.key === 'speed')!.status, 'empty');
});

test('技能卡：平均能耗 + 未配满槽位；有未配满至少 warn', () => {
  const incomplete = incompleteSkillSlots(team, skills);
  assert.deepEqual(incomplete, [2]);
  assert.equal(skillCheckTone(2.75, 0), 'ok');
  assert.equal(skillCheckTone(2.75, 1), 'warn');
  assert.equal(skillCheckTone(3.8, 1), 'bad');
  const skill = buildTeamCheckCards({ analysis: fakeAnalysis(), status: 'ready', team, skillMap: skills }).find((c) => c.key === 'skill')!;
  assert.equal(skill.avgCost, 2.75);
  assert.equal(skill.highCostCount, 2);
  assert.deepEqual(skill.incompleteSlots, [2]);
  assert.equal(skill.tone, 'warn');
});

test('技能 id 不在目录也计入待检查', () => {
  const t2: Team = { ...team, slots: [slot('s1', [1, 2, 3, 999])] };
  assert.deepEqual(incompleteSkillSlots(t2, skills), [0]);
});

test('威胁卡：2/3 稳定解 → warn；无池 → neutral + empty', () => {
  assert.equal(threatCheckTone(3, 3), 'ok');
  assert.equal(threatCheckTone(3, 2), 'warn');
  assert.equal(threatCheckTone(3, 1), 'bad');
  assert.equal(threatCheckTone(0, 0), 'neutral');
  const cards = buildTeamCheckCards({ analysis: fakeAnalysis(), status: 'ready', team, skillMap: skills });
  const threat = cards.find((c) => c.key === 'threat')!;
  assert.equal(threat.threatAnswered, 2);
  assert.equal(threat.threatTotal, 3);
  assert.equal(threat.tone, 'warn');

  const noPool = buildTeamCheckCards({ analysis: fakeAnalysis({ threats: [] }), status: 'ready', team, skillMap: skills });
  assert.equal(noPool.find((c) => c.key === 'threat')!.status, 'empty');
});

test('打法卡：archetype + risk；无 archetype → empty', () => {
  const cards = buildTeamCheckCards({ analysis: fakeAnalysis(), status: 'ready', team, skillMap: skills });
  const tactic = cards.find((c) => c.key === 'tactic')!;
  assert.equal(tactic.archetype, '平衡队');
  assert.equal(tactic.risk, '普通系缺稳定解');

  const empty = buildTeamCheckCards({
    analysis: fakeAnalysis({ summary: { archetype: { primary: { key: '', label: '', score: 0, confidence: 0, evidence: [] } }, headline: '', win_conditions: [], biggest_risk: undefined } }),
    status: 'ready',
    team,
    skillMap: skills,
  });
  assert.equal(empty.find((c) => c.key === 'tactic')!.status, 'empty');
});

test('引擎未就绪 → 5 张中性卡，状态透传', () => {
  const loading = buildTeamCheckCards({ analysis: null, status: 'loading', team, skillMap: skills });
  assert.equal(loading.length, 5);
  assert.ok(loading.every((c) => c.status === 'loading' && c.tone === 'neutral'));
  const error = buildTeamCheckCards({ analysis: null, status: 'error', team, skillMap: skills });
  assert.ok(error.every((c) => c.status === 'error'));
});

test('费用分布：0..7 计数，总和 = 已装备且目录存在的技能数', () => {
  const bins = costBins(team, skills);
  assert.equal(bins.length, 8);
  // 11 个技能：4 费 2 个（id 4/8），其余 9 个 2 费
  assert.equal(bins[4], 2);
  assert.equal(bins[2], 9);
  assert.equal(bins.reduce((a, b) => a + b, 0), 11);
});
