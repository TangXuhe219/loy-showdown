/**
 * Card component with optional header and footer sections.
 * Follows HarmonyOS design with clean surfaces.
 *
 * v1.4 卡片标准：无框线 + 浅窄阴影（0 2px 6px/0.06），表面色差分层
 * （对齐 Flutter tintAura / HarmonyUtilityCard，阴影取 tokens.shadows.card）。
 *
 * ✅ 符合 L1-007（禁止硬编码配置），L1-008（配置集中管理）
 * ✅ 符合 L2-005（const Widget 优先），L2-006（可变部分参数化）
 */

import React, { useState, type ReactNode } from 'react';
import { colors, spacing, typography, shadows } from '../theme/tokens';

export interface CardProps {
  /** Card header content (optional) */
  header?: ReactNode;
  /** Card body content */
  children: ReactNode;
  /** Card footer content (optional) */
  footer?: ReactNode;
  /** Whether to show the standard card shadow（默认开，tokens.shadows.card） */
  elevated?: boolean;
  /** Custom styles override */
  style?: React.CSSProperties;
  /** Click handler (makes card interactive) */
  onClick?: () => void;
  /** Additional CSS class */
  className?: string;
}

/**
 * A reusable card container with optional header, body, and footer sections.
 */
export function Card({
  header,
  children,
  footer,
  elevated = true,
  style,
  onClick,
}: CardProps): React.ReactElement {
  // 按压缩放反馈（对齐 Flutter harmony_cards.dart:247 可点击卡 ScaleTransition 1.0→0.96；
  // 非可点击卡不添加交互和动画，与参考端一致）
  const [pressed, setPressed] = useState(false);
  const cardStyle: React.CSSProperties = {
    backgroundColor: colors.surface,
    borderRadius: 'var(--loy-radius-card, 12px)',
    boxShadow: elevated ? 'var(--loy-shadow-card, ' + shadows.card + ')' : 'none',
    overflow: 'hidden',
    cursor: onClick ? 'pointer' : undefined,
    transition: 'box-shadow 0.2s ease, transform 0.2s ease',
    transform: pressed && onClick ? 'scale(0.96)' : undefined,
    ...style,
  };

  return (
    <div
      style={cardStyle}
      onClick={onClick}
      onPointerDown={onClick ? () => setPressed(true) : undefined}
      onPointerUp={onClick ? () => setPressed(false) : undefined}
      onPointerLeave={onClick ? () => setPressed(false) : undefined}
      onPointerCancel={onClick ? () => setPressed(false) : undefined}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e: React.KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
    >
      {header && (
        <div
          style={{
            padding: `${spacing.md}px ${spacing.md}px 0`,
            ...typography.h3,
            color: colors.text,
          }}
        >
          {header}
        </div>
      )}
      <div style={{ padding: spacing.md }}>{children}</div>
      {footer && (
        <div
          style={{
            padding: `0 ${spacing.md}px ${spacing.md}px`,
            borderTop: `1px solid ${colors.border}`,
            paddingTop: spacing.sm,
            color: colors.textSecondary,
            ...typography.caption,
          }}
        >
          {footer}
        </div>
      )}
    </div>
  );
}