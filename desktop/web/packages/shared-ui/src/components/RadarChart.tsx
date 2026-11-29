/**
 * RadarChart — 通用 N 维雷达图（对齐 Flutter lib/widgets/radar_chart.dart）。
 *
 * 绘制规格（与原 _RadarChartPainter 一致）：
 * - 正方形布局，半径 = 边长 33%（给外侧标签留足空间）
 * - 4 层同心 N 边形网格（25/50/75/100%）+ N 条轴线（淡灰，背景元素）
 * - 数据多边形填充（中性色 10% 透明度）+ 边按两端维度色（此处取起点维度色）
 * - 顶点圆点（3px，维度色）
 * - 数值（半径 1.08 倍，9px bold，维度色）与维度名称（半径 1.38 倍，10px w600，中性 60%）
 * - 角度：-π/2 起顺时针
 *
 * ✅ 符合 L1-003（无业务逻辑，纯展示）、L1-007/008（色值取自 tokens）
 */
import { colors } from '../theme/tokens';

/** 雷达图单个维度数据 */
export interface RadarDimension {
  /** 维度名称（放在 100% 网格外侧） */
  label: string;
  /** 归一化值 0~1（决定顶点在半径上的位置） */
  normalizedValue: number;
  /** 可选原始数值标注；null 时绘制归一化值百分数 */
  displayValue?: string;
  /** 线条/顶点色；缺省用品牌色 */
  color?: string;
  /** 数值标签色；缺省回退 color（再缺省品牌色） */
  textColor?: string;
}

export interface RadarChartProps {
  /** 维度数（N 边形），如 6 维六边形 */
  nVertices: number;
  /** 各维度数据，长度须等于 nVertices */
  dimensions: RadarDimension[];
  /** SVG 边长（默认 200） */
  size?: number;
  /** 无障碍标签（aria-label；i18next 在本包不可达，调用方传 t('…')） */
  ariaLabel?: string;
}

/** 通用 N 维雷达图（SVG 实现） */
export function RadarChart({ nVertices, dimensions, size = 200, ariaLabel = '属性雷达图' }: RadarChartProps): React.ReactElement {
  const center = size / 2;
  const radius = size * 0.33; // 半径取较短边 33%，给外侧标签留足空间
  const neutral = colors.primary; // 中性色（Flutter tokens.brand）
  const labelColor = colors.textSecondary; // 维度名称（onSurface 60%）

  /** 第 i 个维度角度（从正上方 -π/2 顺时针） */
  const angleFor = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / nVertices;

  /** 角度 + 半径 → 坐标 */
  const pointAt = (i: number, r: number) => {
    const a = angleFor(i);
    return { x: center + r * Math.cos(a), y: center + r * Math.sin(a) };
  };

  /** 第 layer 层网格多边形点串 */
  const polygonPoints = (r: number) =>
    Array.from({ length: nVertices }, (_, i) => {
      const p = pointAt(i, r);
      return `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
    }).join(' ');

  /** 数据顶点（normalizedValue clamp 0~1 防溢出网格） */
  const dataPts = dimensions.map((d, i) =>
    pointAt(i, radius * Math.min(1, Math.max(0, d.normalizedValue))),
  );
  const dataPolygon = dataPts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={ariaLabel}>
      {/* 网格：4 层同心 N 边形（背景元素，淡灰） */}
      {[1, 2, 3, 4].map((layer) => (
        <polygon
          key={`grid-${layer}`}
          points={polygonPoints((radius * layer) / 4)}
          fill="none"
          stroke={colors.border}
          strokeWidth={0.5}
        />
      ))}
      {/* 轴线：中心到各顶点 */}
      {Array.from({ length: nVertices }, (_, i) => {
        const p = pointAt(i, radius);
        return (
          <line
            key={`axis-${i}`}
            x1={center}
            y1={center}
            x2={p.x}
            y2={p.y}
            stroke={colors.border}
            strokeWidth={0.5}
          />
        );
      })}
      {/* 数据多边形填充（中性色 10% 透明度） */}
      <polygon points={dataPolygon} fill={neutral} fillOpacity={0.1} />
      {/* 数据多边形边（2px，取起点维度色；Flutter 为两端渐变，此处简化） */}
      {dataPts.map((p, i) => {
        const next = dataPts[(i + 1) % nVertices];
        return (
          <line
            key={`edge-${i}`}
            x1={p.x}
            y1={p.y}
            x2={next.x}
            y2={next.y}
            stroke={dimensions[i].color ?? neutral}
            strokeWidth={2}
            strokeLinecap="round"
          />
        );
      })}
      {/* 顶点圆点（3px，维度色） */}
      {dataPts.map((p, i) => (
        <circle key={`v-${i}`} cx={p.x} cy={p.y} r={3} fill={dimensions[i].color ?? neutral} />
      ))}
      {/* 数值（1.08 倍半径，维度色 bold）与维度名称（1.38 倍半径，中性 60%） */}
      {dimensions.map((d, i) => {
        const v = pointAt(i, radius * 1.08);
        const l = pointAt(i, radius * 1.38);
        const textColor = d.textColor ?? d.color ?? neutral;
        return (
          <g key={`label-${i}`}>
            <text
              x={v.x}
              y={v.y}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={9}
              fontWeight={700}
              fill={textColor}
            >
              {d.displayValue ?? `${Math.round(d.normalizedValue * 100)}`}
            </text>
            <text
              x={l.x}
              y={l.y}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={10}
              fontWeight={600}
              fill={labelColor}
            >
              {d.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
