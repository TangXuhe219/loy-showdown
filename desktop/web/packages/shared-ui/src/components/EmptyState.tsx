/**
 * EmptyState — 空状态 / 无结果占位（对齐 Flutter lib/widgets/empty_state.dart）。
 *
 * 规格：
 * - icon 64px（三级文本色）+ title（w600 / -0.22 字距 / 二级文本色）
 * - 可选 subtitle（三级文本色）+ 引导操作按钮（actionLabel）
 *
 * 说明：Flutter 用 Material Icons，Web 端未引入图标库，
 * icon 参数接受 emoji/字符（如 "🗂"、"📭"）；重试场景传 "🔄"。
 *
 * ✅ 符合 L1-007/008（样式取自 tokens）、L2-011（统一空状态消除页面重复）
 */
import type { CSSProperties } from 'react';
import { colors, spacing, typography } from '../theme/tokens';

export interface EmptyStateProps {
  /** 空状态图标（emoji/字符，Flutter 用 Material Icons 的等价物） */
  icon?: string;
  /** 主标题（如"暂无数据"） */
  title: string;
  /** 副标题（说明性文字） */
  subtitle?: string;
  /** 引导操作按钮文字（如"重试"/"去创建"）；不传则不渲染按钮 */
  actionLabel?: string;
  /** 引导操作回调 */
  onAction?: () => void;
  /** 自定义样式覆盖 */
  style?: CSSProperties;
}

/** 空状态占位组件 */
export function EmptyState({
  icon,
  title,
  subtitle,
  actionLabel,
  onAction,
  style,
}: EmptyStateProps): React.ReactElement {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: spacing.xl,
        gap: spacing.md,
        textAlign: 'center',
        ...style,
      }}
    >
      {icon && (
        <div style={{ fontSize: 48, lineHeight: 1, opacity: 0.4 }} aria-hidden>
          {icon}
        </div>
      )}
      <div
        style={{
          ...typography.body,
          fontSize: 16,
          fontWeight: 600,
          letterSpacing: -0.22,
          color: colors.textSecondary,
        }}
      >
        {title}
      </div>
      {subtitle && (
        <div style={{ ...typography.bodySmall, color: colors.textTertiary, maxWidth: 320 }}>
          {subtitle}
        </div>
      )}
      {actionLabel && onAction && (
        <button
          onClick={onAction}
          style={{
            marginTop: spacing.sm,
            padding: '10px 24px',
            borderRadius: 12,
            border: 'none',
            background: colors.primary,
            color: colors.onPrimary,
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
            transition: 'background 0.15s ease',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = colors.primaryHover;
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = colors.primary;
          }}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
