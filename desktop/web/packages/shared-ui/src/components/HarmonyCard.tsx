/**
 * HarmonyCard — HarmonyOS Utility Card（对齐 Flutter HarmonyUtilityCard）。
 *
 * 规格（来自 lib/widgets/harmony/harmony_cards.dart）：
 * - variant tintAura（默认）：纯表面色 + 无框线 + 浅窄阴影（v1.4，tokens.shadows.card）
 * - variant standard：表面色 + 1px 边框（黑 20%）+ 浅窄阴影
 * - 圆角 16px、padding 16/12、elevation 0
 * - leading 前导槽位：`Row(leading, gap, Expanded(child))`，顶部对齐
 * - 可点击时按压微交互 scale(0.96)（100ms，与按钮一致）
 *
 * ✅ 符合 L1-007/008（样式取自 tokens）、L2-006（可变部分参数化）
 */
import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { colors, shadows } from '../theme/tokens';

export type HarmonyCardVariant = 'tintAura' | 'standard';

export interface HarmonyCardProps {
  /** 卡片内容 */
  children: ReactNode;
  /** 可选左侧前导（图标/头像）；存在时布局为 Row(leading, child) */
  leading?: ReactNode;
  /** leading 与内容间距（默认 12，对齐 Spacing.md） */
  leadingSpacing?: number;
  /** 内边距（默认 '12px 16px'，对齐 harmonyCardPadding 16/12） */
  padding?: string | number;
  /** 卡片变体（默认 tintAura：无框线 + 定向阴影） */
  variant?: HarmonyCardVariant;
  /** 圆角（默认 16，对齐 AppRadius.lg） */
  borderRadius?: number;
  /** 点击回调；null 时不可点击 */
  onClick?: () => void;
  /** 自定义样式覆盖 */
  style?: CSSProperties;
}

/** HarmonyOS Utility Card */
export function HarmonyCard({
  children,
  leading,
  leadingSpacing = 12,
  padding = '12px 16px',
  borderRadius,
  variant = 'tintAura',
  onClick,
  style,
}: HarmonyCardProps): React.ReactElement {
  const isTintAura = variant === 'tintAura';
  // 按压微交互：pointer 按下 scale(0.96)，抬起/离开恢复（对齐 Flutter 100ms 动画）
  const [pressed, setPressed] = useState(false);

  const cardStyle: CSSProperties = {
    background: colors.surface,
    borderRadius: borderRadius === undefined ? 'var(--loy-radius-card, 16px)' : borderRadius,
    // tintAura 无框线；standard 加 1px 黑 20% 边框（对齐 compDivider）
    // v1.4：两变体统一浅窄阴影（tokens.shadows.card）
    border: isTintAura ? 'none' : `1px solid ${colors.borderStrong}`,
    boxShadow: 'var(--loy-shadow-card, ' + shadows.card + ')',
    padding,
    cursor: onClick ? 'pointer' : 'default',
    // 按压微交互：scale 0.96（100ms，对齐 Flutter _HarmonyUtilityCardState）
    transition: onClick ? 'transform 0.1s ease-in-out' : undefined,
    transform: pressed ? 'scale(0.96)' : undefined,
    ...style,
  };

  // leading 存在 → Row 布局（顶部对齐）
  const content = leading ? (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: leadingSpacing }}>
      <div style={{ flexShrink: 0 }}>{leading}</div>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  ) : (
    children
  );

  return (
    <div
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onPointerDown={onClick ? () => setPressed(true) : undefined}
      onPointerUp={onClick ? () => setPressed(false) : undefined}
      onPointerLeave={onClick ? () => setPressed(false) : undefined}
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
      style={cardStyle}
    >
      {content}
    </div>
  );
}
