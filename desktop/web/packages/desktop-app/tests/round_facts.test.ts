/**
 * ADR-359 逐回合语料构建器守卫（round_facts/v1）。
 *
 * 关键纪律：未知 = null + source:none；动作行深拷贝（原文会被 correctRoundAction 就地改写）；
 * 能量/等级带 lastUpdatedRound（避免把「上回合观测值」当本回合真值）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRoundFacts, buildSettleFacts, summarizeRoundFacts } from '../src/lib/roundFacts.ts';
import type { PerformParityCounters } from '../src/lib/auditCompare.ts';

const parity: PerformParityCounters = {
  rawEt1: 4, keyEt1: 4, logicalEt1: 3, csRows: 3,
  dropCatalogsNotReady: 0, dropBatchException: 0, dropRetryPendingAtEnd: 0,
  dropRetryBudgetExceeded: 0, dropRetryQueueOverflow: 0, dropActionSeen: 0,
  et1NullSkill: 0, dedupSeenKey: 0, dedupReplayWindow: 1, tailFlushLoss: 0, pendingRetry: 0,
};

function baseInput() {
  return {
    ledgerId: 'ledger_test_1',
    battleId: null,
    round: 7,
    protoTurn: 7,
    engineTurn: 7,
    reason: 'bothActed',
    closedAtMs: 1760000000000,
    hp: { my: { 迪莫: { hp: 321, hpMax: 410 } }, enemy: {} },
    energy: { my: { 迪莫: { value: 3, lastUpdatedRound: 7 } }, enemy: {} },
    level: { my: { 迪莫: { value: 60, lastUpdatedRound: 7 } }, enemy: {} },
    active: {
      my: { name: '迪莫', slot: 0, confirmed: true },
      enemy: { name: '', slot: null, confirmed: false },
    },
    skillFace: {
      my: [{ slot: 0, cluster: 3, ids: [1, 2, 3, 4], names: ['a', 'b', 'c', 'd'], source: 'roster' as const, complete: true }],
      enemy: [{ slot: 0, cluster: 0, ids: [], names: [], source: 'none' as const, complete: false }],
    },
    actions: [
      { side: 'my' as const, kind: 'skill', text: '我方迪莫 使用了【聚能】', skillId: 7000010, rowKey: 'cs:1:1:1:1:7000010' },
    ],
    parity,
    gaps: ['敌方 1 只已上场但名字与 conf 都不可用'],
    result: null as null,
  };
}

test('buildRoundFacts：六域 + parity 快照 + 动作深拷贝', () => {
  const input = baseInput();
  const line = buildRoundFacts(input);
  assert.equal(line.schema, 'round_facts/v1');
  assert.equal(line.type, 'round');
  assert.equal(line.round, 7);
  assert.equal(line.domains.hp.my['迪莫'].hp, 321);
  assert.equal(line.domains.energy.my['迪莫'].lastUpdatedRound, 7);
  assert.equal(line.domains.level.my['迪莫'].lastUpdatedRound, 7);
  assert.equal(line.domains.active.enemy.name, '');
  assert.equal(line.domains.result, null);
  assert.equal(line.parity.cumulative, true);
  assert.equal(line.parity.csRows, 3);
  // 深拷贝：改输入动作对象不影响已构建行
  input.actions[0].text = '被改写';
  assert.equal(line.actions[0].text, '我方迪莫 使用了【聚能】');
});

test('buildRoundFacts：敌方技能面缺席 ⇒ source:none + complete:false（不冒充有面）', () => {
  const line = buildRoundFacts(baseInput());
  assert.equal(line.domains.skillFace.enemy[0].source, 'none');
  assert.equal(line.domains.skillFace.enemy[0].complete, false);
});

test('buildSettleFacts：结算行与回合行分开（result 只在 settle）', () => {
  const line = buildSettleFacts({
    ledgerId: 'ledger_test_1',
    endReason: 'protocol_settle',
    resultCode: 66,
    result: 'win',
    rounds: 18,
    seconds: 314,
    settledAtMs: 1760000001000,
  });
  assert.equal(line.type, 'settle');
  assert.equal(line.result, 'win');
  assert.equal(line.resultCode, 66);
  assert.equal(line.rounds, 18);
});

test('summarizeRoundFacts：按「有权威值」计可比回合，缺失进 gaps', () => {
  const l1 = buildRoundFacts(baseInput());
  const l2 = buildRoundFacts({
    ...baseInput(),
    hp: { my: {}, enemy: {} },
    energy: { my: {}, enemy: {} },
    level: { my: {}, enemy: {} },
    active: {
      my: { name: '', slot: null, confirmed: false },
      enemy: { name: '', slot: null, confirmed: false },
    },
    skillFace: { my: [], enemy: [] },
  });
  const s = summarizeRoundFacts([l1, l2]);
  assert.equal(s.rounds, 2);
  // l1：我方有 hp/energy/level/active + 我方完整面（两侧各计一次）
  assert.equal(s.comparable.hp, 1);
  assert.equal(s.comparable.energy, 1);
  assert.equal(s.comparable.level, 1);
  assert.equal(s.comparable.active, 1);
  assert.equal(s.comparable.skillFace, 1);
  // l2 的面为空 ⇒ 不增加可比，但也不冒充一致
  assert.equal(s.gaps['my:face_none'] ?? 0, 0);
});
