/**
 * 回放 · AI 复盘语料构建单测（ADR-143 P2 / 2026-10-19「复盘没代入数据」回归）
 *
 * 覆盖：
 * - 无回放帧但有 `battle.turns` 时，整局语料仍包含逐回合行动行（不再只写「无回放帧」）；
 * - 帧存在但某回合无行动行时，用记录侧 `structuredActions` 补齐；
 * - 对局摘要进 `system`（客户端作为 question 发送），长度不超过服务端 1000 字闸；
 * - 摘要包含结果/双方阵容/目标回合，保证上下文块丢失时模型仍能拿到核心事实；
 * - 真/影分标与差异行保持原口径。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { BattleRecord } from '../src/data/battleRecordStore.ts';
import type { ReplayFrame } from '../src/data/replayStore.ts';
import { buildReplayTurnDoc, buildReplayWholeGameDoc } from '../src/core/replayExplain.ts';

const snapshot = (names: string[]): string => JSON.stringify({ pets: names.map((name) => ({ name })) });

function makeBattle(overrides: Partial<BattleRecord> = {}): BattleRecord {
  return {
    id: 'b1',
    playerName: '棒棒糖味猫猫',
    opponentName: '毛球球',
    result: 'win',
    totalTurns: 3,
    endReason: 'lives_depleted',
    endedAt: Date.UTC(2026, 9, 19, 3, 26),
    turns: [
      {
        turn: 1,
        events: [],
        structuredActions: [
          { side: 'my', kind: 'skill', text: '我方 棒棒糖味猫猫 使用 藤绞' },
          { side: 'enemy', kind: 'damage', text: '敌方 毛球球 受到 42 点伤害，剩余 118/160' },
        ],
      },
      {
        turn: 2,
        events: [],
        structuredActions: [{ side: 'enemy', kind: 'skill', text: '敌方 毛球球 使用 火苗' }],
      },
      {
        turn: 3,
        events: [],
        structuredActions: [{ side: 'my', kind: 'skill', text: '我方 棒棒糖味猫猫 使用 藤绞' }],
      },
    ],
    myTeamSnapshot: snapshot(['藤蔓怪', '喵喵', '火苗兽']),
    opponentTeamSnapshot: snapshot(['毛球球', '水灵']),
    ...overrides,
  };
}

function makeFrame(turn: number, opts: Partial<ReplayFrame> = {}): ReplayFrame {
  return {
    turn,
    weather: null,
    weatherTurns: 0,
    my: {
      playerName: '我方',
      currentIndex: 0,
      pets: [
        { id: 'p1', name: '藤蔓怪', types: ['grass'], hp: 150, maxHp: 160, energy: 60, energyCap: 100, fainted: false },
      ],
    },
    opp: {
      playerName: '敌方',
      currentIndex: 0,
      pets: [
        { id: 'p2', name: '毛球球', types: ['normal'], hp: 118, maxHp: 160, energy: 40, energyCap: 100, fainted: false },
      ],
    },
    truth: {
      my: { hpByName: { 藤蔓怪: { hp: 152, hpMax: 160 } }, energyByName: { 藤蔓怪: 61 } },
      opp: { hpByName: { 毛球球: { hp: 118, hpMax: 160 } }, energyByName: { 毛球球: 40 } },
    },
    actions: [],
    shadow: { available: true },
    ...opts,
  };
}

test('整局语料：无回放帧时仍逐回合代入记录行动行', () => {
  const doc = buildReplayWholeGameDoc(makeBattle(), []);
  assert.match(doc.user, /我方 棒棒糖味猫猫 使用 藤绞/);
  assert.match(doc.user, /敌方 毛球球 使用 火苗/);
  assert.match(doc.user, /R1/);
  assert.match(doc.user, /R3/);
  assert.doesNotMatch(doc.user, /本局无逐回合记录/);
  // question（system）也带摘要，防止上下文块被网关丢弃后模型看不到任何对局事实
  assert.match(doc.system, /结果：胜利/);
  assert.match(doc.system, /藤蔓怪/);
  assert.match(doc.system, /R1/);
});

test('整局语料：帧无行动行时用 structuredActions 补齐', () => {
  const frames = [makeFrame(1), makeFrame(2), makeFrame(3)];
  const doc = buildReplayWholeGameDoc(makeBattle(), frames);
  assert.match(doc.user, /我方 棒棒糖味猫猫 使用 藤绞/);
  assert.match(doc.user, /实测数据/);
  assert.match(doc.user, /真\/影差异/); // 藤蔓怪 HP 真152 vs 影150
});

test('单回合语料：目标回合 + 前后各一回合，且 question 不超服务端 1000 字闸', () => {
  const doc = buildReplayTurnDoc(makeBattle({ totalTurns: 40 }), [], 2);
  assert.match(doc.user, /== 目标回合 ==/);
  assert.match(doc.user, /R1/);
  assert.match(doc.user, /R3/);
  assert.ok(doc.system.length <= 1000, `question 超长：${doc.system.length}`);
  assert.match(doc.system, /目标|R2/);
});

test('超长对局：整局摘要截断后仍不超 1000 字闸，且末尾标注截断', () => {
  const turns = Array.from({ length: 80 }, (_, i) => ({
    turn: i + 1,
    events: [],
    structuredActions: [{ side: 'my' as const, kind: 'skill' as const, text: `我方 藤蔓怪 使用 藤绞 第${i + 1}回合` }],
  }));
  const doc = buildReplayWholeGameDoc(makeBattle({ turns, totalTurns: 80 }), []);
  assert.ok(doc.system.length <= 1000, `question 超长：${doc.system.length}`);
  assert.match(doc.system, /摘要截断/);
});
