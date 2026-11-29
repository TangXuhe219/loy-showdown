/**
 * 通知子页距底预加载 hook（S11 · 对齐 Flutter 各通知页 ScrollController 距底 200px 预加载）
 *
 * 用法：子页滚动容器 ref 挂返回的 containerRef，onScroll 挂返回的 handleScroll；
 * 分页游标/在途去重由 messageStore（loadMoreNotifications）统一持有。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-011（公共逻辑复用）
 */
import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import {
  getNotifyPagingSnapshot,
  loadMoreNotifications,
  subscribeNotifyPaging,
  type NotifyListKind,
  type NotifyPagingState,
} from '../../data/messageStore';

/** 距底预加载阈值（px），对齐 Flutter _loadMoreThreshold = 200 */
export const NEAR_BOTTOM_THRESHOLD_PX = 200;

/** 通知子页分页预加载：滚动容器 ref + 滚动 handler + 分页状态 */
export function useNotifyPaging(kind: NotifyListKind): {
  paging: NotifyPagingState;
  containerRef: RefObject<HTMLDivElement | null>;
  handleScroll: () => void;
} {
  const pagingMap = useSyncExternalStore(subscribeNotifyPaging, getNotifyPagingSnapshot, getNotifyPagingSnapshot);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - NEAR_BOTTOM_THRESHOLD_PX) {
      void loadMoreNotifications(kind);
    }
  }, [kind]);

  return { paging: pagingMap[kind], containerRef, handleScroll };
}
