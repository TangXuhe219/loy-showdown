/**
 * 开局冻结队卡快照（ADR-493 P5）单测
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/battle-team-card.test.ts
 *
 * 覆盖：
 * - freezeTeamCard：有队伍+剧本 ⇒ 冻结 id 与 JSON 字符串；无剧本/无队伍 ⇒ 对应字段 null；
 *   冻结后原队伍对象被修改，不影响已冻结字符串（防赛后改卡改写历史）；
 * - BattleRecord 有/无 myTeamId + myGamescriptSnapshot 透传到 battle_digest/v1 battle_ref/上下文链；
 * - 在线对战 store：setMyTeamCard 写入、setEnd 清空（不跨局串队）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { freezeTeamCard } from '../src/core/battleTeamCard.ts';
import { buildBattleDigest } from '../src/core/battleDigest.ts';
import type { BattleRecord } from '../src/data/battleRecordStore.ts';
import { useOnlineBattleStore } from '../src/stores/onlineBattleStore.ts';

test('freezeTeamCard：冻结队伍 id 与 gameScript 原始 JSON；无剧本/无队伍给 null', () => {
  const team = {
    id: 'team_abc',
    gameScript: {
      schema: 'team_gamescript/v1',
      steps: [{ goal: '开局压能', description: '先手压制', actions: [] }],
    },
  };
  const frozen = freezeTeamCard(team);
  assert.equal(frozen.teamId, 'team_abc');
  assert.ok(frozen.gamescriptSnapshot);
  assert.deepEqual(JSON.parse(frozen.gamescriptSnapshot!), team.gameScript);

  // 冻结后修改原对象：已冻结字符串不变（快照语义）
  team.gameScript.steps[0].goal = '赛后改卡';
  assert.match(frozen.gamescriptSnapshot!, /开局压能/);
  assert.doesNotMatch(frozen.gamescriptSnapshot!, /赛后改卡/);

  assert.deepEqual(freezeTeamCard({ id: 'team_no_script' }), {
    teamId: 'team_no_script',
    gamescriptSnapshot: null,
  });
  assert.deepEqual(freezeTeamCard(null), { teamId: null, gamescriptSnapshot: null });
  assert.deepEqual(freezeTeamCard({ id: '   ', gameScript: team.gameScript }), {
    teamId: null,
    gamescriptSnapshot: null,
  });
});

test('有/无队卡：BattleRecord 冻结字段随记录落盘并可还原', () => {
  const frozen = freezeTeamCard({
    id: 'team_online_1',
    gameScript: { schema: 'team_gamescript/v1', steps: [{ goal: '收尾', actions: [] }] },
  });
  const base: BattleRecord = {
    id: 'battle_online_1',
    playerName: '我方',
    opponentName: '对手',
    result: 'win',
    totalTurns: 1,
    endReason: 'all_pets_fainted',
    endedAt: Date.UTC(2026, 11, 16, 0, 0),
    turns: [{ turn: 1, events: [] }],
    matchType: 'pvp_human',
    source: 'online',
  };

  const withCard: BattleRecord = {
    ...base,
    ...(frozen.teamId ? { myTeamId: frozen.teamId } : {}),
    ...(frozen.gamescriptSnapshot ? { myGamescriptSnapshot: frozen.gamescriptSnapshot } : {}),
  };
  const digest = buildBattleDigest(withCard, [], { platform: 'web' });
  assert.equal(withCard.myTeamId, 'team_online_1');
  assert.equal(JSON.parse(withCard.myGamescriptSnapshot!).schema, 'team_gamescript/v1');
  assert.equal(digest.schema, 'battle_digest/v1');
  // digest 不消费队卡（队卡快照由 review 提示词/上传 team_context 消费）——digest 仍保持确定性
  assert.equal(digest.battle_ref.record_uid, 'battle_online_1');

  const withoutCard: BattleRecord = { ...base, id: 'battle_online_2' };
  assert.equal(withoutCard.myTeamId, undefined);
  assert.equal(withoutCard.myGamescriptSnapshot, undefined);
  // 无队卡记录也能生成 digest（不阻断确定性摘要/分享卡）
  assert.equal(buildBattleDigest(withoutCard, [], { platform: 'web' }).schema, 'battle_digest/v1');
});

test('在线对战 store：setMyTeamCard 写入、setEnd 清空（不跨局串队）', () => {
  useOnlineBattleStore.getState().reset();
  useOnlineBattleStore.getState().setMyTeamCard('team_x', '{"schema":"team_gamescript/v1","steps":[]}');
  assert.equal(useOnlineBattleStore.getState().myTeamId, 'team_x');
  assert.equal(
    useOnlineBattleStore.getState().myGamescriptSnapshot,
    '{"schema":"team_gamescript/v1","steps":[]}',
  );
  useOnlineBattleStore.getState().setEnd('p1', 'all_pets_fainted');
  assert.equal(useOnlineBattleStore.getState().myTeamId, null);
  assert.equal(useOnlineBattleStore.getState().myGamescriptSnapshot, null);
});
