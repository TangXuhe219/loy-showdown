/**
 * 赛后反馈抽样「决策行」锚定契约测试（2026-12-28 实机修复）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/post-battle-feedback-decision-actions.test.ts
 *
 * 背景：2026-12-28 实机局——开局回合只剩两条**入场特性**（自动行为），旧逻辑把第一条
 * 我方行当「你选择的动作」，问出了「你选择了 触发特性【振奋虫心】」这类无意义问题。
 * 断言：问题只允许锚定决策行（选招/换人）；特性行不进「选择」候选。
 *
 * ✅ 符合 L2-004（纯函数可独立单测）、L1-019（无决策行时显式回退，不伪造）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildRecordFeedbackQuestion } from '../src/service/postBattleFeedback.ts';
import type { BattleRecord, BattleTurnAction } from '../src/data/battleRecordStore.ts';

const act = (side: 'my' | 'enemy', kind: string, text: string): BattleTurnAction => ({ side, kind, text });

/** 2026-12-28 实机局形态：回合 1 只有双方入场特性；回合 2 含换人 + 技能。 */
const battleOfIncident = (): BattleRecord =>
  ({
    id: 'gb_test',
    playerName: '我',
    opponentName: '敌',
    result: 'loss',
    totalTurns: 2,
    endReason: 'protocol_settle',
    endedAt: 0,
    turns: [
      {
        turn: 1,
        events: [],
        structuredActions: [
          act('my', 'trait', '我方恶魔红钻 触发特性【振奋虫心】'),
          act('enemy', 'trait', '敌方铠甲虫 触发特性【坚韧铠甲】'),
        ],
      },
      {
        turn: 2,
        events: [],
        structuredActions: [
          act('my', 'switch', '我方 恶魔红钻 → 花衣蝶（换人）'),
          act('enemy', 'switch', '敌方 铠甲虫 → 花衣蝶（换人）'),
          act('my', 'trait', '我方花衣蝶 触发特性【花精灵】'),
          act('my', 'skill', '我方恶魔红钻 使用了【力量增效】'),
        ],
      },
    ],
  }) as unknown as BattleRecord;

test('回合只有入场特性 ⇒ 特性行不作为「你选择的动作」进入问题', () => {
  const battle = battleOfIncident();
  // 分歧回合 = 1（旧逻辑会取回合 1 第一条我方行 = 特性行）。
  const q = buildRecordFeedbackQuestion(battle, null, [1]);
  assert.ok(q, '必须产出问题');
  // 回合 1 无决策行 ⇒ 分歧路径落空，回退换人片段（回合 2 的换人是决策行）。
  assert.equal(q?.questionKey, 'post_battle_feedback_q_record_switch');
  assert.equal(q?.turnStart, 2);
  assert.ok(!(q?.questionParams.action ?? '').includes('触发特性'), '问题文本不得含特性行');
  assert.equal(q?.questionParams.action, '我方 恶魔红钻 → 花衣蝶（换人）');
});

test('无分歧回退路径 ⇒ 同样只锚定决策行（优先换人片段）', () => {
  const battle = battleOfIncident();
  const q = buildRecordFeedbackQuestion(battle, null, []);
  assert.ok(q, '必须产出问题');
  assert.ok(!(q?.questionParams.action ?? '').includes('触发特性'), '回退路径同样不得含特性行');
});

test('全记录只有特性行（无任何决策行）⇒ 回退无动作版问题，不伪造「选择」', () => {
  const battle: BattleRecord = {
    ...battleOfIncident(),
    turns: [
      {
        turn: 1,
        events: [],
        structuredActions: [act('my', 'trait', '我方恶魔红钻 触发特性【振奋虫心】')],
      },
    ],
  } as unknown as BattleRecord;
  const q = buildRecordFeedbackQuestion(battle, null, [1]);
  assert.ok(q, '必须产出问题');
  assert.equal(q?.questionKey, 'post_battle_feedback_q_record_turn', '无决策行 ⇒ 无动作版问题');
});

test('缺 kind 的旧记录 ⇒ 文本回退判定（使用了/换人算决策，触发特性不算）', () => {
  const battle: BattleRecord = {
    ...battleOfIncident(),
    turns: [
      {
        turn: 1,
        events: [],
        structuredActions: [
          act('my', '', '我方恶魔红钻 触发特性【振奋虫心】'),
          act('my', '', '我方恶魔红钻 使用了【力量增效】'),
          act('enemy', '', '敌方铠甲虫 使用了【风隐】'),
        ],
      },
    ],
  } as unknown as BattleRecord;
  const q = buildRecordFeedbackQuestion(battle, null, [1]);
  assert.ok(q);
  assert.equal(q?.questionParams.action, '我方恶魔红钻 使用了【力量增效】', '取回合内第一条决策行');
});
