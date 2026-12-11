/**
 * 队伍画像展示映射（ADR-465）：把引擎 `team_shape` 转成雷达/象限的纯展示数据。
 * 只做 clamp / 百分比 / 坐标换算，不含业务判定（L1-003）。
 */
import type { TeamShape, TeamShapeAxis } from '../wasm/lineupAnalysis';

export interface ShapeRadarDimension {
  key: string;
  label: string;
  normalizedValue: number;
  displayValue: string;
}

export function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

export function shapeRadarDimensions(
  shape: TeamShape,
  labelOf: (axis: TeamShapeAxis) => string,
): ShapeRadarDimension[] {
  return shape.axes.map((axis) => ({
    key: axis.key,
    label: labelOf(axis),
    normalizedValue: clamp01(axis.value),
    displayValue: `${Math.round(clamp01(axis.value) * 100)}%`,
  }));
}

/** 象限点：SVG viewBox 0..100，内边距 4；x 右 = 主动，y 上 = 快。 */
export function quadrantPoint(x: number, y: number): { x: number; y: number } {
  return {
    x: 4 + clamp01(x) * 92,
    y: 4 + (1 - clamp01(y)) * 92,
  };
}
