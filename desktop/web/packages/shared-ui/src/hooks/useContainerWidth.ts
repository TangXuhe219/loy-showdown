/**
 * useContainerWidth — 观测**元素自身**宽度（ResizeObserver），供按容器分列的响应式布局使用。
 *
 * 与 `useWindowClass` 的区别：窗口分档问的是「屏幕多宽」，但页面正文被 `ResponsiveLayout`
 * 限宽（CONTENT_MAX_WIDTH）且有内边距，窗口 940 时容器可能只有 ~900 —— 按窗口分列会多算一列
 * 并把卡片内容裁掉（RM-UI-003）。需要「这一格到底多宽」的布局应观测容器，而不是窗口。
 *
 * 返回值 `width === null` 表示**尚未测量**（首帧前 / 元素被隐藏宽 0）：调用方应回退到默认口径，
 * 不要把它当成 0 宽去判列数。
 *
 * ✅ 符合 L1-009（不在渲染入口创建 Observer，统一在 effect 内建一次）、L3-005（响应式布局）
 */
import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

export interface ContainerWidthResult<T extends HTMLElement> {
  /** 挂到被测容器上的 ref */
  ref: RefObject<T | null>;
  /** 容器内容宽（px）；null = 尚未测量 */
  width: number | null;
}

/**
 * 观测容器宽度。
 *
 * 首帧用 `clientWidth` 立即量一次并用 `useLayoutEffect` 落值（绘制前生效，避免闪一帧错误列数）；
 * 之后由 ResizeObserver 的 `contentRect.width` 驱动（内容盒，不含内边距/边框 —— 网格容器自身
 * 无内边距时两者相等）。
 */
export function useContainerWidth<T extends HTMLElement>(): ContainerWidthResult<T> {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    let disposed = false;
    let raf = 0;
    let attempts = 0;
    let observer: ResizeObserver | null = null;

    /**
     * 首帧 ref 可能尚未挂上（React 19 下 layout effect 与 ref attach 的先后在部分边界不保证），
     * 此时不能直接 return——否则永远测不到。最多重试 20 帧（~333ms），期间 ref 挂上即测量并观察。
     */
    const attach = () => {
      if (disposed) return;
      const element = ref.current;
      if (!element) {
        if (++attempts <= 20) raf = requestAnimationFrame(attach);
        return;
      }
      if (element.clientWidth > 0) setWidth(element.clientWidth);
      // 老环境（无 ResizeObserver）保留首帧测量值即可，不阻塞渲染
      if (typeof ResizeObserver === 'undefined') return;
      observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const next = entry.contentRect.width;
        // 0 宽（display:none / 折叠）回退为「未测量」，让调用方用默认口径而不是被判成 1 列残局
        setWidth(next > 0 ? next : null);
      });
      observer.observe(element);
    };

    attach();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, []);

  return { ref, width };
}
