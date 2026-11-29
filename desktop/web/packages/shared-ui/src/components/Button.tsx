/**
 * Base button component with variant support.
 * Follows HarmonyOS design language with clean, minimal styling.
 *
 * Variants:
 * - `primary`: Solid primary color background (default)
 * - `secondary`: Outlined style with border
 * - `ghost`: Text-only, no background or border
 *
 * ✅ 符合 L1-007（禁止硬编码配置），L1-008（配置集中管理）
 * ✅ 符合 L2-005（const Widget 优先），L2-006（可变部分参数化）
 */

import React, { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { colors, spacing, typography, shadows } from '../theme/tokens';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

/** 按压缩放系数（对齐 Flutter harmony_buttons.dart _harmonyButtonScaleFactor 0.96 / 100ms） */
const PRESS_SCALE = 0.96;

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'style'> {
  /** Button visual variant */
  variant?: ButtonVariant;
  /** Button size */
  size?: ButtonSize;
  /** Optional icon to show before label */
  icon?: ReactNode;
  /** Optional icon to show after label */
  trailingIcon?: ReactNode;
  /** Full width button */
  fullWidth?: boolean;
  /** Loading state (disables button) */
  loading?: boolean;
  /** Custom styles override */
  style?: React.CSSProperties;
}

const sizeStyles: Record<ButtonSize, React.CSSProperties> = {
  sm: {
    padding: `${spacing.xs}px ${spacing.sm}px`,
    fontSize: typography.caption.fontSize,
    borderRadius: 'var(--loy-radius-sm, 6px)',
  },
  md: {
    padding: `${spacing.sm}px ${spacing.md}px`,
    fontSize: typography.body.fontSize,
    borderRadius: 'var(--loy-radius-ctrl, 8px)',
  },
  lg: {
    padding: `${spacing.md}px ${spacing.lg}px`,
    fontSize: typography.h3.fontSize,
    borderRadius: 'var(--loy-radius-md, 10px)',
  },
};

/**
 * Primary button - solid background with white text.
 * Secondary button - outlined with border.
 * Ghost button - text only, transparent background.
 */
export function Button({
  variant = 'primary',
  size = 'md',
  icon,
  trailingIcon,
  fullWidth = false,
  loading = false,
  disabled = false,
  children,
  style,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  ...rest
}: ButtonProps): React.ReactElement {
  const variantStyle = getVariantStyle(variant, disabled || loading);

  // 按压缩放反馈（Pointer 事件统一覆盖鼠标/触屏；禁用与加载态不缩放）
  const [pressed, setPressed] = useState(false);
  const interactive = !disabled && !loading;
  const pressHandlers = {
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (interactive) setPressed(true);
      onPointerDown?.(e);
    },
    onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
      setPressed(false);
      onPointerUp?.(e);
    },
    onPointerLeave: (e: React.PointerEvent<HTMLButtonElement>) => {
      setPressed(false);
      onPointerLeave?.(e);
    },
    onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => {
      setPressed(false);
      onPointerCancel?.(e);
    },
  };

  const baseStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    fontFamily: typography.fontFamily,
    fontWeight: 600,
    cursor: disabled || loading ? 'not-allowed' : 'pointer',
    border: 'none',
    // transform 按压回缩走 100ms（对齐 AnimatedScale duration），其余属性保持 0.2s
    transition:
      'transform 0.1s ease, background-color 0.2s ease, box-shadow 0.2s ease, color 0.2s ease, border-color 0.2s ease, opacity 0.2s ease',
    transform: pressed && interactive ? `scale(${PRESS_SCALE})` : undefined,
    opacity: disabled || loading ? 0.6 : 1,
    width: fullWidth ? '100%' : undefined,
    ...variantStyle,
    ...sizeStyles[size],
    ...style,
  };

  return (
    <button
      style={baseStyle}
      disabled={disabled || loading}
      {...rest}
      {...pressHandlers}
    >
      {loading ? <LoadingSpinner /> : icon}
      {children}
      {trailingIcon}
    </button>
  );
}

function getVariantStyle(
  variant: ButtonVariant,
  isDisabled: boolean,
): React.CSSProperties {
  switch (variant) {
    case 'primary':
      return {
        backgroundColor: colors.primary,
        color: colors.onPrimary,
        // v1.4 浅窄阴影（tokens.shadows.sm）
        boxShadow: 'var(--loy-shadow-sm, ' + shadows.sm + ')',
      };
    case 'secondary':
      return {
        backgroundColor: 'transparent',
        color: colors.primary,
        border: `1.5px solid ${colors.primary}`,
      };
    case 'ghost':
      return {
        backgroundColor: 'transparent',
        color: isDisabled ? colors.textSecondary : colors.primary,
      };
  }
}

/** Simple inline loading spinner */
function LoadingSpinner(): React.ReactElement {
  return (
    <span
      style={{
        width: 14,
        height: 14,
        border: '2px solid currentColor',
        borderTopColor: 'transparent',
        borderRadius: '50%',
        display: 'inline-block',
        animation: 'spin 0.6s linear infinite',
      }}
    />
  );
}