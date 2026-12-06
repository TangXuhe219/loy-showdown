import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DESYNC_GAP_THRESHOLD,
  DESYNC_REINJECT_MIN_INTERVAL_MS,
  combineEngineMisaligned,
  needsTruthReinject,
  nextRustDesyncDegraded,
  shouldReinjectNow,
} from '../src/lib/assistantDesync.ts';

test('容忍带内不重注入；超过阈值才重注入', () => {
  assert.equal(needsTruthReinject(DESYNC_GAP_THRESHOLD), false);
  assert.equal(needsTruthReinject(DESYNC_GAP_THRESHOLD + 1), true);
  assert.equal(needsTruthReinject(-9), false);
  assert.equal(needsTruthReinject(0), false);
});

test('非法 gap（null/NaN/Infinity）视为无错位', () => {
  assert.equal(needsTruthReinject(null), false);
  assert.equal(needsTruthReinject(Number.NaN), false);
  assert.equal(needsTruthReinject(Number.POSITIVE_INFINITY), false);
});

test('重注入有最小间隔（2s tick 不逐拍 flush）', () => {
  const gap = DESYNC_GAP_THRESHOLD + 1;
  assert.equal(shouldReinjectNow(gap, 0, 1_000), false, "距上次不足间隔 ⇒ 不动");
  assert.equal(
    shouldReinjectNow(gap, 0, DESYNC_REINJECT_MIN_INTERVAL_MS),
    true,
    "达到间隔 ⇒ 重注入",
  );
  assert.equal(
    shouldReinjectNow(DESYNC_GAP_THRESHOLD, 0, 10 * DESYNC_REINJECT_MIN_INTERVAL_MS),
    false,
    "容忍带内即使超间隔也不动",
  );
});

test('派生标志：视觉 ∪ Rust，任一成立即停（Rust 恢复且视觉正常才回落）', () => {
  assert.equal(combineEngineMisaligned(false, false), false);
  assert.equal(combineEngineMisaligned(true, false), true, '视觉错位');
  assert.equal(combineEngineMisaligned(false, true), true, 'Rust 失同步');
  assert.equal(combineEngineMisaligned(true, true), true);
});

test('Rust verdict 迁移：缺失保持、degraded=true 置位、false（连续回容忍带）清除', () => {
  assert.equal(nextRustDesyncDegraded(false, null), false, '无对账不猜恢复');
  assert.equal(nextRustDesyncDegraded(true, null), true, '无对账保持降级');
  assert.equal(nextRustDesyncDegraded(false, { degraded: true }), true);
  assert.equal(nextRustDesyncDegraded(true, { degraded: true }), true);
  assert.equal(nextRustDesyncDegraded(true, { degraded: false }), false, '恢复');
  assert.equal(nextRustDesyncDegraded(false, { degraded: false }), false);
});
