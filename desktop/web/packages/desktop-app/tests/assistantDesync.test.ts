import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DESYNC_GAP_THRESHOLD,
  DESYNC_MAX_REINJECT,
  initialDesyncState,
  nextDesyncProbe,
} from '../src/lib/assistantDesync.ts';

test('容忍带内不动作，且清零连击', () => {
  let s = { attempts: 1, degraded: false };
  const r = nextDesyncProbe(s, DESYNC_GAP_THRESHOLD);
  assert.equal(r.action, 'none');
  assert.deepEqual(r.state, initialDesyncState());
  s = r.state;
  assert.equal(nextDesyncProbe(s, -3).action, 'none');
  assert.equal(nextDesyncProbe(s, null).action, 'none');
});

test('引擎领先超阈：先重注入，用尽后降级（只降一次）', () => {
  let s = initialDesyncState();
  for (let i = 0; i < DESYNC_MAX_REINJECT; i += 1) {
    const r = nextDesyncProbe(s, DESYNC_GAP_THRESHOLD + 1);
    assert.equal(r.action, 'reinject');
    assert.equal(r.state.attempts, i + 1);
    assert.equal(r.state.degraded, false);
    s = r.state;
  }
  const degraded = nextDesyncProbe(s, DESYNC_GAP_THRESHOLD + 1);
  assert.equal(degraded.action, 'degrade');
  assert.equal(degraded.state.degraded, true);
  // 已降级：后续再错位也不再动作（回升走既有 P0-5 通道）
  assert.equal(nextDesyncProbe(degraded.state, 99).action, 'none');
});

test('中途中恢复：连击归零，下次重新从第一次重注入开始', () => {
  let s = nextDesyncProbe(initialDesyncState(), 9).state;
  assert.equal(s.attempts, 1);
  s = nextDesyncProbe(s, 1).state;
  assert.deepEqual(s, initialDesyncState());
  const again = nextDesyncProbe(s, 9);
  assert.equal(again.action, 'reinject');
  assert.equal(again.state.attempts, 1);
});

test('非法 gap（NaN/Infinity）视为无错位', () => {
  const s = { attempts: 1, degraded: false };
  assert.equal(nextDesyncProbe(s, Number.NaN).action, 'none');
  assert.equal(nextDesyncProbe(s, Number.POSITIVE_INFINITY).action, 'none');
});
