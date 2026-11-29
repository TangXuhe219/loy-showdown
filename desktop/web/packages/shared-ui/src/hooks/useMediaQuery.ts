/**
 * Responsive media query hook for adaptive layouts.
 * 断点对齐 Flutter lib/theme/responsive.dart（2026-08-22）：
 * - compact  : width < 600   → 手机竖屏
 * - medium   : 600≤width<840 → 平板竖屏 / 大屏手机横屏
 * - expanded : width ≥ 840   → 电脑 / 平板横屏（large 细分 1200）
 *
 * ✅ 符合 L1-004（先设计数据流与状态管理，再编写 UI）
 * ✅ 符合 L2-011（逻辑超限提取为 custom hook）
 * ✅ 符合 L3-005（响应式布局）
 */

import { useState, useEffect } from 'react';
import { breakpoints } from '../theme/tokens';

/**
 * Tracks whether the given CSS media query string currently matches.
 * @param query - A CSS media query string (e.g. '(max-width: 768px)')
 * @returns `true` if the media query matches, `false` otherwise.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return window.matchMedia(query).matches;
    }
    return false;
  });

  useEffect(() => {
    const mediaQueryList = window.matchMedia(query);
    const listener = (event: MediaQueryListEvent) => {
      setMatches(event.matches);
    };

    mediaQueryList.addEventListener('change', listener);
    // 2026-11-24 自愈（实机「tab 跑到顶部」根因之一）：WebView 首帧按宽视口布局后重排，
    // 若重排发生在「初始 matches 求值」与「change 监听注册」之间，状态会永久卡在旧值。
    // 订阅时立即重读一次 + 监听 resize/orientationchange 兜底，保证最终与当前视口一致。
    setMatches(mediaQueryList.matches);
    const recheck = () => setMatches(window.matchMedia(query).matches);
    window.addEventListener('resize', recheck);
    window.addEventListener('orientationchange', recheck);
    return () => {
      mediaQueryList.removeEventListener('change', listener);
      window.removeEventListener('resize', recheck);
      window.removeEventListener('orientationchange', recheck);
    };
  }, [query]);

  return matches;
}

/** 窗口尺寸分级（对齐 Flutter WindowClass） */
export type WindowClass = 'compact' | 'medium' | 'expanded';

/**
 * 返回当前窗口尺寸分级。
 * 等价 Flutter Responsive.of(context).windowClass。
 */
export function useWindowClass(): WindowClass {
  const isCompact = useMediaQuery(`(max-width: ${breakpoints.tablet - 1}px)`);
  const isExpanded = useMediaQuery(`(min-width: ${breakpoints.desktop}px)`);
  if (isCompact) return 'compact';
  if (isExpanded) return 'expanded';
  return 'medium';
}

/**
 * 响应式档位 hook（返回布尔快捷判断，等价 Flutter Responsive 的 is* 属性）。
 */
export function useResponsive() {
  const windowClass = useWindowClass();
  return {
    windowClass,
    isCompact: windowClass === 'compact',
    isTablet: windowClass === 'medium',
    isDesktop: windowClass === 'expanded',
    isWide: windowClass !== 'compact',
  };
}
