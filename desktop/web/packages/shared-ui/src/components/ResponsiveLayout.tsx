/**
 * ResponsiveLayout — 自适应布局外壳（对齐 Flutter ResponsiveConstrained / ResponsiveScaffold）。
 *
 * 行为（与 Flutter lib/theme/responsive.dart 一致）：
 * - 宽屏：内容居中并限制最大宽度（默认 1120），避免元素被拉得过宽
 * - 窄屏（compact）：约束在窄宽度下不生效，内容自动铺满
 * - 配合 useWindowClass / gridColumnsOf 实现 Flutter 同款三档自适应
 *
 * 用法：
 * <ResponsiveLayout>{页面内容}</ResponsiveLayout>       // 限宽 1120 居中
 * const wc = useWindowClass();                            // compact/medium/expanded
 * const cols = gridColumnsOf(wc);                         // 1/2/3
 *
 * ✅ 符合 L1-006（数据驱动自适应）、L3-005（响应式布局）
 */
import type { ReactNode } from 'react';
import type { WindowClass } from '../hooks/useMediaQuery';

/**
 * 壳层正文列宽度（单一真相源，2026-09-24）：App.tsx 的页面正文与本组件的默认值共用，
 * 供需要**脱离页面流**（`position: fixed` 浮层）但仍要与正文列左右对齐的组件消费——
 * 禁止在组件内另写 1120 字面量（映射 L1-007 / L1-016 收敛不变量）。
 */
export const CONTENT_MAX_WIDTH = 1120;

export interface ResponsiveLayoutProps {
  /** 内容最大宽度（仅宽屏生效，窄屏自动铺满）；默认 [CONTENT_MAX_WIDTH]（与原 Flutter Web 一致）；
      传 `null` 表示不限宽（开发机工具页：标定画布等需要吃满窗口宽度） */
  maxWidth?: number | null;
  children: ReactNode;
}

/** 宽屏居中限宽容器（窄屏自动铺满，等价 Flutter ResponsiveConstrained；maxWidth=null 时退化为全宽容器） */
export function ResponsiveLayout({ maxWidth = CONTENT_MAX_WIDTH, children }: ResponsiveLayoutProps): React.ReactElement {
  return (
    <div style={{ maxWidth: maxWidth ?? undefined, margin: '0 auto', width: '100%', boxSizing: 'border-box' }}>
      {children}
    </div>
  );
}

/**
 * 按窗口档位返回栅格列数（等价 Flutter Responsive.gridColumns）：
 * compact 1 / medium 2 / expanded 3。
 * 用于需要显式列数的场景；CSS Grid auto-fill 可替代。
 */
export function gridColumnsOf(windowClass: WindowClass): number {
  switch (windowClass) {
    case 'compact':
      return 1;
    case 'medium':
      return 2;
    case 'expanded':
      return 3;
  }
}
