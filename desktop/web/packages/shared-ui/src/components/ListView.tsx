/**
 * Virtualized list component for efficiently rendering large datasets.
 * Uses windowing to only render visible items, improving scroll performance.
 *
 * ✅ 符合 L1-006（数据驱动优先：列表必须使用 Builder）
 * ✅ 符合 L1-010（长列表必须使用虚拟化）
 * ✅ 符合 L2-006（可变部分参数化）
 */

import React, { useRef, useState, useCallback, useEffect, type ReactNode } from 'react';
import { colors, spacing } from '../theme/tokens';

export interface ListViewProps<T> {
  /** Array of data items to render */
  items: T[];
  /** Render function for each item */
  renderItem: (item: T, index: number) => ReactNode;
  /** Estimated height of each item in pixels (for scroll calculation) */
  itemHeight: number;
  /** Number of items to render above/below the visible area */
  overscan?: number;
  /** Key extractor function */
  keyExtractor: (item: T, index: number) => string;
  /** Optional header */
  header?: ReactNode;
  /** Optional footer (e.g., loading indicator) */
  footer?: ReactNode;
  /** Empty state content */
  emptyState?: ReactNode;
  /** 空态兜底文案（仅 emptyState 未传时显示；i18next 在本包不可达，调用方传 t('…')） */
  emptyText?: string;
  /** Container height (defaults to 400px) */
  height?: number | string;
  /** Custom styles override */
  style?: React.CSSProperties;
  /** Scroll event handler */
  onScroll?: (scrollTop: number) => void;
}

/**
 * A virtualized list that only renders items within the visible viewport.
 * Use for long lists (50+ items) to maintain smooth scrolling performance.
 */
export function ListView<T>({
  items,
  renderItem,
  itemHeight,
  overscan = 5,
  keyExtractor,
  header,
  footer,
  emptyState,
  emptyText = '暂无数据',
  height = 400,
  style,
  onScroll,
}: ListViewProps<T>): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(
    typeof height === 'number' ? height : 400,
  );

  useEffect(() => {
    if (containerRef.current) {
      setContainerHeight(containerRef.current.clientHeight);
    }
  }, []);

  const handleScroll = useCallback(() => {
    if (containerRef.current) {
      const top = containerRef.current.scrollTop;
      setScrollTop(top);
      onScroll?.(top);
    }
  }, [onScroll]);

  const totalHeight = items.length * itemHeight;
  const startIndex = Math.max(0, Math.floor(scrollTop / itemHeight) - overscan);
  const endIndex = Math.min(
    items.length,
    Math.ceil((scrollTop + containerHeight) / itemHeight) + overscan,
  );

  const visibleItems = items.slice(startIndex, endIndex);

  const containerStyle: React.CSSProperties = {
    height,
    overflowY: 'auto',
    overflowX: 'hidden',
    border: `1px solid ${colors.border}`,
    borderRadius: 8,
    backgroundColor: colors.surface,
    ...style,
  };

  if (items.length === 0) {
    return (
      <div style={containerStyle}>
        {header}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            height: typeof height === 'number' ? height - 40 : 360,
            color: colors.textSecondary,
            padding: spacing.md,
          }}
        >
          {emptyState ?? <span>{emptyText}</span>}
        </div>
        {footer}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      style={containerStyle}
      onScroll={handleScroll}
    >
      {header}
      <div style={{ position: 'relative', height: totalHeight }}>
        <div
          style={{
            position: 'absolute',
            top: startIndex * itemHeight,
            left: 0,
            right: 0,
          }}
        >
          {visibleItems.map((item, index) => (
            <div key={keyExtractor(item, startIndex + index)}>
              {renderItem(item, startIndex + index)}
            </div>
          ))}
        </div>
      </div>
      {footer}
    </div>
  );
}