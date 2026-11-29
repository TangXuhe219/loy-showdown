/**
 * 页面注册「面包屑末级实体名」（2026-10-28）。
 *
 * 用法（详情页拿到数据后调用一次，无需清理）：
 * ```tsx
 * useBreadcrumbTitle(pet?.name);
 * ```
 * 传空值 = 不覆盖（回落路由表的通用标题）。
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useBreadcrumbStore } from '../stores/breadcrumbStore';

export function useBreadcrumbTitle(label?: string | null): void {
  const { pathname } = useLocation();
  const setLabel = useBreadcrumbStore((s) => s.setLabel);
  const trimmed = label?.trim() ?? '';

  useEffect(() => {
    setLabel(pathname, trimmed.length > 0 ? trimmed : null);
  }, [pathname, trimmed, setLabel]);
}
