/**
 * 轻量 SVG 折线图（ADR-133 P4）——零依赖，环境指数分数波动与远期梯度变化表共用。
 *
 * 实际实现效果：固定视口高度的 SVG 折线（多序列：实线/虚线区分），X 轴取序列标签
 * 首/中/末三标，Y 轴固定 0~100（百分制分数）；容器尺寸与序列内容无关——切换
 * 7d/30d/赛季粒度只换数据序列，图表位置尺寸不变（ADR-133 用户口径）。
 *
 * ✅ 符合 L1-007（颜色由调用方传入令牌值）、L2-008（单一职责小组件）
 */
import { useId } from 'react';

export interface MiniLineSeries {
  label: string;
  /** 与 labels 等长；null = 该点缺失（断线不画）。 */
  values: Array<number | null>;
  color: string;
  /** 虚线（区分第二序列）。 */
  dashed?: boolean;
}

/** 折线图（labels 空 / 全空值 → 渲染空框占位，尺寸不变防跳位）。 */
export function MiniLineChart({
  labels,
  series,
  height = 132,
}: {
  labels: string[];
  series: MiniLineSeries[];
  height?: number;
}) {
  const clipId = useId();
  const W = 560;
  const H = height;
  const padL = 34;
  const padR = 10;
  const padT = 10;
  const padB = 22;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const n = labels.length;
  const xOf = (i: number) => (n <= 1 ? padL + innerW / 2 : padL + (innerW * i) / (n - 1));
  const yOf = (v: number) => padT + innerH * (1 - Math.min(100, Math.max(0, v)) / 100);

  const gridYs = [0, 25, 50, 75, 100];
  const xTicks = n === 0 ? [] : n <= 2 ? labels.map((l, i) => [i, l] as const) : [0, Math.floor((n - 1) / 2), n - 1].map((i) => [i, labels[i]] as const);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: '100%', height: H, display: 'block' }}
      role="img"
      aria-label={series.map((s) => s.label).join(' / ')}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={padL} y={padT} width={innerW} height={innerH} />
        </clipPath>
      </defs>
      {/* Y 轴网格（0/25/50/75/100） */}
      {gridYs.map((v) => (
        <g key={v}>
          <line x1={padL} y1={yOf(v)} x2={W - padR} y2={yOf(v)} stroke="rgba(128,128,128,0.18)" strokeWidth={1} /> {/* @theme-fixed: 图表中性灰（数据可视化，不随主题） */}
          <text x={padL - 6} y={yOf(v) + 3} fontSize={9} textAnchor="end" fill="rgba(128,128,128,0.8)"> {/* @theme-fixed: 图表中性灰（数据可视化，不随主题） */}
            {v}
          </text>
        </g>
      ))}
      {/* X 轴标签（首/中/末） */}
      {xTicks.map(([i, label]) => (
        <text key={i} x={xOf(i)} y={H - 6} fontSize={9} textAnchor="middle" fill="rgba(128,128,128,0.8)"> {/* @theme-fixed: 图表中性灰（数据可视化，不随主题） */}
          {label}
        </text>
      ))}
      {/* 折线（缺失点断线） */}
      <g clipPath={`url(#${clipId})`}>
        {series.map((s) => {
          const segs: string[] = [];
          let open = false;
          s.values.forEach((v, i) => {
            if (v == null) {
              open = false;
              return;
            }
            segs.push(`${open ? 'L' : 'M'}${xOf(i)},${yOf(v)}`);
            open = true;
          });
          return (
            <g key={s.label}>
              <path
                d={segs.join(' ')}
                fill="none"
                stroke={s.color}
                strokeWidth={1.8}
                strokeDasharray={s.dashed ? '5 4' : undefined}
                strokeLinejoin="round"
              />
              {s.values.map((v, i) =>
                v == null ? null : <circle key={i} cx={xOf(i)} cy={yOf(v)} r={2} fill={s.color} />,
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}
