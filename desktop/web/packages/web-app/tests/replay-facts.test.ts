/**
 * 回放事实契约单测（ADR-333 P2 · 2026-11-10）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/replay-facts.test.ts
 *
 * 覆盖（**与 Rust `battle-core::replay_facts` 逐条同口径**，任一侧改了规则这里必须同步红）：
 * - 回合号非正 / 重复 / 回退 / 超上限 / 槽位越界 ⇒ 拒收且 `dropped` 计数；
 * - 未观测字段保 null（不补 0 号位）；
 * - 载荷形状（schemaVer / 字段序）与服务端契约一致；
 * - 64KB 体积预算（200 回合实测）。
 *
 * ✅ 符合 L2-004（纯函数零 IO）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REPLAY_FACTS_MAX_TURNS,
  REPLAY_FACTS_MAX_BYTES,
  REPLAY_FACTS_SCHEMA,
  ReplayFactsBuilder,
  buildTurnFact,
} from '../src/core/replayFacts';

function builder() {
  return new ReplayFactsBuilder('2598404597890420310', 'windows', '2026-11-10T12:00:00Z');
}

test('正常累积：回合递增、载荷字段齐备、dropped=0', () => {
  const facts = builder();
  for (const turn of [1, 2, 3]) {
    assert.equal(facts.ingest(buildTurnFact({ turn, myOnField: 0, enemyOnField: 2 })), null);
  }
  assert.equal(facts.turnCount, 3);
  const payload = facts.toPayload();
  assert.equal(payload.schemaVer, REPLAY_FACTS_SCHEMA);
  assert.equal(payload.turns.length, 3);
  assert.equal(payload.dropped, 0);
});

test('幂等：同回合重复喂入只记一次（duplicate）', () => {
  const facts = builder();
  facts.ingest(buildTurnFact({ turn: 5 }));
  assert.equal(facts.ingest(buildTurnFact({ turn: 5 })), 'duplicate');
  assert.equal(facts.turnCount, 1);
  assert.equal(facts.dropped, 1);
});

test('回合回退：拒收 turn_regressed（会话重开指纹）', () => {
  const facts = builder();
  facts.ingest(buildTurnFact({ turn: 5 }));
  assert.equal(facts.ingest(buildTurnFact({ turn: 4 })), 'turn_regressed');
  assert.equal(facts.turnCount, 1);
});

test('非正回合号 / 越界槽位 / 条目超限一律拒收', () => {
  const facts = builder();
  assert.equal(facts.ingest(buildTurnFact({ turn: 0 })), 'turn_not_positive');
  assert.equal(facts.ingest(buildTurnFact({ turn: 1, myOnField: 6 })), 'slot_out_of_range');
  assert.equal(
    facts.ingest(buildTurnFact({ turn: 1, hp: [[0, 9, 100]] as never })),
    'slot_out_of_range',
  );
  const tooManyHp = Array.from({ length: 25 }, (_, i) => [0, i % 6, 100] as [0, number, number]);
  assert.equal(facts.ingest(buildTurnFact({ turn: 1, hp: tooManyHp })), 'overflow');
  assert.equal(facts.turnCount, 0, '全部拒收，不写入');
  assert.equal(facts.dropped, 4);
});

test('回合数上限：超出拒收，已记录保持完整', () => {
  const facts = builder();
  for (let turn = 1; turn <= REPLAY_FACTS_MAX_TURNS; turn += 1) {
    assert.equal(facts.ingest(buildTurnFact({ turn })), null);
  }
  assert.equal(facts.turnCount, REPLAY_FACTS_MAX_TURNS);
  assert.equal(facts.ingest(buildTurnFact({ turn: REPLAY_FACTS_MAX_TURNS + 1 })), 'overflow');
  assert.equal(facts.turnCount, REPLAY_FACTS_MAX_TURNS);
});

test('未观测字段保 null（回放端显示未知，不能当 0 号位）', () => {
  const facts = builder();
  facts.ingest(buildTurnFact({ turn: 1 }));
  const turn = facts.toPayload().turns[0];
  assert.equal(turn.myOnField, null);
  assert.equal(turn.enemyOnField, null);
  assert.deepEqual(turn.hp, []);
  assert.deepEqual(turn.deaths, []);
});

test('空局判定（不值得上传）', () => {
  assert.equal(builder().isEmpty, true);
});

test('体积预算：200 回合实测必须远低于 64KB 服务端闸', () => {
  const facts = builder();
  for (let turn = 1; turn <= REPLAY_FACTS_MAX_TURNS; turn += 1) {
    facts.ingest(
      buildTurnFact({
        turn,
        myOnField: turn % 6,
        enemyOnField: (turn + 1) % 6,
        hp: [
          [0, 0, 300 - turn],
          [1, 2, 255 - turn],
          [0, 3, 180 - turn],
        ],
        deaths: turn % 20 === 0 ? [[1, 2]] : [],
      }),
    );
  }
  const bytes = facts.byteLen();
  assert.ok(bytes < REPLAY_FACTS_MAX_BYTES, `实测 ${bytes} 字节，超过 ${REPLAY_FACTS_MAX_BYTES}`);
});
