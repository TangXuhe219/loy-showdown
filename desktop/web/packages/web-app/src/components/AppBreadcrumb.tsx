/**
 * 全站面包屑（2026-10-28 用户反馈：所有页面缺少面包屑，用户不知道自己到哪里了）。
 *
 * 适用范围（用户口径）：**只做桌面/宽屏**——Web ≥840px 与 Windows 桌面壳；
 * 移动端不做（会占用首屏高度，底部 Tab 已提供定位）。
 *
 * 渲染规则：
 * - 段数 < 2 时不渲染（4 个 Tab 根页、一级页不需要）；
 * - 中间段可点（Link），末段为当前页（aria-current，不可点）；
 * - 末段文案优先取页面注册的实体名（[useBreadcrumbTitle]），否则回落路由表标题。
 *
 * ✅ L1-003 / L1-007（颜色字号间距全部取 shared-ui 令牌）
 */
import type { CSSProperties } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '@loyshowdown/shared-ui';
import { resolveBreadcrumbs, isBreadcrumbHidden } from '../utils/breadcrumbs';
import { useBreadcrumbStore } from '../stores/breadcrumbStore';

export interface AppBreadcrumbProps {
  /** 页内行（Web 内容区顶部） / 桌面标题栏内联（Windows） */
  variant?: 'inline' | 'header';
  /** 无线索可显示时的占位（Windows 标题栏保留一级模块名用） */
  fallback?: string;
}

const ellipsis: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  maxWidth: 220,
};

export function AppBreadcrumb({ variant = 'inline', fallback }: AppBreadcrumbProps): React.ReactElement | null {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const overridePath = useBreadcrumbStore((s) => s.pathname);
  const overrideLabel = useBreadcrumbStore((s) => s.label);

  const crumbs = resolveBreadcrumbs(pathname);
  const currentLabel = overridePath === pathname && overrideLabel ? overrideLabel : null;

  if (crumbs.length < 2 || isBreadcrumbHidden(pathname)) {
    return fallback ? (
      <span style={{ fontSize: typography.titleTab.fontSize, fontWeight: 500, color: colors.text }}>{fallback}</span>
    ) : null;
  }

  const items = crumbs.map((crumb, index) => {
    const isLast = index === crumbs.length - 1;
    const label = isLast && currentLabel ? currentLabel : t(crumb.labelKey);
    return { ...crumb, label, isLast };
  });

  return (
    <nav
      aria-label={t('breadcrumb_aria')}
      data-testid="app_breadcrumb"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing.xs,
        minWidth: 0,
        padding: variant === 'inline' ? `${spacing.sm}px 0` : 0,
        fontSize: typography.caption.fontSize,
        lineHeight: typography.caption.lineHeight,
      }}
    >
      {items.map((item, index) => (
        <span key={`${item.labelKey}-${index}`} style={{ display: 'flex', alignItems: 'center', gap: spacing.xs, minWidth: 0 }}>
          {index > 0 && (
            <span aria-hidden="true" style={{ color: colors.textTertiary, flexShrink: 0 }}>
              /
            </span>
          )}
          {item.isLast || !item.path ? (
            <span
              aria-current={item.isLast ? 'page' : undefined}
              style={{
                ...ellipsis,
                color: item.isLast ? colors.text : colors.textSecondary,
                fontWeight: item.isLast ? 600 : 400,
              }}
            >
              {item.label}
            </span>
          ) : (
            <Link
              to={item.path}
              style={{
                ...ellipsis,
                color: colors.textSecondary,
                textDecoration: 'none',
                cursor: 'pointer',
                // 命中区上下各留 2px：面包屑行高较紧，纯文字命中区偏小。
                padding: '2px 0',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = colors.primary;
                e.currentTarget.style.textDecoration = 'underline';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = colors.textSecondary;
                e.currentTarget.style.textDecoration = 'none';
              }}
              onFocus={(e) => {
                e.currentTarget.style.color = colors.primary;
                e.currentTarget.style.textDecoration = 'underline';
              }}
              onBlur={(e) => {
                e.currentTarget.style.color = colors.textSecondary;
                e.currentTarget.style.textDecoration = 'none';
              }}
            >
              {item.label}
            </Link>
          )}
        </span>
      ))}
    </nav>
  );
}
