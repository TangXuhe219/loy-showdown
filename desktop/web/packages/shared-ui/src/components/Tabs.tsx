/**
 * Tab navigation component.
 * Renders a horizontal tab bar with active tab indicator.
 * Supports controlled mode via `activeTab` and `onTabChange`.
 *
 * ✅ 符合 L1-007（禁止硬编码配置），L1-008（配置集中管理）
 * ✅ 符合 L2-006（可变部分参数化）
 */

import React, { type ReactNode } from 'react';
import { colors, spacing, typography } from '../theme/tokens';

export interface Tab {
  /** Unique tab identifier */
  id: string;
  /** Tab label text */
  label: string;
  /** Optional icon */
  icon?: ReactNode;
  /** Whether this tab is disabled */
  disabled?: boolean;
  /** Badge count to show (e.g., notification count) */
  badge?: number;
}

export interface TabsProps {
  /** Array of tab definitions */
  tabs: Tab[];
  /** Currently active tab ID */
  activeTab: string;
  /** Callback when active tab changes */
  onTabChange: (tabId: string) => void;
  /** Content to render below the tab bar */
  children?: ReactNode;
  /** Custom styles override for the tab bar */
  style?: React.CSSProperties;
  /** Variant of the tab bar */
  variant?: 'underline' | 'filled';
}

/**
 * A tab navigation bar with active indicator.
 * Supports underline and filled variants.
 */
export function Tabs({
  tabs,
  activeTab,
  onTabChange,
  children,
  style,
  variant = 'underline',
}: TabsProps): React.ReactElement {
  const tabBarStyle: React.CSSProperties = {
    display: 'flex',
    borderBottom: variant === 'underline' ? `2px solid ${colors.border}` : 'none',
    backgroundColor: variant === 'filled' ? colors.background : 'transparent',
    borderRadius: variant === 'filled' ? 8 : 0,
    padding: variant === 'filled' ? spacing.xs : 0,
    ...style,
  };

  return (
    <div>
      <div style={tabBarStyle} role="tablist">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTab;

          const tabStyle: React.CSSProperties = {
            display: 'inline-flex',
            alignItems: 'center',
            gap: spacing.xs,
            padding: `${spacing.sm}px ${spacing.md}px`,
            fontFamily: typography.fontFamily,
            ...typography.body,
            fontWeight: isActive ? 600 : 400,
            color: isActive ? colors.primary : colors.textSecondary,
            backgroundColor: variant === 'filled' && isActive ? colors.surface : 'transparent',
            border: 'none',
            borderBottom: variant === 'underline' && isActive
              ? `2px solid ${colors.primary}`
              : '2px solid transparent',
            marginBottom: variant === 'underline' ? -2 : 0,
            borderRadius: variant === 'filled' ? 6 : 0,
            cursor: tab.disabled ? 'not-allowed' : 'pointer',
            opacity: tab.disabled ? 0.5 : 1,
            transition: 'all 0.15s ease',
            userSelect: 'none',
            whiteSpace: 'nowrap',
          };

          return (
            <button
              key={tab.id}
              style={tabStyle}
              onClick={() => {
                if (!tab.disabled) onTabChange(tab.id);
              }}
              role="tab"
              aria-selected={isActive}
              disabled={tab.disabled}
            >
              {tab.icon}
              {tab.label}
              {tab.badge != null && tab.badge > 0 && (
                <span
                  style={{
                    backgroundColor: colors.error,
                    color: '#FFFFFF', /* @theme-fixed: 错误徽标上的固定白字 */
                    fontSize: 10,
                    fontWeight: 700,
                    borderRadius: 10,
                    padding: '1px 6px',
                    minWidth: 16,
                    textAlign: 'center',
                  }}
                >
                  {tab.badge > 99 ? '99+' : tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {children && (
        <div style={{ paddingTop: spacing.md }}>{children}</div>
      )}
    </div>
  );
}