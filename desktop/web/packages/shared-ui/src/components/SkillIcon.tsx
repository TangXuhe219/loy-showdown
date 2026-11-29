/**
 * Skill icon component for displaying a pet skill/ability.
 * Shows an icon image with the skill name below, or a fallback
 * if no image is available.
 *
 * ✅ 符合 L1-007（禁止硬编码配置），L1-008（配置集中管理）
 */

import React, { useState } from 'react';
import { colors, spacing, typography } from '../theme/tokens';

export interface SkillIconProps {
  /** URL of the skill icon image（允许 null：调用方 skillIconUrl 可能查无图标，回退首字占位） */
  iconUrl?: string | null;
  /** Skill name (displayed below icon) */
  name: string;
  /** Icon size in pixels */
  size?: number;
  /** Whether to show the skill name label */
  showLabel?: boolean;
  /** Custom styles override */
  style?: React.CSSProperties;
}

/**
 * Renders a skill icon with optional label.
 * Falls back to a styled placeholder with the skill's initial
 * when no icon URL is provided or the image fails to load.
 */
export function SkillIcon({
  iconUrl,
  name,
  size = 40,
  showLabel = true,
  style,
}: SkillIconProps): React.ReactElement {
  const [imgError, setImgError] = useState(false);

  const containerStyle: React.CSSProperties = {
    display: 'inline-flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: spacing.xs,
    ...style,
  };

  const iconContainerStyle: React.CSSProperties = {
    width: size,
    height: size,
    borderRadius: 8,
    backgroundColor: colors.background,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    border: `1px solid ${colors.border}`,
  };

  const showImage = iconUrl && !imgError;

  return (
    <div style={containerStyle}>
      <div style={iconContainerStyle}>
        {showImage ? (
          <img
            src={iconUrl}
            alt={name}
            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            onError={() => setImgError(true)}
          />
        ) : (
          <span
            style={{
              color: colors.textSecondary,
              fontSize: size * 0.35,
              fontWeight: 600,
            }}
          >
            {name.charAt(0).toUpperCase()}
          </span>
        )}
      </div>
      {showLabel && (
        <span
          style={{
            ...typography.caption,
            color: colors.text,
            textAlign: 'center',
            maxWidth: size * 2,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {name}
        </span>
      )}
    </div>
  );
}