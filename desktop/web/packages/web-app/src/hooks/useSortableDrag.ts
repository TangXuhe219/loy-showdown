/**
 * useSortableDrag — 通用拖拽排序原语（手机图标语义，ADR-386 D4）
 *
 * 实际实现效果：
 * - 拖动中被拖元素半透明留位；一个 DOM 克隆副本（`position: fixed`，缩放 1.03 + 阴影）跟手；
 * - 落点用**拖动开始时量取的固定槽位几何**判定（不用 `elementFromPoint`：卡片在让位动画中
 *   会反复改判，是抖动的根因）；
 * - 让位动画：React 重排后在同一帧做连续 FLIP（先记视觉位置 → 取消在飞动画 → 按新布局补位移），
 *   不叠加、不跳变；
 * - 松手副本按**槽位**飞回（不按卡片动画中的位置）；
 * - 桌面鼠标与移动触摸同一套 Pointer Events；触摸端可选长按阈值（保留页面滚动）；
 * - 键盘：默认 `Alt + 方向键` 换位；`plainArrowKeys: true` 时普通方向键即可（工具页编辑态）。
 *
 * 两种提交语义：
 * - `commit: 'live'`（默认，流动网格）：指针跨槽即换位，其余项 FLIP 让位（工具页）；
 * - `commit: 'drop'`（固定槽位编辑器）：拖动中只高亮落点，松手才换位（配队/技能槽）。
 *
 * ✅ 符合 L1-003（纯手势层，无业务）、L1-016（五处排序单一实现）、L2-011（禁止复制）
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface SortableDragOptions {
  /** 当前项顺序（稳定 id；固定槽位模式下为槽位 id，如 `slot-0`） */
  ids: readonly string[];
  /** 排序容器（槽位几何相对它测量；容器本身不参与动画） */
  containerRef: React.RefObject<HTMLElement | null>;
  /** 换位回调（from/to 为下标；drop 模式只在松手时调用一次） */
  onReorder: (from: number, to: number) => void;
  /** 该项当前是否可拖（如空槽不可拖） */
  canDrag?: (index: number) => boolean;
  /** 触摸长按阈值（ms）；0 = 立即拖（编辑态）。鼠标不受影响 */
  touchLongPressMs?: number;
  /** 激活方向：'x' 仅横向（行内槽位，保留纵向滚动）/ 'any' 任意方向（网格） */
  activationAxis?: 'x' | 'any';
  /** live = 跨槽即换位；drop = 松手才换位 */
  commit?: 'live' | 'drop';
  /** 键盘普通方向键（false = 需 Alt + 方向键） */
  plainArrowKeys?: boolean;
  /** 拖动时指针靠近可视区上下边缘自动滚动（默认 true；越靠边越快） */
  autoScroll?: boolean;
  /** 拖动开始/结束回调 */
  onDragChange?: (dragging: boolean) => void;
}

export interface SortableItemBinding {
  ref: (el: HTMLElement | null) => void;
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: React.PointerEvent<HTMLElement>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
  'data-sortable-id': string;
}

interface SlotRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface PendingDrag {
  id: string;
  index: number;
  pointerId: number;
  startX: number;
  startY: number;
  el: HTMLElement;
  /** 是否允许进入拖动（触摸长按未确认前为 false） */
  engaged: boolean;
  timer: number;
}

interface ActiveDrag {
  id: string;
  index: number;
  pointerId: number;
  el: HTMLElement;
  ghost: HTMLElement;
  slots: SlotRect[];
  /** 拖动时自动滚动的容器（页面滚动为 document.scrollingElement；无滚动区为 null） */
  scroller: HTMLElement | null;
  offsetX: number;
  offsetY: number;
  ghostX: number;
  ghostY: number;
  x: number;
  y: number;
  raf: number;
  startIndex: number;
}

/** 激活阈值（px）：小于该位移视为点击 */
const ACTIVATE_PX = 4;
/** 长按确认前允许的位移（px），超过视为滚动意图 */
const LONG_PRESS_CANCEL_PX = 8;
/** 让位动画时长（ms） */
const FLIP_MS = 190;
/** 松手副本飞回时长（ms） */
const DROP_MS = 170;
/** 拖动松手后吞掉合成 click 的时间窗（ms） */
const CLICK_SUPPRESS_MS = 400;
const EASING = 'cubic-bezier(.2,.8,.2,1)';
/** 拖动自动滚动：进入上下边缘多少 px 内开始滚动 */
const AUTO_SCROLL_EDGE_PX = 64;
/** 自动滚动最大步长（px/帧，约 720px/s @60fps） */
const AUTO_SCROLL_MAX_STEP = 12;

/**
 * 边缘自动滚动步长（px/帧；负=向上，正=向下，0=不滚）。
 *
 * 纯函数便于单测：指针进入 `top + EDGE` / `bottom - EDGE` 区间后按距离线性加速。
 */
export function computeAutoScrollStep(pointerY: number, top: number, bottom: number): number {
  if (bottom <= top || !Number.isFinite(pointerY)) return 0;
  if (pointerY < top + AUTO_SCROLL_EDGE_PX) {
    const ratio = 1 - Math.max(0, pointerY - top) / AUTO_SCROLL_EDGE_PX;
    return -Math.max(1, Math.round(AUTO_SCROLL_MAX_STEP * ratio));
  }
  if (pointerY > bottom - AUTO_SCROLL_EDGE_PX) {
    const ratio = 1 - Math.max(0, bottom - pointerY) / AUTO_SCROLL_EDGE_PX;
    return Math.max(1, Math.round(AUTO_SCROLL_MAX_STEP * ratio));
  }
  return 0;
}

/**
 * 拖拽副本取圆角/底色：在外层定位壳与内层视觉卡之间选「面积接近整项且圆角最大」的元素。
 *
 * 为什么不能只看第一个非零圆角：外层壳现在也有 12px 圆角（焦点框跟随），
 * 但真正卡片是 28px + 白底；同时要排除图标（11px）与序号徽标（999px 小圆点）。
 */
function findShapeElement(root: HTMLElement): HTMLElement {
  const rr = root.getBoundingClientRect();
  const minW = rr.width * 0.6;
  const minH = rr.height * 0.6;
  const rootStyle = window.getComputedStyle(root);
  let best = root;
  let bestRadius = parseFloat(rootStyle.borderRadius) || 0;
  let bestHasBg = rootStyle.backgroundColor !== 'rgba(0, 0, 0, 0)';
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
    const r = el.getBoundingClientRect();
    if (r.width < minW || r.height < minH) continue;
    const style = window.getComputedStyle(el);
    const radius = parseFloat(style.borderRadius) || 0;
    const hasBg = style.backgroundColor !== 'rgba(0, 0, 0, 0)';
    const better = radius > bestRadius || (radius === bestRadius && hasBg && !bestHasBg);
    if (better) {
      best = el;
      bestRadius = radius;
      bestHasBg = hasBg;
    }
  }
  return best;
}

/** 最近的纵向可滚动祖先；没有则落到页面滚动容器（document.scrollingElement）。 */
function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
    node = node.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

export function useSortableDrag(options: SortableDragOptions) {
  const {
    ids,
    containerRef,
    onReorder,
    canDrag,
    touchLongPressMs = 0,
    activationAxis = 'any',
    commit = 'live',
    plainArrowKeys = false,
    autoScroll = true,
    onDragChange,
  } = options;

  const idsRef = useRef(ids);
  idsRef.current = ids;
  const optsRef = useRef({ onReorder, canDrag, onDragChange, touchLongPressMs, activationAxis, commit, autoScroll });
  optsRef.current = { onReorder, canDrag, onDragChange, touchLongPressMs, activationAxis, commit, autoScroll };

  const itemRefs = useRef(new Map<string, HTMLElement>());
  const refCallbacks = useRef(new Map<string, (el: HTMLElement | null) => void>());

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const pendingRef = useRef<PendingDrag | null>(null);
  const activeRef = useRef<ActiveDrag | null>(null);
  const prevIdsRef = useRef<readonly string[] | null>(null);

  const clearPending = useCallback(() => {
    const p = pendingRef.current;
    if (p?.timer) window.clearTimeout(p.timer);
    pendingRef.current = null;
  }, []);

  /** 拖动激活期间的滚动拦截（非 passive；未激活时不拦截） */
  const preventScroll = useCallback((e: TouchEvent) => {
    if (activeRef.current) e.preventDefault();
  }, []);
  const preventContext = useCallback((e: Event) => {
    if (activeRef.current) e.preventDefault();
  }, []);

  useEffect(
    () => () => {
      clearPending();
      document.removeEventListener('touchmove', preventScroll, true);
      document.removeEventListener('contextmenu', preventContext, true);
      const a = activeRef.current;
      if (a) {
        if (a.raf) window.cancelAnimationFrame(a.raf);
        a.ghost.remove();
        a.el.style.opacity = '';
        a.el.style.outline = '';
      }
      document.body.style.userSelect = '';
    },
    [clearPending, preventScroll, preventContext],
  );

  /** 量取槽位几何（相对容器；忽略动画 transform） */
  const measureSlots = useCallback((): SlotRect[] | null => {
    const container = containerRef.current;
    if (!container) return null;
    const cr = container.getBoundingClientRect();
    return idsRef.current.map((id) => {
      const el = itemRefs.current.get(id);
      if (!el) return { left: 0, top: 0, width: 0, height: 0 };
      const r = el.getBoundingClientRect();
      return { left: r.left - cr.left, top: r.top - cr.top, width: r.width, height: r.height };
    });
  }, [containerRef]);

  const suppressNextClick = useCallback(() => {
    const handler = (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      cleanup();
    };
    const timer = window.setTimeout(cleanup, CLICK_SUPPRESS_MS);
    function cleanup() {
      document.removeEventListener('click', handler, true);
      window.clearTimeout(timer);
    }
    document.addEventListener('click', handler, true);
  }, []);

  const frame = useCallback(() => {
    const a = activeRef.current;
    if (!a) return;
    a.raf = 0;
    try {
      const x = a.x;
      const y = a.y;
      a.ghostX = x - a.offsetX;
      a.ghostY = y - a.offsetY;
      a.ghost.style.transform = `translate3d(${a.ghostX}px, ${a.ghostY}px, 0) scale(1.03)`;

      // 边缘自动滚动：指针停在视口上下边缘时持续滚动页面（触摸端拖动期间
      // touchmove 被拦截，没有滚轮，必须由 JS 接管；桌面也统一生效）。
      const scroller = a.scroller;
      if (scroller) {
        const isDocument = scroller === document.scrollingElement;
        const rect = isDocument ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
        const step = computeAutoScrollStep(a.y, rect.top, rect.bottom);
        if (step !== 0) scroller.scrollTop += step;
      }

      const container = containerRef.current;
      if (!container) return;
      const cr = container.getBoundingClientRect();
      const px = x - cr.left;
      const py = y - cr.top;
      let target = -1;
      for (let i = 0; i < a.slots.length; i += 1) {
        const s = a.slots[i];
        if (s.width <= 0 || s.height <= 0) continue;
        if (px >= s.left && px <= s.left + s.width && py >= s.top && py <= s.top + s.height) {
          target = i;
          break;
        }
      }
      if (target < 0) return;
      // 以 DOM 实际位置为 from（而不是上一帧缓存的下标）：快速拖动跨槽时避免与 React 提交错帧
      const from = Array.from(container.children).indexOf(a.el);
      if (from < 0) return;
      if (target !== from) {
        a.index = target;
        setOverIndex(target);
        if (optsRef.current.commit === 'live') optsRef.current.onReorder(from, target);
      } else if (a.index !== target) {
        a.index = target;
        setOverIndex(target);
      }
    } finally {
      // 持续帧循环：自动滚动/页面被滚轮滚动时不依赖 pointermove 也能更新落点。
      if (activeRef.current === a) a.raf = window.requestAnimationFrame(frame);
    }
  }, [containerRef]);

  const activate = useCallback(
    (p: PendingDrag, x: number, y: number) => {
      const rect = p.el.getBoundingClientRect();
      // 先取消在飞让位动画，再量槽位：动画 transform 会污染几何
      for (const el of itemRefs.current.values()) el.getAnimations().forEach((a) => a.cancel());
      const slots = measureSlots();
      if (!slots) return;

      const ghost = p.el.cloneNode(true) as HTMLElement;
      ghost.style.position = 'fixed';
      ghost.style.left = '0';
      ghost.style.top = '0';
      ghost.style.margin = '0';
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      ghost.style.zIndex = '9999';
      ghost.style.pointerEvents = 'none';
      ghost.style.opacity = '1';
      ghost.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
      ghost.style.boxShadow = '0 14px 34px rgba(0, 0, 0, 0.26)';
      // 圆角/底色取真正带圆角的内层（外层只是定位壳，圆角为 0 ⇒ 方形阴影/边角露出来）。
      const shapeStyle = window.getComputedStyle(findShapeElement(p.el));
      ghost.style.borderRadius = shapeStyle.borderRadius;
      ghost.style.background = shapeStyle.backgroundColor;
      ghost.style.overflow = 'hidden';
      document.body.appendChild(ghost);

      p.el.style.opacity = '0.32';
      // 指针拖拽期间隐藏外层的方形焦点框（键盘排序仍保留焦点框）。
      p.el.style.outline = 'none';
      try {
        p.el.setPointerCapture(p.pointerId);
      } catch {
        // 合成事件 / 指针已失效：触摸的隐式捕获仍可继续跟踪
      }

      activeRef.current = {
        id: p.id,
        index: p.index,
        startIndex: p.index,
        pointerId: p.pointerId,
        el: p.el,
        ghost,
        slots,
        scroller: optsRef.current.autoScroll === false ? null : scrollParentOf(containerRef.current),
        offsetX: x - rect.left,
        offsetY: y - rect.top,
        ghostX: x - rect.left,
        ghostY: y - rect.top,
        x,
        y,
        raf: 0,
      };
      pendingRef.current = null;
      setDraggingId(p.id);
      setOverIndex(p.index);
      document.body.style.userSelect = 'none';
      document.addEventListener('touchmove', preventScroll, { capture: true, passive: false });
      document.addEventListener('contextmenu', preventContext, true);
      optsRef.current.onDragChange?.(true);
      activeRef.current.raf = window.requestAnimationFrame(frame);
    },
    [frame, measureSlots, preventContext, preventScroll],
  );

  const finish = useCallback(
    (commitDrop: boolean) => {
      clearPending();
      document.removeEventListener('touchmove', preventScroll, true);
      document.removeEventListener('contextmenu', preventContext, true);
      const a = activeRef.current;
      if (!a) return;
      activeRef.current = null;
      if (a.raf) window.cancelAnimationFrame(a.raf);
      a.el.style.opacity = '';
      a.el.style.outline = '';
      document.body.style.userSelect = '';
      setDraggingId(null);
      setOverIndex(null);
      optsRef.current.onDragChange?.(false);
      suppressNextClick();

      if (optsRef.current.commit === 'drop' && commitDrop && a.index !== a.startIndex) {
        optsRef.current.onReorder(a.startIndex, a.index);
      }

      const container = containerRef.current;
      const slot = container && a.slots[a.index];
      if (!commitDrop || !container || !slot || prefersReducedMotion()) {
        a.ghost.remove();
        return;
      }
      const cr = container.getBoundingClientRect();
      a.ghost.animate(
        [
          { transform: `translate3d(${a.ghostX}px, ${a.ghostY}px, 0) scale(1.03)` },
          { transform: `translate3d(${cr.left + slot.left}px, ${cr.top + slot.top}px, 0) scale(1)` },
        ],
        { duration: DROP_MS, easing: EASING },
      ).onfinish = () => a.ghost.remove();
    },
    [clearPending, containerRef, preventContext, preventScroll, suppressNextClick],
  );

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || activeRef.current) return;
    const el = e.currentTarget;
    const id = el.dataset.sortableId;
    if (!id) return;
    const index = idsRef.current.indexOf(id);
    if (index < 0) return;
    if (optsRef.current.canDrag && !optsRef.current.canDrag(index)) return;
    if (pendingRef.current) return;

    const pending: PendingDrag = {
      id,
      index,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      el,
      engaged: e.pointerType === 'mouse' || (optsRef.current.touchLongPressMs ?? 0) === 0,
      timer: 0,
    };
    if (e.pointerType === 'mouse') {
      // preventDefault 阻止文本/原生图片拖拽，但也会吞掉点击聚焦；手动补回焦点（键盘排序入口）
      e.preventDefault();
      el.focus?.({ preventScroll: true });
    }
    if (!pending.engaged) {
      // 触摸长按：确认前位移超阈值视为滚动，取消本次待定
      pending.timer = window.setTimeout(() => {
        const p = pendingRef.current;
        if (!p || p.pointerId !== pending.pointerId) return;
        p.engaged = true;
        p.timer = 0;
        navigator.vibrate?.(12);
      }, optsRef.current.touchLongPressMs);
    }
    pendingRef.current = pending;
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const a = activeRef.current;
      if (a) {
        if (e.pointerId !== a.pointerId) return;
        a.x = e.clientX;
        a.y = e.clientY;
        if (!a.raf) a.raf = window.requestAnimationFrame(frame);
        return;
      }
      const p = pendingRef.current;
      if (!p || p.pointerId !== e.pointerId) return;
      const dx = e.clientX - p.startX;
      const dy = e.clientY - p.startY;
      if (p.timer && Math.hypot(dx, dy) > LONG_PRESS_CANCEL_PX) {
        clearPending();
        return;
      }
      if (!p.engaged) return;
      const axis = optsRef.current.activationAxis;
      const passed =
        axis === 'x'
          ? Math.abs(dx) > ACTIVATE_PX && Math.abs(dx) > Math.abs(dy)
          : Math.hypot(dx, dy) > ACTIVATE_PX;
      if (!passed) return;
      activate(p, e.clientX, e.clientY);
    },
    [activate, clearPending, frame],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const a = activeRef.current;
      if (a) {
        if (e.pointerId === a.pointerId) finish(true);
        return;
      }
      const p = pendingRef.current;
      if (p && p.pointerId === e.pointerId) clearPending();
    },
    [clearPending, finish],
  );

  const onPointerCancel = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const a = activeRef.current;
      if (a) {
        if (e.pointerId === a.pointerId) finish(false);
        return;
      }
      clearPending();
    },
    [clearPending, finish],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      const id = e.currentTarget.dataset.sortableId;
      if (!id) return;
      const isArrow = e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      if (!isArrow) return;
      if (!plainArrowKeys && !e.altKey) return;
      const from = idsRef.current.indexOf(id);
      if (from < 0) return;
      const delta = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
      const to = from + delta;
      if (to < 0 || to >= idsRef.current.length) return;
      e.preventDefault();
      optsRef.current.onReorder(from, to);
    },
    [plainArrowKeys],
  );

  const getRef = useCallback((id: string) => {
    let cb = refCallbacks.current.get(id);
    if (!cb) {
      cb = (el: HTMLElement | null) => {
        if (el) itemRefs.current.set(id, el);
        else itemRefs.current.delete(id);
      };
      refCallbacks.current.set(id, cb);
    }
    return cb;
  }, []);

  /**
   * 绑定对象缓存（2026-11-28 P1）：原实现每次调用都 `return {...}` 新对象 ⇒ 传给槽卡的
   * `dragBinding` 每渲染必变 ⇒ 子组件 `React.memo` 永远失效（配队页 6 卡全量重渲染的主因之一）。
   * 按 id 缓存同一引用；任一 handler 引用变化（依赖更新）时清空重取。
   */
  const bindingCache = useRef(new Map<string, SortableItemBinding>());
  useEffect(() => {
    bindingCache.current.clear();
  }, [getRef, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown]);

  const getItemBinding = useCallback(
    (id: string): SortableItemBinding => {
      const cached = bindingCache.current.get(id);
      if (cached) return cached;
      const binding: SortableItemBinding = {
        ref: getRef(id),
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel,
        onKeyDown,
        'data-sortable-id': id,
      };
      bindingCache.current.set(id, binding);
      return binding;
    },
    [getRef, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown],
  );

  // 让位动画（连续 FLIP）：React 重排完成后的同一帧内执行
  useLayoutEffect(() => {
    const prev = prevIdsRef.current;
    prevIdsRef.current = ids;
    if (!prev || prev === ids || prev.length !== ids.length) return;
    if (prev.every((id, i) => id === ids[i])) return;

    const els = ids
      .map((id) => itemRefs.current.get(id))
      .filter((el): el is HTMLElement => !!el);
    if (els.length === 0) return;
    // 先记视觉位置（含在飞动画），再取消动画、按新布局补位移 → 连续不跳变
    const before = new Map<string, DOMRect>();
    for (const el of els) {
      const id = el.dataset.sortableId;
      if (id) before.set(id, el.getBoundingClientRect());
    }
    for (const el of els) el.getAnimations().forEach((a) => a.cancel());
    if (prefersReducedMotion()) return;
    for (const el of els) {
      const id = el.dataset.sortableId;
      const a = id ? before.get(id) : null;
      if (!a) continue;
      const b = el.getBoundingClientRect();
      const dx = a.left - b.left;
      const dy = a.top - b.top;
      if (!dx && !dy) continue;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
        duration: FLIP_MS,
        easing: EASING,
      });
    }
  }, [ids]);

  return { getItemBinding, draggingId, overIndex };
}
