/**
 * SearchFilterBar — 搜索栏组件（对齐 Flutter lib/widgets/search_filter_bar.dart）。
 *
 * 行为（与 Flutter 图鉴/技能页一致）：
 * - 输入变化实时回调 onChange（页面据此处理"清空立即恢复全量"）
 * - 回车/搜索键触发 onSubmit（页面据此执行查询，避免每次按键重算）
 * - value 非空时显示清除按钮（点击触发 onChange('')）
 *
 * 样式：surface 底 + 12px 圆角 + 1px 边框（对齐 harmony 输入框）。
 *
 * ✅ 符合 L1-007/008（样式取自 tokens）、L2-011（搜索栏统一，消除页面重复）
 */
import type { CSSProperties } from 'react';
import { colors, spacing } from '../theme/tokens';

export interface SearchFilterBarProps {
  /** 输入框当前值 */
  value: string;
  /** 占位提示（调用方需传入翻译后的文案） */
  placeholder?: string;
  /** 输入变化回调（清空时也触发，页面据此恢复全量列表） */
  onChange: (value: string) => void;
  /** 回车/搜索键回调（执行查询） */
  onSubmit: (value: string) => void;
  /** 自动聚焦 */
  autoFocus?: boolean;
  /** 清除按钮的无障碍标签（如 t('search_clear')） */
  clearLabel?: string;
  /** 自定义样式覆盖 */
  style?: CSSProperties;
}

/** 放大镜图标（内联 SVG，避免引入图标库） */
function SearchIcon(): React.ReactElement {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="11" cy="11" r="7" stroke={colors.textTertiary} strokeWidth="2" />
      <line x1="16.5" y1="16.5" x2="21" y2="21" stroke={colors.textTertiary} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** 搜索栏 */
export function SearchFilterBar({
  value,
  placeholder,
  onChange,
  onSubmit,
  autoFocus = false,
  clearLabel = 'Clear',
  style,
}: SearchFilterBarProps): React.ReactElement {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.sm,
        padding: '10px 14px',
        borderRadius: 12,
        border: `1px solid ${colors.border}`,
        background: colors.surface,
        transition: 'border-color 0.15s ease',
        flex: 1,
        minWidth: 220,
        ...style,
      }}
    >
      <SearchIcon />
      <input
        type="search"
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onSubmit(value.trim());
        }}
        style={{
          flex: 1,
          border: 'none',
          outline: 'none',
          background: 'transparent',
          fontSize: 14,
          color: colors.text,
          minWidth: 0,
        }}
      />
      {value && (
        <button
          aria-label={clearLabel}
          onClick={() => onChange('')}
          style={{
            border: 'none',
            background: colors.surfaceSecondaryStrong,
            color: colors.textSecondary,
            width: 18,
            height: 18,
            borderRadius: '50%',
            fontSize: 11,
            lineHeight: 1,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            padding: 0,
          }}
        >
          ✕
        </button>
      )}
    </div>
  );
}
