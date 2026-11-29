/**
 * 野怪卡的窗口交互（ADR-291 §九）：拖动浮窗 + 命中区登记。
 *
 * 当前实际实现效果：
 * - **不用** `data-tauri-drag-region`（实机上 native 拖动与命中区互相抢占，出现「拖一下就没了」）；
 *   改为 pointer 事件手动移动窗口：按下记录起点，位移超过 4px 才真正拖（点击不算拖），
 *   松开时把位置夹进当前显示器工作区并持久化到 localStorage，下次启动恢复；
 * - 只把卡片矩形登记为「可命中区」，卡片外整窗点击穿透（不挡游戏）；
 * - 拖动结束 / 纯点击都会 `overlay_show` 重申（幂等），避免「点/拖之后窗口不见了」。
 */
import { useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { PhysicalPosition } from '@tauri-apps/api/dpi';
import { currentMonitor, getCurrentWindow } from '@tauri-apps/api/window';

/** 拖动阈值（CSS px）：小于它视为点击，不移动窗口。 */
const DRAG_THRESHOLD = 4;
/** 位置持久化键（浮窗 webview 的 localStorage）。 */
const POS_KEY = 'loy_wild_card_window_pos';
/** 夹取边距：窗口离屏幕边缘至少留这么多，避免拖到只露一条边。 */
const EDGE_MARGIN = 8;

interface Point {
  x: number;
  y: number;
}

function loadSaved(): Point | null {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Point>;
    return typeof parsed.x === 'number' && typeof parsed.y === 'number' ? { x: parsed.x, y: parsed.y } : null;
  } catch {
    return null;
  }
}

/** 把窗口位置夹进显示器范围（工作区未知，用整屏尺寸兜底并留边距）。 */
function clampToMonitor(
  pos: Point,
  size: { width: number; height: number },
  monitor: { position: Point; size: { width: number; height: number } } | null,
): Point {
  if (!monitor) return pos;
  const maxX = monitor.position.x + monitor.size.width - Math.min(size.width, monitor.size.width) - EDGE_MARGIN;
  const maxY = monitor.position.y + monitor.size.height - Math.min(size.height, monitor.size.height) - EDGE_MARGIN;
  return {
    x: Math.max(monitor.position.x + EDGE_MARGIN, Math.min(pos.x, maxX)),
    y: Math.max(monitor.position.y + EDGE_MARGIN, Math.min(pos.y, maxY)),
  };
}

/** 命中区登记：卡片可见期间只让卡片矩形可交互，其余区域点击穿透。 */
export function useWildCardHitTest(enabled: boolean, card: HTMLElement | null): void {
  useEffect(() => {
    if (!enabled || !card) return undefined;
    let disposed = false;

    const push = () => {
      if (disposed) return;
      const rect = card.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const padded = [rect.left - 4, rect.top - 4, rect.width + 8, rect.height + 8];
      void invoke('overlay_set_hit_rects', { rects: [padded], enabled: true }).catch(() => {});
    };

    push();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(push) : null;
    observer?.observe(card);
    window.addEventListener('resize', push);

    return () => {
      disposed = true;
      observer?.disconnect();
      window.removeEventListener('resize', push);
      void invoke('overlay_set_hit_rects', { rects: [], enabled: false }).catch(() => {});
    };
  }, [enabled, card]);
}

/** 拖动浮窗：返回可绑定到标题行的 `onPointerDown`。 */
export function useWindowDrag(): (event: React.PointerEvent) => void {
  const busy = useRef(false);

  // 启动时恢复上次位置（越界自动夹回）。
  useEffect(() => {
    const saved = loadSaved();
    if (!saved) return;
    void (async () => {
      try {
        const win = getCurrentWindow();
        const [size, monitor] = await Promise.all([win.outerSize(), currentMonitor()]);
        const target = clampToMonitor(saved, { width: size.width, height: size.height }, monitor);
        await win.setPosition(new PhysicalPosition(target.x, target.y));
      } catch {
        /* 位置恢复失败不影响展示 */
      }
    })();
  }, []);

  return useCallback((event: React.PointerEvent) => {
    if (event.button !== 0 || busy.current) return;
    event.preventDefault();
    event.stopPropagation();
    busy.current = true;
    const handle = event.currentTarget as HTMLElement;
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      /* 捕获失败不阻塞（仍可拖动，只是移出窗口后可能丢事件） */
    }
    const startX = event.screenX;
    const startY = event.screenY;
    const win = getCurrentWindow();
    let origin: Point | null = null;
    let bounds: {
      size: { width: number; height: number };
      monitor: { position: Point; size: { width: number; height: number } } | null;
    } | null = null;
    let moved = false;

    void (async () => {
      try {
        const [pos, size, monitor] = await Promise.all([win.outerPosition(), win.outerSize(), currentMonitor()]);
        origin = { x: pos.x, y: pos.y };
        bounds = { size: { width: size.width, height: size.height }, monitor };
      } catch {
        /* 取不到边界就退化为自由拖动 */
      }
    })();

    const onMove = (moveEvent: PointerEvent) => {
      if (!origin) return;
      const dx = moveEvent.screenX - startX;
      const dy = moveEvent.screenY - startY;
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved = true;
      // 移动中就夹进屏幕：即使收不到 pointerup，窗口也不会停在屏幕外。
      const raw = { x: origin.x + dx, y: origin.y + dy };
      const target = bounds ? clampToMonitor(raw, bounds.size, bounds.monitor) : raw;
      void win.setPosition(new PhysicalPosition(target.x, target.y)).catch(() => {});
    };

    const finish = () => {
      handle.removeEventListener('pointermove', onMove as EventListener);
      handle.removeEventListener('pointerup', finish);
      handle.removeEventListener('pointercancel', finish);
      handle.removeEventListener('lostpointercapture', finish);
      try {
        handle.releasePointerCapture(event.pointerId);
      } catch {
        /* 已释放 */
      }
      busy.current = false;
      void (async () => {
        try {
          if (moved) {
            const [pos, size, monitor] = await Promise.all([win.outerPosition(), win.outerSize(), currentMonitor()]);
            const target = clampToMonitor({ x: pos.x, y: pos.y }, { width: size.width, height: size.height }, monitor);
            if (target.x !== pos.x || target.y !== pos.y) {
              await win.setPosition(new PhysicalPosition(target.x, target.y));
            }
            localStorage.setItem(POS_KEY, JSON.stringify(target));
          }
        } catch {
          /* 夹取/持久化失败不阻塞展示 */
        }
        // 点击与拖动都重申显示：避免落在游戏里之后被边界清屏压掉。
        void invoke('overlay_show').catch(() => {});
      })();
    };

    // 监听挂在**被捕获的 handle** 上：指针移出 WebView 也能收到事件与 up/cancel。
    handle.addEventListener('pointermove', onMove as EventListener);
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('lostpointercapture', finish);
  }, []);
}
