/**
 * 横滑条自动轮播 hook（唯一实现；首页文章条 + 旧文章轮播共用，L1-016 / L2-011）。
 *
 * 语义（恢复 2026-11-22 首页 IA 重排前 ArticleAutoCarousel 的行为，对齐参考端
 * widgets/article_carousel.dart）：
 * - 每 delayForIndex(i) 毫秒前进一张，末尾回卷到第 0 张（平滑滚动）
 * - 悬停 / 触摸 / 滚轮后立即暂停，停止交互 resumeDelayMs（5s）后恢复
 * - 手动滑动后从「当前可见卡」继续（滚动位置为索引真相源，不拿陈旧索引硬跳）
 * - 内容未溢出（宽屏一张不落全放得下）不自动播放；窗口尺寸变化后重新判定
 * - prefers-reduced-motion: reduce 时整条停用（无障碍；L3-005）
 *
 * 定时器只依赖 activeIndex / itemCount / paused / 尺寸 tick，不依赖回调身份 ⇒
 * 父组件因轮询等原因重渲染时不会把 3s 计时反复重置（delayForIndex 走 ref 取最新）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { nearestStripIndex, nextStripIndex } from './autoScrollStrip';

const DEFAULT_INTERVAL_MS = 3000;
const DEFAULT_RESUME_DELAY_MS = 5000;
/** 程序化滚动的最长屏蔽兜底（目标与当前位置相同 ⇒ 收不到 scroll 事件，靠它解锁） */
const PROGRAMMATIC_GUARD_SAFETY_MS = 800;
/** 程序化滚动「停下来」的判定窗口：scroll 事件静默这么久才解屏蔽并回写索引 */
const PROGRAMMATIC_SETTLE_MS = 160;

/** 系统是否要求减少动效；SSR / 测试环境无 matchMedia ⇒ false */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export type UseAutoScrollStripOptions = {
  /** 卡片数量（变化时重启计时：文章异步加载完成即启用） */
  itemCount: number;
  /** 固定停留时长；给了 delayForIndex 时以 delayForIndex 为准 */
  intervalMs?: number;
  /** 按当前卡决定停留时长（旧轮播：文章 3s / 广告 31s） */
  delayForIndex?: (index: number) => number;
  /** 停止交互后多久恢复自动播放 */
  resumeDelayMs?: number;
};

export type AutoScrollStrip = {
  stripRef: React.RefObject<HTMLDivElement | null>;
  /** 当前卡索引（已按 itemCount 收敛到合法区间，可直接驱动指示点） */
  activeIndex: number;
  goTo: (index: number) => void;
  pauseNow: () => void;
  resumeSoon: () => void;
  /** 展开到滚动容器上：悬停/触摸/滚轮暂停，离开/抬手 5s 后恢复 */
  interactionProps: {
    onMouseEnter: () => void;
    onMouseLeave: () => void;
    onWheel: () => void;
    onTouchStart: () => void;
    onTouchEnd: () => void;
  };
};

/** 各卡左边缘相对条带左边缘的当前像素距离（getBoundingClientRect 差值，不受 offsetParent 影响） */
function visibleLeftOffsets(strip: HTMLDivElement): number[] {
  const stripLeft = strip.getBoundingClientRect().left;
  return Array.from(strip.children).map((child) => child.getBoundingClientRect().left - stripLeft);
}

export function useAutoScrollStrip({
  itemCount,
  intervalMs = DEFAULT_INTERVAL_MS,
  delayForIndex,
  resumeDelayMs = DEFAULT_RESUME_DELAY_MS,
}: UseAutoScrollStripOptions): AutoScrollStrip {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  /** 窗口尺寸 tick：溢出判定 / 卡宽随视口变化时重新计时（旋转、桌面改窗） */
  const [resizeTick, setResizeTick] = useState(0);
  const resumeTimerRef = useRef<number | undefined>(undefined);
  /** 程序化滚动中（scroll 事件会途经中间卡片，此期间不回写索引） */
  const programmaticRef = useRef(false);
  const guardTimerRef = useRef<number | undefined>(undefined);
  const settleTimerRef = useRef<number | undefined>(undefined);

  // 回调身份不入 effect 依赖（父组件重渲染会重建内联函数）
  const delayForIndexRef = useRef(delayForIndex);
  useEffect(() => {
    delayForIndexRef.current = delayForIndex;
  });

  useEffect(() => {
    const onResize = () => setResizeTick((v) => v + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 手动滑动 → 用可见卡反推索引；程序化滚动期间先屏蔽，滚动停下再解锁
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const clearProgrammatic = () => {
      window.clearTimeout(guardTimerRef.current);
      window.clearTimeout(settleTimerRef.current);
      programmaticRef.current = false;
    };
    const syncFromScroll = () => {
      if (programmaticRef.current) {
        // 长距离回卷可能滚很久：按「滚动已停」而不是固定时长解锁
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = window.setTimeout(clearProgrammatic, PROGRAMMATIC_SETTLE_MS);
        return;
      }
      const idx = nearestStripIndex(visibleLeftOffsets(strip));
      setActiveIndex((prev) => (prev === idx ? prev : idx));
    };
    strip.addEventListener('scroll', syncFromScroll, { passive: true });
    return () => {
      strip.removeEventListener('scroll', syncFromScroll);
      clearProgrammatic();
    };
  }, [itemCount]);

  /** 滚到第 index 张（平滑；reduced-motion 下瞬时） */
  const goTo = useCallback((index: number) => {
    const strip = stripRef.current;
    const child = strip?.children[index] as HTMLElement | undefined;
    if (!strip || !child) return;
    const target = strip.scrollLeft + (child.getBoundingClientRect().left - strip.getBoundingClientRect().left);
    programmaticRef.current = true;
    window.clearTimeout(guardTimerRef.current);
    guardTimerRef.current = window.setTimeout(() => {
      programmaticRef.current = false;
    }, PROGRAMMATIC_GUARD_SAFETY_MS);
    strip.scrollTo({ left: Math.max(0, target), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    setActiveIndex(index);
  }, []);

  // 到点前进一张（宽屏未溢出 / 减少动效时整条不启用）
  useEffect(() => {
    const strip = stripRef.current;
    if (paused || itemCount <= 0 || !strip) return;
    if (prefersReducedMotion()) return;
    if (strip.scrollWidth <= strip.clientWidth + 4) return;
    const delay = delayForIndexRef.current?.(activeIndex) ?? intervalMs;
    const timer = window.setTimeout(() => goTo(nextStripIndex(activeIndex, itemCount)), delay);
    return () => window.clearTimeout(timer);
  }, [activeIndex, intervalMs, itemCount, paused, resizeTick, goTo]);

  const pauseNow = useCallback(() => {
    window.clearTimeout(resumeTimerRef.current);
    setPaused(true);
  }, []);
  const resumeSoon = useCallback(() => {
    window.clearTimeout(resumeTimerRef.current);
    resumeTimerRef.current = window.setTimeout(() => setPaused(false), resumeDelayMs);
  }, [resumeDelayMs]);

  // 卸载清理所有定时器
  useEffect(
    () => () => {
      window.clearTimeout(resumeTimerRef.current);
      window.clearTimeout(guardTimerRef.current);
      window.clearTimeout(settleTimerRef.current);
    },
    [],
  );

  const interactionProps = {
    onMouseEnter: pauseNow,
    onMouseLeave: resumeSoon,
    onWheel: pauseNow,
    onTouchStart: pauseNow,
    onTouchEnd: resumeSoon,
  };

  return {
    stripRef,
    activeIndex: itemCount > 0 ? Math.min(activeIndex, itemCount - 1) : 0,
    goTo,
    pauseNow,
    resumeSoon,
    interactionProps,
  };
}
