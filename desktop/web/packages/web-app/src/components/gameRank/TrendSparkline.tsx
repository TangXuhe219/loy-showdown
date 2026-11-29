/**
 * 极简 SVG 折线（ADR-384 趋势页）：不引图表库（包体/令牌治理双重考虑），
 * 只画「点序列 + 基线」，颜色/尺寸由调用方从 tokens 传入。
 *
 * 口径：`values` 为升序时间点；点不足 2 个不画线（返回 null，由调用方给显式说明，
 * 禁止用单点连出一条直线冒充趋势）。
 */
import { colors } from '@loyshowdown/shared-ui';

export interface TrendSparklineProps {
  values: number[];
  /** 折线颜色（tokens）。 */
  color: string;
  /** 高度（px）。 */
  height?: number;
  /** 线宽（viewBox 单位）。 */
  strokeWidth?: number;
  /** 最大值/最小值标注文案（调用方格式化）。 */
  minLabel?: string;
  maxLabel?: string;
  /**
   * 反向纵轴：用于「名次」这类**数值越小越好**的指标（第 1 名画在顶部）。
   * 缺省 false = 常规（大值在上）。
   */
  invert?: boolean;
}

const VIEW_W = 100;
const VIEW_H = 32;

export function TrendSparkline({
  values,
  color,
  height = 54,
  strokeWidth = 2,
  minLabel,
  maxLabel,
  invert = false,
}: TrendSparklineProps) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const x = (i: number) => (i / (values.length - 1)) * VIEW_W;
  // span=0（全期持平）→ 画中线，避免除零且视觉上表达「没有变化」
  const y = (v: number) =>
    span === 0 ? VIEW_H / 2 : invert ? ((v - min) / span) * VIEW_H : VIEW_H - ((v - min) / span) * VIEW_H;
  const points = values.map((v, i) => `${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' ');
  const last = values.length - 1;

  return (
    <div style={{ position: 'relative', width: '100%', height }}>
      <svg
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        preserveAspectRatio="none"
        style={{ width: '100%', height: '100%', display: 'block' }}
        role="img"
        aria-label={`${minLabel ?? min} ~ ${maxLabel ?? max}`}
      >
        <line
          x1={0}
          y1={VIEW_H / 2}
          x2={VIEW_W}
          y2={VIEW_H / 2}
          stroke={colors.border}
          strokeWidth={0.5}
          strokeDasharray="2 2"
        />
        <polyline
          points={points}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        <circle cx={x(last)} cy={y(values[last])} r={2.2} fill={color} />
      </svg>
    </div>
  );
}
