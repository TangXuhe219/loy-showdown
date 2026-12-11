/**
 * 队伍画像（ADR-465）：二维象限 + 六轴雷达。
 *
 * 只渲染引擎输出 `team_shape`（L1-003）；颜色/间距/圆角走 shared-ui 令牌（L1-007）。
 * 轴标签按 key 本地化，引擎 `label` 仅 zh 兜底；`evidence` 原样展示（契约 §3.3g）。
 */
import { useTranslation } from 'react-i18next';
import { RadarChart, colors, spacing } from '@loyshowdown/shared-ui';
import type { LineupAnalysis, TeamShapeAxis } from '../../../wasm/lineupAnalysis';
import { clamp01, quadrantPoint, shapeRadarDimensions } from '../../../core/teamShapeView';
import { SectionCard } from './ReportSections';

const AXIS_I18N: Record<string, string> = {
  self_containment: 'lineup_shape_axis_self_containment',
  tempo: 'lineup_shape_axis_tempo',
  burst: 'lineup_shape_axis_burst',
  bulk: 'lineup_shape_axis_bulk',
  coverage: 'lineup_shape_axis_coverage',
  resource: 'lineup_shape_axis_resource',
};

function QuadrantMap({ x, y }: { x: number; y: number }) {
  const { t } = useTranslation();
  const p = quadrantPoint(x, y);
  return (
    <svg
      width={220}
      height={220}
      viewBox="0 0 100 100"
      role="img"
      aria-label={t('lineup_shape_map_aria')}
      data-testid="lineup_shape_map"
    >
      <rect
        x="4"
        y="4"
        width="92"
        height="92"
        rx="2"
        fill={colors.surfaceSecondary}
        stroke={colors.border}
        strokeWidth="0.6"
      />
      <line x1="50" y1="4" x2="50" y2="96" stroke={colors.border} strokeDasharray="2 2" strokeWidth="0.5" />
      <line x1="4" y1="50" x2="96" y2="50" stroke={colors.border} strokeDasharray="2 2" strokeWidth="0.5" />
      <text x="27" y="24" textAnchor="middle" fontSize="7" fill={colors.textSecondary}>
        {t('lineup_shape_quadrant_reactive_fast')}
      </text>
      <text x="73" y="24" textAnchor="middle" fontSize="7" fill={colors.textSecondary}>
        {t('lineup_shape_quadrant_proactive_fast')}
      </text>
      <text x="27" y="78" textAnchor="middle" fontSize="7" fill={colors.textSecondary}>
        {t('lineup_shape_quadrant_reactive_slow')}
      </text>
      <text x="73" y="78" textAnchor="middle" fontSize="7" fill={colors.textSecondary}>
        {t('lineup_shape_quadrant_proactive_slow')}
      </text>
      <circle cx={p.x} cy={p.y} r="4" fill={colors.primary} stroke={colors.surface} strokeWidth="1.2" />
    </svg>
  );
}

export function TeamShapeSection({ analysis }: { analysis: LineupAnalysis }) {
  const { t } = useTranslation();
  const shape = analysis.team_shape;
  if (!shape || shape.axes.length === 0) return null;

  const axisLabel = (axis: TeamShapeAxis) => {
    const key = AXIS_I18N[axis.key];
    return key ? t(key) : axis.label;
  };
  const dimensions = shapeRadarDimensions(shape, axisLabel);

  return (
    <SectionCard title={t('lineup_shape_title')} testId="lineup_team_shape">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.md, alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
          <QuadrantMap x={shape.map.x} y={shape.map.y} />
          <div style={{ fontSize: 10, color: colors.textSecondary, textAlign: 'center', maxWidth: 220 }}>
            {t('lineup_shape_axis_hint')}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
          <RadarChart
            nVertices={dimensions.length}
            dimensions={dimensions}
            size={240}
            ariaLabel={t('lineup_shape_radar_aria')}
          />
          <div style={{ fontSize: 10, color: colors.textSecondary }}>
            {t('lineup_shape_calibration_absolute')}
          </div>
        </div>
        <div style={{ flex: '1 1 240px', minWidth: 220, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {shape.axes.map((axis) => (
            <div
              key={axis.key}
              data-testid={`lineup_shape_axis_${axis.key}`}
              style={{ fontSize: 11, lineHeight: 1.55, color: colors.textSecondary }}
            >
              <span style={{ fontWeight: 700, color: colors.text }}>{axisLabel(axis)}</span>{' '}
              <span style={{ fontWeight: 700, color: colors.primary }}>
                {Math.round(clamp01(axis.value) * 100)}%
              </span>{' '}
              {axis.evidence.join('；')}
            </div>
          ))}
        </div>
      </div>
      <div
        style={{
          marginTop: spacing.sm,
          paddingTop: spacing.sm,
          borderTop: `1px solid ${colors.border}`,
          fontSize: 10,
          lineHeight: 1.5,
          color: colors.textSecondary,
        }}
      >
        {t('lineup_shape_note')}
      </div>
    </SectionCard>
  );
}
