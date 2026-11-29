/**
 * ADR-234 AD-4 发布失败自愈 · 纯规则单测。
 *
 * 锁的是"存量坏状态怎么接回去"的判据（服务端/网络不参与，纯函数）：
 * - M1 幂等键精确命中（优先于一切启发式）；
 * - M2 标题相等 + 快照成员名覆盖本地固定位（随机槽不参与）；
 * - M2' 纯随机队（无固定位）改用「快照含 random_slots」；
 * - M3 多候选取 updated_at 最新并标记歧义（不删不改）；
 * - 未命中 → 进补发清单；已发布 / 未公开的队伍一律不动。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planPublishReconcile, matchTeamToLineup } from '../src/lib/teamPublishMatch.ts';
import type { Team } from '../src/data/teamStore.ts';

function team(over: Partial<Team> = {}): Team {
  return {
    id: 'team_1',
    name: '我的队伍',
    slots: [0, 1, 2, 3, 4, 5].map((i) => ({
      slotId: `slot_${i}`,
      pet: i < 3 ? { familyId: i + 1, name: `精灵${i + 1}` } : null,
      slotType: 'normal',
    })) as Team['slots'],
    magicId: null,
    tags: [],
    description: '',
    isShared: true,
    updatedAt: 1,
    ...over,
  };
}

function lineup(over: Record<string, unknown>) {
  return {
    id: 'lineup_x',
    title: '我的队伍',
    team_snapshot_json: JSON.stringify({ members: [{ pet_name: '精灵1' }, { pet_name: '精灵2' }, { pet_name: '精灵3' }] }),
    updated_at: '2026-10-30T00:00:00Z',
    source_team_local_id: null,
    ...over,
  };
}

test('M1：source_team_local_id 精确命中（优先于标题/成员启发式）', () => {
  const hit = matchTeamToLineup(team(), [
    lineup({ id: 'wrong', title: '别的队伍' }),
    lineup({ id: 'right', source_team_local_id: 'team_1', title: '改了名' }),
  ]);
  assert.ok(hit);
  assert.equal(hit!.lineup.id, 'right');
  assert.equal(hit!.rule, 'source');
});

test('M2：标题相等 + 快照覆盖固定位；随机槽不参与匹配', () => {
  const t = team({
    slots: [
      { slotId: 's0', pet: { familyId: 1, name: '精灵1' } as never, slotType: 'normal' },
      { slotId: 's1', pet: { familyId: 2, name: '精灵2' } as never, slotType: 'normal' },
      { slotId: 's2', pet: null, slotType: 'random', randomType: 'fire' },
      { slotId: 's3', pet: null, slotType: 'random', randomType: null },
      { slotId: 's4', pet: null, slotType: 'normal' },
      { slotId: 's5', pet: null, slotType: 'normal' },
    ] as Team['slots'],
  });
  const hit = matchTeamToLineup(t, [lineup({})]);
  assert.ok(hit);
  assert.equal(hit!.rule, 'legacy');
});

test('M2：成员名覆盖不全 ⇒ 不命中（防同名队伍接错）', () => {
  const hit = matchTeamToLineup(team(), [
    lineup({ team_snapshot_json: JSON.stringify({ members: [{ pet_name: '精灵1' }, { pet_name: '别的精灵' }] }) }),
  ]);
  assert.equal(hit, null);
});

test("M2'：纯随机队按「快照含 random_slots」判同源", () => {
  const pureRandom = team({
    slots: [0, 1, 2, 3, 4, 5].map((i) => ({ slotId: `s${i}`, pet: null, slotType: 'random', randomType: null })) as Team['slots'],
  });
  const withRandom = lineup({
    team_snapshot_json: JSON.stringify({ members: [], random_slots: [{ slot_index: 0, random_type: null }] }),
  });
  const without = lineup({ team_snapshot_json: JSON.stringify({ members: [] }) });
  assert.equal(matchTeamToLineup(pureRandom, [without]), null);
  const hit = matchTeamToLineup(pureRandom, [withRandom]);
  assert.ok(hit);
  assert.equal(hit!.rule, 'legacy');
});

test('M3：多候选取 updated_at 最新并标记 legacy_ambiguous', () => {
  const hit = matchTeamToLineup(team(), [
    lineup({ id: 'old', updated_at: '2026-10-01T00:00:00Z' }),
    lineup({ id: 'new', updated_at: '2026-10-29T00:00:00Z' }),
  ]);
  assert.ok(hit);
  assert.equal(hit!.lineup.id, 'new');
  assert.equal(hit!.rule, 'legacy_ambiguous');
});

test('计划：未命中进补发清单；已发布 / 未公开 / 已撤回的队伍一律不动', () => {
  const teams = [
    team({ id: 'a' }),
    team({ id: 'b', sharedLineupId: 'lineup_b' }),
    team({ id: 'c', isShared: false }),
  ];
  const plan = planPublishReconcile(teams, [lineup({ id: 'lineup_a', source_team_local_id: 'a' })]);
  assert.deepEqual(plan.heals.map((h) => [h.teamId, h.lineupId]), [['a', 'lineup_a']]);
  assert.deepEqual(plan.needRepublish.map((t) => t.id), []);
});

test('计划：服务端无记录 ⇒ needRepublish（交由幂等重发处理）', () => {
  const plan = planPublishReconcile([team({ id: 'a' })], []);
  assert.equal(plan.heals.length, 0);
  assert.deepEqual(plan.needRepublish.map((t) => t.id), ['a']);
});
