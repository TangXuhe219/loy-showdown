/**
 * ADR-368：战前分析留存的纯函数守卫（用户拍板：开局生成 + 军师 tab 常驻 + 对局后保留）。
 * 锁「新的在前 / 截断上限 / 不改入参」三条（存储层其余为 localStorage 薄壳）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeAnalysisHistory, type StarterAnalysisRecord } from '../src/lib/starterAnalysisStore.ts';

const rec = (at: number): StarterAnalysisRecord => ({
  at,
  mySummary: `我${at}`,
  enemySummary: `敌${at}`,
  recommendedSlot: null,
  text: `分析${at}`,
  dataNotes: [],
  sections: [],
});

test('mergeAnalysisHistory：新的在前 + 截断到上限（默认 20）', () => {
  const history = mergeAnalysisHistory([rec(2), rec(1)], rec(3), 20);
  assert.deepEqual(history.map((r) => r.at), [3, 2, 1]);
  // 历史约定新的在前：[19, 18, …, 0]；并入 99 后最旧（0）应被截掉。
  const full = Array.from({ length: 20 }, (_, i) => rec(19 - i));
  const capped = mergeAnalysisHistory(full, rec(99), 20);
  assert.equal(capped.length, 20);
  assert.equal(capped[0].at, 99);
  assert.ok(!capped.some((r) => r.at === 0), '最旧一条被截掉');
});

test('mergeAnalysisHistory：不改入参（纯函数）', () => {
  const input = [rec(1)];
  const out = mergeAnalysisHistory(input, rec(2));
  assert.deepEqual(input.map((r) => r.at), [1]);
  assert.deepEqual(out.map((r) => r.at), [2, 1]);
});
