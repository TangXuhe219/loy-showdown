/**
 * 对局确定性摘要 `battle_digest/v1` 单测（ADR-493 · D1）
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-digest.test.ts
 *
 * 覆盖：
 * - 实际出场只由协议真值/结构化动作观测推导；阵容快照里有但未观测上场 ⇒ appeared=false 且不进出场顺序
 * - 整侧无观测 ⇒ appeared=null、basis=none（不拿阵容冒充）
 * - 真值 HP≤0 → 阵亡；damage 归因；无来源指标 = null（不写 0）
 * - 确定性：同输入双跑 JSON 逐字节一致；duration_s 默认 null
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { BattleRecord } from '../src/data/battleRecordStore.ts';
import type { ReplayFrame } from '../src/data/replayStore.ts';
import { buildBattleDigest } from '../src/core/battleDigest.ts';

const snapshot = (names: string[]): string =>
  JSON.stringify({ pets: names.map((name) => ({ name })) });

function makeBattle(overrides: Partial<BattleRecord> = {}): BattleRecord {
  return {
    id: 'gb_2598404597890420758',
    playerName: '我方',
    opponentName: '对手',
    result: 'win',
    totalTurns: 2,
    endReason: 'all_pets_fainted',
    endedAt: Date.UTC(2026, 11, 15, 12, 22),
    turns: [
      {
        turn: 1,
        events: [],
        structuredActions: [
          { side: 'my', kind: 'skill', text: '我方 花衣蝶 使用 蝶舞' },
          { side: 'enemy', kind: 'damage', text: '敌方 龙息帕尔 受到 535 点伤害', damage: 535, hpAfter: 0 },
        ],
      },
      {
        turn: 2,
        events: [],
        structuredActions: [
          { side: 'my', kind: 'skill', text: '我方 恶魔红钻 使用 应对！虫击' },
          { side: 'enemy', kind: 'damage', text: '敌方 龙息帕尔 受到 1178 点伤害', damage: 1178, hpAfter: 0 },
        ],
      },
    ],
    myTeamSnapshot: snapshot(['花衣蝶', '恶魔红钻', '铠甲虫']),
    opponentTeamSnapshot: snapshot(['怖哭菇', '龙息帕尔', '粉耳星兔']),
    matchType: 'assistant_sim',
    battleId: '2598404597890420758',
    packId: 'com.loy',
    packVersion: 3,
    ...overrides,
  };
}

function makeFrame(turn: number, overrides: Partial<ReplayFrame> = {}): ReplayFrame {
  return {
    turn,
    weather: null,
    weatherTurns: 0,
    my: { playerName: '我方', currentIndex: 0, pets: [] },
    opp: { playerName: '对手', currentIndex: 0, pets: [] },
    truth: { my: { hpByName: {}, energyByName: {} }, opp: { hpByName: {}, energyByName: {} } },
    actions: [],
    shadow: { available: true },
    ...overrides,
  };
}

test('实际出场：只认真值观测，快照里的未上场精灵标 appeared=false 且不进顺序', () => {
  const battle = makeBattle();
  const frames = [
    makeFrame(1, {
      truth: {
        my: { activeName: '花衣蝶', hpByName: {}, energyByName: {} },
        opp: { activeName: '龙息帕尔', hpByName: {}, energyByName: {} },
      },
    }),
    makeFrame(2, {
      truth: {
        my: { activeName: '恶魔红钻', hpByName: {}, energyByName: {} },
        opp: { activeName: '粉耳星兔', hpByName: {}, energyByName: {} },
      },
    }),
  ];
  const d = buildBattleDigest(battle, frames, { platform: 'windows' });
  const bu = d.teams.opp.find((p) => p.name === '怖哭菇');
  assert.ok(bu);
  assert.equal(bu!.observed, false);
  assert.equal(bu!.appeared, false, '该侧有观测但该精灵未观测上场 ⇒ false');
  assert.deepEqual(d.appearance_order, {
    my: ['花衣蝶', '恶魔红钻'],
    opp: ['龙息帕尔', '粉耳星兔'],
    basis: 'protocol_truth',
  });
  assert.equal(d.coverage.protocol_truth, true);
  assert.match(d.text_summary, /未上场：怖哭菇/);
  // 关联键全部携带
  assert.equal(d.battle_ref.battle_id, '2598404597890420758');
  assert.equal(d.battle_ref.record_uid, 'gb_2598404597890420758');
  assert.equal(d.battle_ref.match_type, 'assistant_sim');
});

test('无任何观测：appeared=null / basis=none / 无来源指标为 null，不拿 0 冒充', () => {
  const battle = makeBattle({
    turns: [{ turn: 1, events: ['回合开始'] }],
    totalTurns: 1,
    myTeamSnapshot: snapshot(['喵喵']),
    opponentTeamSnapshot: snapshot(['毛球球']),
  });
  const d = buildBattleDigest(battle, []);
  assert.equal(d.appearance_order.basis, 'none');
  assert.deepEqual(d.appearance_order.my, []);
  assert.deepEqual(d.appearance_order.opp, []);
  assert.equal(d.teams.my[0].appeared, null);
  assert.equal(d.stats.damage_dealt.my, null);
  assert.equal(d.stats.kos.my, null);
  assert.equal(d.duration_s, null);
  assert.equal(d.coverage.protocol_truth, false);
  assert.equal(d.coverage.replay_frames, false);
  assert.equal(d.battle_ref.platform, 'unknown');
});

test('结构化动作兜底观测 + 伤害归因 + 真值 HP=0 阵亡', () => {
  const battle = makeBattle();
  const frames = [
    makeFrame(1, {
      truth: {
        my: { hpByName: {}, energyByName: {} },
        opp: { hpByName: { 龙息帕尔: { hp: 0, hpMax: 500 } }, energyByName: {} },
      },
    }),
  ];
  const d = buildBattleDigest(battle, frames);
  // 无 activeName 但有动作文本 ⇒ 动作兜底观测
  assert.equal(d.appearance_order.basis, 'actions');
  assert.ok(d.appearance_order.my.includes('花衣蝶'));
  assert.ok(d.appearance_order.my.includes('恶魔红钻'));
  assert.equal(d.stats.damage_dealt.my, 535 + 1178);
  assert.equal(d.stats.damage_dealt.opp, null);
  assert.deepEqual(d.rounds[0].deaths, [{ side: 'opp', name: '龙息帕尔' }]);
  assert.equal(d.teams.opp.find((p) => p.name === '龙息帕尔')!.faint_turn, 1);
  assert.equal(d.stats.kos.my, 1);
  assert.equal(d.stats.kos.opp, 0);
});

test('确定性：同输入双跑逐字节一致；duration_s 仅在显式提供时填', () => {
  const battle = makeBattle();
  const frames = [makeFrame(1), makeFrame(2)];
  const a = buildBattleDigest(battle, frames);
  const b = buildBattleDigest(battle, frames);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.duration_s, null);
  const c = buildBattleDigest(battle, frames, { durationSeconds: 210.4 });
  assert.equal(c.duration_s, 210);
  assert.match(c.text_summary, /耗时：210 秒/);
});
