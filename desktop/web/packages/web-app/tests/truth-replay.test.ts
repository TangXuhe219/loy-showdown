/**
 * 真值回放折叠单测（ADR-333 P3 · 2026-11-10）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/truth-replay.test.ts
 *
 * 覆盖：
 * - 增量折叠：HP 只在本回合出现的槽位变化，其余沿用上一回合；
 * - 阵亡：事实 `deaths` 标 dead，且未给 HP 时补 0（显示阵亡而不是「未知」）；
 * - 不猜：从未观测的槽位保持 null；非法槽位/侧别忽略且不影响其他槽位；
 * - 回合跳号如实保留（不插伪帧）；空载荷 ⇒ 空数组。
 *
 * ✅ 符合 L2-004（纯函数零 IO）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldTruthReplay, truthReplaySummary } from '../src/core/truthReplay';
import type { ReplayFactsPayload, ReplayTurnFact } from '../src/api/replayFacts';

const MY = ['迪莫', '溯源钟', null, null, null, null];
const OPP = ['水灵', '彩蝶鲨', '罗隐', null, null, null];

function payload(turns: ReplayTurnFact[], dropped = 0): ReplayFactsPayload {
  return {
    schemaVer: 'replay_facts/v1',
    battleId: '2598404597890420310',
    platform: 'windows',
    capturedAt: '2026-11-10T12:00:00Z',
    dropped,
    turns,
  };
}

function turn(partial: Partial<ReplayTurnFact> & { turn: number }): ReplayTurnFact {
  return {
    turn: partial.turn,
    myOnField: partial.myOnField ?? null,
    enemyOnField: partial.enemyOnField ?? null,
    hp: partial.hp ?? [],
    deaths: partial.deaths ?? [],
  };
}

test('增量折叠：HP 变化只影响本回合出现的槽位', () => {
  const frames = foldTruthReplay(
    payload([
      turn({ turn: 1, myOnField: 0, enemyOnField: 0, hp: [[0, 0, 300], [1, 0, 255]] }),
      turn({ turn: 2, myOnField: 0, enemyOnField: 1, hp: [[1, 0, 210]] }),
    ]),
    MY,
    OPP,
  );
  assert.equal(frames.length, 2);
  assert.equal(frames[1].my[0].hp, 300, '第 2 回合未给变化 ⇒ 沿用');
  assert.equal(frames[1].enemy[0].hp, 210, '本回合变化生效');
  assert.equal(frames[1].enemyOnField, 1);
  assert.equal(frames[1].my[0].name, '迪莫');
});

test('阵亡：标 dead 且未给 HP 时补 0（显示阵亡而非未知）', () => {
  const frames = foldTruthReplay(
    payload([turn({ turn: 3, deaths: [[1, 1]] })]),
    MY,
    OPP,
  );
  assert.equal(frames[0].enemy[1].dead, true);
  assert.equal(frames[0].enemy[1].hp, 0);
  assert.deepEqual(frames[0].newDeaths.enemy, [1]);
  assert.equal(frames[0].my[1].dead, false, '其他槽位不受影响');
});

test('不猜：从未观测的槽位 HP 保持 null；未观测在场位保持 null', () => {
  const frames = foldTruthReplay(payload([turn({ turn: 1 })]), MY, OPP);
  assert.equal(frames[0].my[0].hp, null);
  assert.equal(frames[0].myOnField, null);
  assert.equal(frames[0].enemyOnField, null);
});

test('非法槽位/侧别被忽略，不污染其他槽位', () => {
  const frames = foldTruthReplay(
    payload([
      turn({
        turn: 1,
        hp: [
          [0, 9, 100] as never,
          [7, 0, 100] as never,
          [1, 2, 180],
        ],
      }),
    ]),
    MY,
    OPP,
  );
  assert.equal(frames[0].enemy[2].hp, 180);
  assert.ok(frames[0].my.every((slot) => slot.hp === null), '我方不应被非法条目写入');
});

test('回合跳号如实保留（不插伪帧）', () => {
  const frames = foldTruthReplay(
    payload([turn({ turn: 1 }), turn({ turn: 3 }), turn({ turn: 7 })]),
    MY,
    OPP,
  );
  assert.deepEqual(frames.map((frame) => frame.turn), [1, 3, 7]);
});

test('空载荷 ⇒ 空数组（不伪造第 0 回合）', () => {
  assert.deepEqual(foldTruthReplay(null, MY, OPP), []);
  assert.deepEqual(foldTruthReplay(payload([]), MY, OPP), []);
});

test('摘要：帧数 / 首末回合 / 丢弃计数', () => {
  const summary = truthReplaySummary(
    payload([turn({ turn: 1 }), turn({ turn: 12 })], 2),
  );
  assert.equal(summary.frames, 2);
  assert.equal(summary.firstTurn, 1);
  assert.equal(summary.lastTurn, 12);
  assert.equal(summary.dropped, 2);
});

test('名字缺失时槽位名保持 null（UI 显示「未采集」而不是编造名字）', () => {
  const frames = foldTruthReplay(payload([turn({ turn: 1 })]), MY, OPP);
  assert.equal(frames[0].my[2].name, null);
});
