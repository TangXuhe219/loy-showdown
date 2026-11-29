/**
 * Stat bar component for displaying numeric stats (HP, energy, etc.).
 * Shows a labeled progress bar with current/max values.
 *
 * ✅ 符合 L1-007（禁止硬编码配置），L1-008（配置集中管理）
 * ✅ 符合 L2-006（可变部分参数化）
 */

import React from 'react';
import { colors, spacing, typography } from '../theme/tokens';

export interface StatBarProps {
  /** Label for the stat (e.g., "HP", "Energy") */
  label: string;
  /** Current value */
  value: number;
  /** Maximum value */
  maxValue: number;
  /** Bar color (defaults to primary) */
  color?: string;
  /** Background color for the track */
  trackColor?: string;
  /** Height of the bar in pixels */
  height?: number;
  /** Whether to show the numeric value */
  showValue?: boolean;
  /** Custom styles override */
  style?: React.CSSProperties;
}

/**
 * A horizontal stat bar with label, filled portion, and optional numeric display.
 * The fill ratio is calculated as `value / maxValue` and clamped to [0, 1].
 */
export function StatBar({
  label,
  value,
  maxValue,
  color = colors.primary,
  trackColor = colors.border,
  height = 8,
  showValue = true,
  style,
}: StatBarProps): React.ReactElement {
  const ratio = Math.min(Math.max(maxValue > 0 ? value / maxValue : 0, 0), 1);
  const percentage = Math.round(ratio * 100);

  const containerStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: spacing.xs,
    ...style,
  };

  const labelRowStyle: React.CSSProperties = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  };

  const trackStyle: React.CSSProperties = {
    width: '100%',
    height,
    backgroundColor: trackColor,
    borderRadius: height / 2,
    overflow: 'hidden',
  };

  const fillStyle: React.CSSProperties = {
    width: `${percentage}%`,
    height: '100%',
    backgroundColor: color,
    borderRadius: height / 2,
    transition: 'width 0.3s ease',
  };

  return (
    <div style={containerStyle}>
      <div style={labelRowStyle}>
        <span
          style={{
            ...typography.caption,
            color: colors.text,
            fontWeight: 600,
          }}
        >
          {label}
        </span>
        {showValue && (
          <span
            style={{
              ...typography.caption,
              color: colors.textSecondary,
            }}
          >
            {value}/{maxValue}
          </span>
        )}
      </div>
      <div style={trackStyle}>
        <div style={fillStyle} />
      </div>
    </div>
  );
}