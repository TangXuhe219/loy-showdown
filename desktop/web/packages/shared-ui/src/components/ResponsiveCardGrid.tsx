/**
 * ResponsiveCardGrid — 列表卡响应式网格容器（ADR-089 / RM-UI-003）。
 *
 * 列数按**容器宽度**分级：compact 1 / medium 2 / expanded 3，且列宽放不下卡片最小内容宽时逐列降档
 * （判定逻辑抽成纯函数 `cardGridColumns`，单测覆盖三档边界与「刚好放不下」）。
 * 三档边界与 `gridColumnsOf` 一致（令牌 breakpoints 600/840），差别只在**量的是容器不是窗口**：
 * 正文被 `ResponsiveLayout` 限宽 + 页面有内边距，窗口 940 时容器只有 ~900，按窗口判会多出一列把
 * 卡片裁掉（2026-11-10 实机回归）。同行卡片等高（align-items: stretch，ui.md §3.4）。
 *
 * 轨道仍用 minmax(0, 1fr)：**只**保证轨道不被内容撑宽（防的是 auto 轨道的 min-content 撑破），
 * 它并不保护内容不溢出——真正防裁切的是上面的降档判定，别把它当防线（旧注释即此误区）。
 *
 * 供阵容域六处列表复用（精灵配置 / 阵容配置（我的阵容）/ 广场最新·热门 / 广场常见 /
 * 用户主页阵容·精灵 Tab / 精灵详情页阵容 Tab）；禁止各页自写同义 grid（L2-011 / L1-016）。
 * 卡片最小内容宽不同的列表可传 `minCardWidth` 覆盖默认值（只调参数，不改本组件）。
 *
 * 用法：
 * <ResponsiveCardGrid testId="plaza_list">{cards.map(...)}</ResponsiveCardGrid>
 * 卡片子项需撑满格高时：外层 wrapper `height: '100%'` + 卡本体 `height: '100%'`。
 *
 * ✅ 符合 L1-006（数据驱动自适应）、L1-007/008（间距取令牌）、L1-009（Observer 在 effect 内建）、
 *    L3-005（响应式布局）、ui.md §3.4（同行等高）
 */
import type { ReactNode } from 'react';
import { spacing } from '../theme/tokens';
import { useContainerWidth } from '../hooks/useContainerWidth';
import { CARD_GRID_DEFAULT_MIN_CARD_WIDTH, cardGridColumns } from './cardGridColumns';

export interface ResponsiveCardGridProps {
  /** 卡片子项（每项占一格；分隔项如「加载更多」指示应放在本容器外） */
  children: ReactNode;
  /** 透传 data-testid（替换原列表容器的测试锚点） */
  testId?: string;
  /** 网格间距（默认 spacing.sm，与既有单列列表行距一致） */
  gap?: number;
  /** 卡片最小内容宽（默认 [CARD_GRID_DEFAULT_MIN_CARD_WIDTH]；列宽低于它即降档） */
  minCardWidth?: number;
}

export function ResponsiveCardGrid({
  children,
  testId,
  gap = spacing.sm,
  minCardWidth = CARD_GRID_DEFAULT_MIN_CARD_WIDTH,
}: ResponsiveCardGridProps): React.ReactElement {
  const { ref, width } = useContainerWidth<HTMLDivElement>();
  // 未测量（首帧前）保守取 1 列：测量在 useLayoutEffect 内完成、绘制前即生效，
  // 因此这一列不会被看到；宁可列表在极端情况下长一点，也不能先画一帧被裁的卡片。
  const columns = width == null ? 1 : cardGridColumns(width, { gap, minCardWidth });
  return (
    <div
      ref={ref}
      data-testid={testId}
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gap,
        alignItems: 'stretch',
      }}
    >
      {children}
    </div>
  );
}
