/**
 * 北京时间格式化单测（2026-12-25 用户口径：面向用户默认北京时间 UTC+8）
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/beijing-time.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBeijingDateTime } from '../src/utils/beijingTime.ts';

test('formatBeijingDateTime：UTC 过去时间换算为北京时间（跨日）', () => {
  // 2026-12-24T17:12:00Z = 北京时间 2026-12-25 01:12
  assert.equal(formatBeijingDateTime(new Date('2026-12-24T17:12:00Z')), '2026-12-25 01:12');
  // 2026-12-24T15:00:08Z = 北京时间 2026-12-24 23:00
  assert.equal(formatBeijingDateTime(new Date('2026-12-24T15:00:08Z')), '2026-12-24 23:00');
  // 午夜边界（UTC 16:00 = 北京次日 00:00，避免 24:00）
  assert.equal(formatBeijingDateTime(new Date('2026-12-24T16:00:00Z')), '2026-12-25 00:00');
});
