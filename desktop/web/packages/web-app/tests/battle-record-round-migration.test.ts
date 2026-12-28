/**
 * 幽灵回合静默迁移测试（ADR-583 P3）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-record-round-migration.test.ts
 *
 * 背景形态（2026-12-28 实机局，ADR-582 前语义）：回合 1 只含双方入场特性（幽灵），
 * 真实回合 1 的施放/换人在「回合 2」，整局 +1 错位。断言：幽灵行并入下一回合、
 * 后续回合号 -1、totalTurns 修正、roundSemantics 盖章幂等、回放帧同口径。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）、L1-019（不可迁移不伪装）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  migrateGhostRoundTurns,
  migrateGhostRoundRecord,
  migrateGhostRoundFrames,
  runSilentRoundMigration,
  ROUND_SEMANTICS_ADR582,
} from '../src/service/battleRecordRoundMigration.ts';
import type { BattleRecord, BattleTurnAction, BattleTurnEvent } from '../src/data/battleRecordStore.ts';
import type { ReplayFrame } from '../src/data/replayStore.ts';

const row = (side: 'my' | 'enemy', kind: string, text: string): BattleTurnAction => ({ side, kind, text });
const turn = (n: number, rows: BattleTurnAction[]): BattleTurnEvent => ({ turn: n, events: rows.map((r) => r.text), structuredActions: rows });

/** 2026-12-28 实机局形态（截前 3 回合）。 */
const incidentTurns = (): BattleTurnEvent[] => [
  turn(1, [row('my', 'trait', '我方恶魔红钻 触发特性【振奋虫心】'), row('enemy', 'trait', '敌方铠甲虫 触发特性【坚韧铠甲】')]),
  turn(2, [
    row('my', 'switch', '我方 恶魔红钻 → 花衣蝶（换人）'),
    row('my', 'trait', '我方花衣蝶 触发特性【花精灵】'),
    row('my', 'skill', '我方恶魔红钻 使用了【力量增效】'),
  ]),
  turn(3, [row('my', 'skill', '我方花衣蝶 使用了【振翅】'), row('enemy', 'skill', '敌方花衣蝶 使用了【假寐】')]),
];

test('幽灵回合行并入下一回合，后续整体 -1', () => {
  const { turns, changed, mergedGhostRounds } = migrateGhostRoundTurns(incidentTurns());
  assert.equal(changed, true);
  assert.equal(mergedGhostRounds, 1);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].turn, 1);
  assert.deepEqual(
    turns[0].structuredActions?.map((a) => a.text),
    [
      '我方恶魔红钻 触发特性【振奋虫心】',
      '敌方铠甲虫 触发特性【坚韧铠甲】',
      '我方 恶魔红钻 → 花衣蝶（换人）',
      '我方花衣蝶 触发特性【花精灵】',
      '我方恶魔红钻 使用了【力量增效】',
    ],
    '幽灵行并入真实回合 1 头部，原行文不动',
  );
  assert.equal(turns[1].turn, 2);
});

test('回合 1 含非特性行（正常局）⇒ 不迁移', () => {
  const turns = [
    turn(1, [row('my', 'trait', '我方X 触发特性【A】'), row('my', 'skill', '我方X 使用了【B】')]),
    turn(2, [row('enemy', 'skill', '敌方Y 使用了【C】')]),
  ];
  assert.equal(migrateGhostRoundTurns(turns).changed, false);
});

test('缺 kind 旧记录按文本回退判定（触发特性=特性行）', () => {
  const turns = [
    turn(1, [row('my', '', '我方X 触发特性【A】'), row('enemy', '', '敌方Y 触发特性【B】')]),
    turn(2, [row('my', '', '我方X 使用了【B】'), row('enemy', '', '敌方Y 使用了【C】')]),
  ];
  const r = migrateGhostRoundTurns(turns);
  assert.equal(r.changed, true);
  assert.equal(r.turns.length, 1);
});

test('记录迁移：totalTurns 修正 + roundSemantics 盖章 + 幂等', () => {
  const record = {
    id: 'gb_1',
    playerName: 'a',
    opponentName: 'b',
    result: 'loss' as const,
    totalTurns: 25,
    endReason: 'protocol_settle',
    endedAt: 1,
    turns: incidentTurns(),
  } as unknown as BattleRecord;
  const first = migrateGhostRoundRecord(record);
  assert.equal(first.changed, true);
  assert.equal(first.record.totalTurns, 24, '25 - 1 个幽灵回合');
  assert.equal((first.record as { roundSemantics?: number }).roundSemantics, ROUND_SEMANTICS_ADR582);
  // 幂等：已盖章的记录不再动。
  const second = migrateGhostRoundRecord(first.record);
  assert.equal(second.changed, false);
  assert.equal(second.record, first.record);
});

const frame = (n: number, rows: BattleTurnAction[], available = true): ReplayFrame =>
  ({
    turn: n,
    weather: null,
    weatherTurns: 0,
    my: { playerName: '我方', pets: [], currentIndex: -1 },
    opp: { playerName: '敌方', pets: [], currentIndex: -1 },
    truth: { my: { hpByName: {}, energyByName: {} }, opp: { hpByName: {}, energyByName: {} } },
    actions: rows,
    shadow: { available },
  }) as unknown as ReplayFrame;

test('回放帧迁移：幽灵帧动作并入下一帧并重编号', () => {
  const frames = [
    frame(1, [row('my', 'trait', '触发【A】'), row('enemy', 'trait', '触发【B】')], false),
    frame(2, [row('my', 'skill', '使用了【力量增效】')], true),
    frame(3, [row('my', 'skill', '使用了【振翅】')], true),
  ];
  const { frames: out, changed } = migrateGhostRoundFrames(frames);
  assert.equal(changed, true);
  assert.equal(out.length, 2);
  assert.deepEqual(
    (out[0].actions as BattleTurnAction[]).map((a) => a.text),
    ['触发【A】', '触发【B】', '使用了【力量增效】'],
  );
  assert.equal(out[0].turn, 1);
  assert.equal(out[1].turn, 2);
});

test('静默执行器：迁移-回写-帧同步全链（注入桩）+ 异常静默', async () => {
  const saved: BattleRecord[] = [];
  const replaySaved: string[] = [];
  const record = {
    id: 'gb_1',
    battleId: '123',
    playerName: 'a',
    opponentName: 'b',
    result: 'loss' as const,
    totalTurns: 25,
    endReason: 'protocol_settle',
    endedAt: 1,
    turns: incidentTurns(),
  } as unknown as BattleRecord;
  const okRecord = { ...record, id: 'gb_2', battleId: '456', turns: [turn(1, [row('my', 'skill', '使用了【X】')])] } as unknown as BattleRecord;
  const deps = {
    loadRecords: () => [record, okRecord],
    saveRecord: (r: BattleRecord) => {
      saved.push(r);
    },
    getReplay: async (battleId: string) =>
      battleId === '123'
        ? ({ battleId, frames: [frame(1, [row('my', 'trait', '触发【A】')], false), frame(2, [row('my', 'skill', '使用了【Z】')])] } as never)
        : null,
    saveReplay: async (p: { battleId: string }) => {
      replaySaved.push(p.battleId);
      return true;
    },
  };
  const summary = await runSilentRoundMigration(deps);
  assert.equal(summary.recordsScanned, 2);
  assert.equal(summary.recordsMigrated, 2, '正常局也盖章（幂等跳过后续）');
  assert.equal(saved.length, 2);
  assert.equal(summary.replayFramesMigrated, 1);
  assert.deepEqual(replaySaved, ['123']);
  // 全链异常静默：loadRecords 抛错不炸。
  const boom = await runSilentRoundMigration({
    ...deps,
    loadRecords: () => {
      throw new Error('boom');
    },
  });
  assert.equal(boom.recordsScanned, 0);
});
