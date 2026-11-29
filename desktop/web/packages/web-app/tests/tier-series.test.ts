/**
 * 精灵梯度分时间序列单测（ADR-133 P6）。
 *
 * 覆盖面：逐桶取分/取档（公式复用 calculatePetCompositeScore / calculatePetTiers，
 * 不新造）、缺席桶 → null 断线不补零、名字归一兜底（零宽脏名）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { tierSeriesFor } from '../src/core/tierSeries';
import type { PetUsageEntry } from '../src/api/analytics';

function entry(pet_name: string, usage_count: number, win_rate: number): PetUsageEntry {
  return {
    pet_name,
    usage_count,
    win_count: Math.round(usage_count * win_rate),
    loss_count: usage_count - Math.round(usage_count * win_rate),
    win_rate,
    lead_count: 0,
  };
}

test('梯度序列：逐桶取分取档，缺席桶 null 断线', () => {
  const buckets = [
    {
      bucket: '2026-10-10',
      entries: [entry('甲', 10, 0.6), entry('乙', 4, 0.4), entry('丙', 1, 0.2)],
    },
    {
      bucket: '2026-10-11',
      // 甲缺席该桶
      entries: [entry('乙', 8, 0.5), entry('丙', 2, 0.3)],
    },
  ];
  const series = tierSeriesFor(buckets, '甲');
  assert.equal(series.length, 2);
  // 桶1：甲 usage 10 = max → score = 0.6×0.5 + 1.0×0.5 = 0.8，T0（3 只里前 10% 头名）。
  assert.equal(series[0].score, 0.8);
  assert.equal(series[0].tier, 'T0');
  // 桶2：缺席 → null（断线），不补零。
  assert.equal(series[1].score, null);
  assert.equal(series[1].tier, null);
});

test('梯度序列：名字归一兜底（零宽脏名对位）', () => {
  const dirty = String.fromCharCode(0x200b) + '甲';
  const buckets = [{ bucket: '2026-10-10', entries: [entry(dirty, 5, 0.5)] }];
  const series = tierSeriesFor(buckets, '甲');
  assert.equal(series[0].score, 0.75, '归一命中：usage=max → 0.5×0.5 + 1.0×0.5 = 0.75');
  assert.equal(series[0].tier, 'T0');
});
