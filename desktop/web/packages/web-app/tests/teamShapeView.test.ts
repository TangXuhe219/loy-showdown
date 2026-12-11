/**
 * 队伍画像展示映射单测（ADR-465）。
 *
 * 运行：node --import ./tests/ts-resolve-hook.mjs --test tests/teamShapeView.test.ts
 *
 * 覆盖：六轴顺序/标签映射/0..1 clamp/百分比、象限坐标换算。
 *
 * ✅ 符合 L2-004（纯函数可脱离平台单测）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { clamp01, quadrantPoint, shapeRadarDimensions } from '../src/core/teamShapeView.ts';
import type { TeamShape } from '../src/wasm/lineupAnalysis.ts';

function sampleShape(): TeamShape {
  return {
    version: 1,
    shape_rev: 'team-shape/1.0.0',
    calibration: 'absolute_0_1',
    map: {
      x: 0.62,
      y: 0.71,
      x_key: 'self_containment',
      y_key: 'tempo',
      x_label: '自闭度',
      y_label: '节奏',
    },
    axes: [
      { key: 'self_containment', label: '自闭度', value: 0.62, evidence: ['应对技 2 个'] },
      { key: 'tempo', label: '节奏', value: 0.71, evidence: ['速度中位 138'] },
      { key: 'burst', label: '爆发', value: 0.5, evidence: ['高威力技 3 个'] },
      { key: 'bulk', label: '耐久', value: 0.44, evidence: ['物耐 18.2'] },
      { key: 'coverage', label: '覆盖', value: 0.71, evidence: ['克制覆盖 12/18'] },
      { key: 'resource', label: '资源', value: 0.58, evidence: ['均费 2.8'] },
    ],
  };
}

test('shapeRadarDimensions 保持六轴顺序并按 key 映射标签', () => {
  const dims = shapeRadarDimensions(sampleShape(), (axis) => `t:${axis.key}`);
  assert.equal(dims.length, 6);
  assert.deepEqual(
    dims.map((d) => d.key),
    ['self_containment', 'tempo', 'burst', 'bulk', 'coverage', 'resource'],
  );
  assert.equal(dims[0].label, 't:self_containment');
  assert.equal(dims[0].normalizedValue, 0.62);
  assert.equal(dims[0].displayValue, '62%');
});

test('shapeRadarDimensions clamp 越界与 NaN，不把坏值画进雷达', () => {
  const shape = sampleShape();
  shape.axes[0] = { ...shape.axes[0], value: 1.7 };
  shape.axes[1] = { ...shape.axes[1], value: Number.NaN };
  const dims = shapeRadarDimensions(shape, (axis) => axis.label);
  assert.equal(dims[0].normalizedValue, 1);
  assert.equal(dims[0].displayValue, '100%');
  assert.equal(dims[1].normalizedValue, 0);
  assert.equal(dims[1].displayValue, '0%');
  assert.equal(clamp01(Number.POSITIVE_INFINITY), 0);
});

test('quadrantPoint 把 0..1 映射到 SVG 4..96，y 轴向上为快', () => {
  assert.deepEqual(quadrantPoint(0, 0), { x: 4, y: 96 });
  assert.deepEqual(quadrantPoint(1, 1), { x: 96, y: 4 });
  assert.deepEqual(quadrantPoint(0.5, 0.5), { x: 50, y: 50 });
  assert.deepEqual(quadrantPoint(-1, 2), { x: 4, y: 4 });
});
