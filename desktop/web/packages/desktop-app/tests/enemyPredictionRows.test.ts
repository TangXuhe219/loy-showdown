/**
 * 2026-12-23 命中素材批：敌方预测观测行（纯逻辑核）的单测。
 *
 * 测什么：hitRankOf 判定 / predict 行落行与 (session,seq) 去重 / actual 行配对口径
 * （`round === protoRound + 1`，与偏好对 D6 同源）/ 过期 pending 丢弃 / 局重置清空。
 * IO 注入收集器（不触盘；落盘链 = Rust `append_enemy_prediction_row` 闸，实机验证）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  hitRankOf,
  installPredictionRowIo,
  noteAdvicePredictions,
  noteRoundCloseEnemy,
  resetPredictionRows,
} from '../src/lib/enemyPredictionRows.ts';

interface Collected {
  rows: string[];
  session: string;
  protoRound: number | null;
}

function makeIo(over: Partial<Collected> = {}): Collected {
  const c: Collected = { rows: [], session: 'sess_t', protoRound: 10, ...over };
  installPredictionRowIo({
    nowMs: () => 1797974000000,
    readSessionId: () => c.session,
    readProtocolRound: () => c.protoRound,
    appendRow: (row) => c.rows.push(row),
  });
  return c;
}

function adviceOf(seq: number, turn: number) {
  return {
    decisionSeq: seq,
    decisionTurn: turn,
    decisionIdentityFingerprint: 'fp-a',
    enemyPredictions: [
      { actionId: 'use_skill:3', name: '回旋风暴', probability: 0.61 },
      { actionId: 'switch_pet:1', name: '换人→海枝枝', probability: 0.2 },
    ],
  };
}

function closeOf(round: number, actionId: string, name = '回旋风暴') {
  return {
    round,
    reason: 'bothActed' as const,
    my: [],
    enemy: [{ side: 'enemy' as const, kind: 'skill' as const, text: `敌方 使用了【${name}】` }],
  };
}

test('hitRankOf：top1 / 榜内非首 / 未入列 / 无实际动作', () => {
  const preds = [
    { actionId: 'a', name: 'A', probability: 0.5 },
    { actionId: 'b', name: 'B', probability: 0.3 },
  ];
  assert.deepEqual(hitRankOf(preds, 'a'), { hitTop1: true, hitRank: 1 });
  assert.deepEqual(hitRankOf(preds, 'b'), { hitTop1: false, hitRank: 2 });
  assert.deepEqual(hitRankOf(preds, 'z'), { hitTop1: false, hitRank: null });
  assert.deepEqual(hitRankOf(preds, null), { hitTop1: false, hitRank: null });
});

test('predict 行：落一条、同 (session,seq) 去重、缺结构化预测不落', () => {
  const c = makeIo();
  resetPredictionRows();
  noteAdvicePredictions(adviceOf(32, 12));
  noteAdvicePredictions(adviceOf(32, 12)); // 同决策点刷新：不重复落
  noteAdvicePredictions({ decisionSeq: 33, decisionTurn: 13 }); // 无预测：不落
  noteAdvicePredictions({ ...adviceOf(34, 13), enemyPredictions: [] }); // 空预测：不落
  assert.equal(c.rows.length, 1);
  const row = JSON.parse(c.rows[0]) as Record<string, unknown>;
  assert.equal(row.kind, 'predict');
  assert.equal(row.seq, 32);
  assert.equal(row.turn, 12);
  assert.equal(row.proto_round, 10);
  assert.equal(row.source, 'advisor');
  const preds = row.predictions as Array<Record<string, unknown>>;
  assert.equal(preds.length, 2);
  assert.equal(preds[0].action_id, 'use_skill:3');
});

test('actual 行：round === protoRound + 1 配对 + hit_top1 随行', () => {
  const c = makeIo();
  resetPredictionRows();
  noteAdvicePredictions(adviceOf(32, 12)); // protoRound = 10 ⇒ 配对收束 = 11
  noteRoundCloseEnemy(closeOf(10, 'use_skill:3'), (line) =>
    line.side === 'enemy' ? { actionId: 'use_skill:3', name: '回旋风暴' } : null,
  );
  assert.equal(c.rows.length, 1); // round=10 ≠ 11：不配对、不落
  noteRoundCloseEnemy(closeOf(11, 'use_skill:3'), (line) =>
    line.side === 'enemy' ? { actionId: 'use_skill:3', name: '回旋风暴' } : null,
  );
  assert.equal(c.rows.length, 2);
  const actual = JSON.parse(c.rows[1]) as Record<string, unknown>;
  assert.equal(actual.kind, 'actual');
  assert.equal(actual.seq, 32);
  assert.equal(actual.hit_top1, true);
  assert.equal(actual.hit_rank, 1);
  const ea = actual.enemy_actual as Record<string, unknown>;
  assert.equal(ea.action_id, 'use_skill:3');
});

test('actual 行：榜内非首 hit_rank=2 / 未入列 hit_rank=null', () => {
  const c = makeIo();
  resetPredictionRows();
  noteAdvicePredictions(adviceOf(40, 5));
  noteRoundCloseEnemy(closeOf(11, 'switch_pet:1'), () => ({
    actionId: 'switch_pet:1',
    name: '换人→海枝枝',
  }));
  const actual = JSON.parse(c.rows[1]) as Record<string, unknown>;
  assert.equal(actual.hit_top1, false);
  assert.equal(actual.hit_rank, 2);

  resetPredictionRows();
  c.rows.length = 0;
  noteAdvicePredictions(adviceOf(41, 6));
  noteRoundCloseEnemy(closeOf(11, 'use_skill:9'), () => ({ actionId: 'use_skill:9', name: 'X' }));
  const miss = JSON.parse(c.rows[1]) as Record<string, unknown>;
  assert.equal(miss.hit_top1, false);
  assert.equal(miss.hit_rank, null);
});

test('过期 pending（错过下一回合窗口）被丢弃，不再回填', () => {
  const c = makeIo();
  resetPredictionRows();
  noteAdvicePredictions(adviceOf(50, 9)); // protoRound=10 ⇒ 窗口 = 11
  noteRoundCloseEnemy(closeOf(12, 'use_skill:3'), () => ({ actionId: 'use_skill:3', name: 'S' }));
  noteRoundCloseEnemy(closeOf(13, 'use_skill:3'), () => ({ actionId: 'use_skill:3', name: 'S' }));
  assert.equal(c.rows.length, 1); // 只有 predict 行；过期未配对 = 缺口留给对账脚本
});

test('protoRound 未知（null）：退最近一条 pending 配对', () => {
  const c = makeIo({ protoRound: null });
  resetPredictionRows();
  noteAdvicePredictions(adviceOf(60, 3));
  noteRoundCloseEnemy(closeOf(4, 'use_skill:3'), () => ({ actionId: 'use_skill:3', name: 'S' }));
  assert.equal(c.rows.length, 2);
});

test('敌方行缺失 / 归一失败：不落 actual 行', () => {
  const c = makeIo();
  resetPredictionRows();
  noteAdvicePredictions(adviceOf(70, 2));
  noteRoundCloseEnemy({ round: 11, reason: 'bothActed', my: [], enemy: [] }, () => null);
  noteRoundCloseEnemy(closeOf(11, 'use_skill:3'), () => null); // 归一失败
  assert.equal(c.rows.length, 1); // 仅 predict
});

test('resetPredictionRows：pending 与去重键清空（同 seq 可再落）', () => {
  const c = makeIo();
  resetPredictionRows();
  noteAdvicePredictions(adviceOf(80, 1));
  resetPredictionRows();
  noteAdvicePredictions(adviceOf(80, 1)); // 新局同 seq：不再被旧去重键吞
  assert.equal(c.rows.length, 2);
});
