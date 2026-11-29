/**
 * 综合热度「四段构成条」（ADR-384 D3）。
 *
 * 单源口径：四段权重/顺序/文案键全部来自 `gameRankView.COMPOSITION_PARTS`，本组件只按
 * `contribution`（各段 = 100 × 权重 × 归一值）画条——条长总和 = 热度（0~100 标尺），
 * 因此**条长可直接跨族系比较**，且一眼能看出分值来自人数还是分数。
 *
 * 配色（复用令牌，不新造）：人数=primary / 最高分=accent / 平均分=success / 最低分=textTertiary；
 * 图例与条同源，避免「颜色含义靠猜」。最低分用灰阶：它是「门槛底线」语义，且与两条蓝/绿区分开
 * （首版平均分用 info 与人数 primary 同为蓝系，截图对比下难以分辨）。
 *
 * ✅ 符合 L1-007/008（颜色取 tokens）、L2-018（复用既有令牌，未新增视觉变量）
 */
import { useTranslation } from 'react-i18next';
import { colors, borderRadius } from '@loyshowdown/shared-ui';
import { deltaColor, useDeltaColors } from '../../hooks/useDeltaColors';
import type { HeatComposition } from '../../api/gameRank';
import { COMPOSITION_PARTS, formatHeat } from '../../data/gameRankView';

/** 四段固定配色（与图例同源；顺序 = COMPOSITION_PARTS）。 */
export const COMPOSITION_COLORS: Record<keyof HeatComposition, string> = {
  population: colors.primary,
  top1: colors.accent,
  mean: colors.success,
  min: colors.textTertiary,
};

export interface HeatCompositionBarProps {
  contribution: HeatComposition;
  heat: number;
  /** 条高（默认 8；详情页放大到 12）。 */
  height?: number;
  /** 是否在段内显示数值（只有够宽时才显示，默认关）。 */
  showValues?: boolean;
}

/** 堆叠条：总长 = heat（0~100 标尺），四段按贡献值切分。 */
export function HeatCompositionBar({
  contribution,
  heat,
  height = 8,
  showValues = false,
}: HeatCompositionBarProps) {
  return (
    <div
      data-testid="heat_composition_bar"
      style={{
        display: 'flex',
        width: '100%',
        height,
        borderRadius: height / 2,
        overflow: 'hidden',
        background: colors.surfaceSecondary,
      }}
      aria-label={`${formatHeat(heat)} / 100`}
    >
      {COMPOSITION_PARTS.map((part) => {
        const value = contribution[part.key] ?? 0;
        if (value <= 0) return null;
        return (
          <div
            key={part.key}
            title={`${part.weight * 100}% · ${formatHeat(value)}`}
            style={{
              width: `${Math.min(100, value)}%`,
              background: COMPOSITION_COLORS[part.key],
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              fontSize: 10,
              fontWeight: 700,
              color: colors.onPrimary,
            }}
          >
            {showValues && value >= 12 ? formatHeat(value) : null}
          </div>
        );
      })}
    </div>
  );
}

/** 图例（权重 + 名称 + 颜色），详情页与列表页共用。 */
export function HeatCompositionLegend({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="heat_composition_legend"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: compact ? 10 : 16,
        fontSize: compact ? 11 : 12,
        color: colors.textSecondary,
      }}
    >
      {COMPOSITION_PARTS.map((part) => (
        <span key={part.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: borderRadius.round,
              background: COMPOSITION_COLORS[part.key],
              display: 'inline-block',
            }}
          />
          {t(part.i18nKey)} {Math.round(part.weight * 100)}%
        </span>
      ))}
    </div>
  );
}

/** 名次变化徽标：↑前进 / ↓后退 / —持平；颜色跟随「涨跌配色」设置（ADR-395 D5）。 */
export function RankDeltaBadge({ delta }: { delta: number | null }) {
  const palette = useDeltaColors();
  if (delta === null) return null;
  const color = deltaColor(palette, delta);
  const text = delta === 0 ? '—' : delta > 0 ? `↑${delta}` : `↓${Math.abs(delta)}`;
  return (
    <span
      data-testid="rank_delta_badge"
      style={{ fontSize: 11, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums' }}
    >
      {text}
    </span>
  );
}
