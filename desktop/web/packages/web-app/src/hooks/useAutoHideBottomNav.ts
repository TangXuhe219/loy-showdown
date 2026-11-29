/**
 * 底部导航自动隐藏（滚动方向驱动）—— ADR-051。
 *
 * 本文件只做**接线**：解析「实际发生滚动的容器」→ 把采样喂给纯逻辑判定核心
 * （`core/bottomNavAutoHideCore.ts`，口径与规则的单一真相源）→ 结果写入 `uiPreferencesStore`。
 * 方向语义 / 阈值 / 迟滞 / 到顶复位等规则全部在核心里，本文件不重复判定（L1-016）。
 *
 * 为何是「滚动方向驱动」而非专用手势：底边在 Android 是系统手势保留区（`enableEdgeToEdge`
 * 下令应用无法可靠截获），且专用手势隐藏后不可发现，用户会永久失去主导航（ADR-051 AD-2）。
 *
 * 监听方式沿用 `BackToTopFab` 已确立的**文档级捕获**方案（`scroll` 不冒泡，但捕获阶段可由
 * document 收到任意后代滚动容器的 scroll）：外壳 `<main>` 与约 21 个页面自带的内层 `overflow`
 * 滚动容器一视同仁，无需逐页挂载，后续新增页零维护。
 *
 * ✅ 符合 L1-014（瞬时 UI 状态提升到全局容器，供壳层与 BackToTopFab 共用）
 * ✅ 符合 L2-004（判定逻辑与 DOM 解耦，可独立单测）
 * ✅ 符合 ADR-051 AD-5 / AD-6（壳层单点收敛，页面不自算导航高度、不各自实现方向判定）
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { createBottomNavHideTracker } from '../core/bottomNavAutoHideCore';
import { useUiPreferencesStore } from '../stores/uiPreferencesStore';

/**
 * 接入底栏自动隐藏。`enabled` 为 false 时立即复位为显示态并摘除监听。
 *
 * @param enabled 是否启用（= 底栏当前应可见 且 沉浸模式开启）；关闭时底栏恒显示
 */
export function useAutoHideBottomNav(enabled: boolean): void {
  const location = useLocation();
  const setBottomNavHidden = useUiPreferencesStore((s) => s.setBottomNavHidden);

  useEffect(() => {
    // 每次「启用 / 路由切换」都从显示态开始（ADR-051 AD-6：路由切换必显）；
    // 判定器随 effect 重建，累计量一并复位，无需额外清理
    setBottomNavHidden(false);
    if (!enabled) return;

    const tracker = createBottomNavHideTracker(setBottomNavHidden);

    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      const overflowY = window.getComputedStyle(el).overflowY;
      if (overflowY !== 'auto' && overflowY !== 'scroll') return;
      tracker.push(el, el.scrollTop, el.clientHeight, el.scrollHeight > el.clientHeight + 1);
    };

    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, [enabled, location.pathname, setBottomNavHidden]);
}
