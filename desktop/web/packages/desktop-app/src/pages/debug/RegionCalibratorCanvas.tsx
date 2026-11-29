// @theme-fixed: 调试/标定页高对比标注色，非用户主题面（不随主题切换）
/**
 * 区域标定画布 — 图片 + SVG 覆盖层 + 绘制/编辑/旋转手柄交互
 *
 * 对标 Flutter 参考端 `region_calibration_page.dart` 的 _RegionOverlayPainter / 手势逻辑，
 * 采用「选择驱动」交互模型（对齐 Flutter `_interactionLocked`）：
 * - 浏览模式：未开启绘制且无选中区域 → 可拖动画布平移 + 滚轮缩放；点击区域仅选中
 * - 绘制模式：开关 `drawing`（新增区域/取消），在图上拖拽画矩形 → onRegionCreated(ratio)
 * - 编辑模式：选中区域后（拖动手柄/区域本体）移动、4 角缩放、旋转手柄旋转；松开空白取消选中
 * - 缩放/平移围绕鼠标位置，手柄/框线按屏幕像素恒定（不随缩放放大）
 *   （对齐 Flutter InteractiveViewer panEnabled/scaleEnabled = !_interactionLocked）
 *
 * ✅ 符合 L1-003（画布仅渲染/交互，几何在 regionCalibration.ts）、L2-008（单组件聚焦）
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  RegionRatio,
  RegionDefinition,
  clamp,
  clamp01,
  dist,
  handleScreenPositions,
  pointInRotatedRect,
} from '../../lib/regionCalibration';
import { formatDisplayText, RecognitionPreviewResult } from '../../lib/recognitionPreview';
// SVG 静态色取 tokens 静态镜像（canvas/SVG 场景 CSS 变量不可靠，禁反向硬编码）：colorsStatic = 浅色静态实色，colors.type.grass = 属性色
import { colors, colorsStatic, borderRadius } from '@loyshowdown/shared-ui';

type EditMode = 'none' | 'move' | 'resize' | 'rotate';
type HandleKind = 'topLeft' | 'topRight' | 'bottomRight' | 'bottomLeft';

interface RegionCanvasProps {
  imageUrl: string | null;
  natW: number;
  natH: number;
  regions: RegionDefinition[];
  selectedId: string | null;
  /** 绘制模式开关（对齐 Flutter `_drawingMode`；开启后在图上拖画矩形）。 */
  drawing: boolean;
  onSelect: (id: string | null) => void;
  onRegionCreated: (ratio: RegionRatio) => void;
  onRegionChanged: (id: string, ratio: RegionRatio) => void;
  /** 视图缩放比例变化回调（供父级截图信息横幅展示）。 */
  onZoomChange?: (scale: number) => void;
  /** 识别预览结果（按 regionId 叠加在区域旁，供开发机调试查看识别效果）。 */
  recognitionResults?: RecognitionPreviewResult[];
  /** 画布高度（默认 `56vh`；对照页内嵌等紧凑场景可传较小值，如 380）。 */
  height?: number | string;
  /** 定位请求：把指定区域平移（不改缩放）到视口中心（父级右栏列表点击时下发）。
   *  以 `nonce` 自增触发，故同一区域可重复点击重复定位。 */
  focusRequest?: { id: string; nonce: number } | null;
}

const MIN_SIZE = 4; // 最小区域尺寸（图片 px）
const MIN_VIEW_SCALE = 0.2;
const MAX_VIEW_SCALE = 8;
const TAP_MOVE_THRESHOLD = 5; // 判定为 tap（选中）而非拖动画布的最大移动（屏幕 px）
// ── 手柄命中几何（屏幕 px，按选中区域尺寸自适应，见组件内注释） ──
const HANDLE_HIT_SCREEN_MAX = 11; // 手柄命中半径上限（大区域，屏幕 px）
const HANDLE_HIT_SCREEN_MIN = 4; // 手柄命中半径下限（小区域仍可点）
const ROT_DIST_SCREEN_MAX = 32; // 旋转柄到中心距离上限（大区域）
const ROT_DIST_SCREEN_MIN = 16; // 旋转柄到中心距离下限（小区域，收缩后不被框体抢走）
const HANDLE_VISUAL_MAX = 8; // 角手柄视觉边长上限（屏幕 px）
const ROT_VISUAL_MAX = 6; // 旋转柄视觉半径上限（屏幕 px）
const MIN_HANDLE_SCREEN = 14; // 区域屏幕短边小于该值 → 禁用手柄（只允许移动，防小框被手柄占满）
const EDGE_MARGIN_SCREEN = 48; // 平移钳制保留量：图片至少有该屏幕 px 留在视口内，防拖出视口后「画布空白像卡死」

/**
 * 平移边界钳制（纯函数，便于单测/复用）：保证图片不会被拖到完全看不见。
 */
function clampPanToViewport(
  pan: { tx: number; ty: number },
  geo: { vpW: number; vpH: number; fitLeft: number; fitTop: number; dw: number; dh: number },
): { tx: number; ty: number } {
  const { vpW, vpH, fitLeft, fitTop, dw, dh } = geo;
  if (!vpW || !vpH || !dw || !dh) return pan;
  return {
    tx: clamp(pan.tx, EDGE_MARGIN_SCREEN - fitLeft - dw, vpW - EDGE_MARGIN_SCREEN - fitLeft),
    ty: clamp(pan.ty, EDGE_MARGIN_SCREEN - fitTop - dh, vpH - EDGE_MARGIN_SCREEN - fitTop),
  };
}

function RegionCanvasImpl({
  imageUrl,
  natW,
  natH,
  regions,
  selectedId,
  drawing,
  onSelect,
  onRegionCreated,
  onRegionChanged,
  onZoomChange,
  recognitionResults,
  height,
  focusRequest,
}: RegionCanvasProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const movedRef = useRef(false);
  // 平移手势起点：用 ref 承载（原先为 state，拖动中每帧 setState 会拖垮 78 区域的重渲染；
  // 且一旦 pointerup 丢失，state 会永久残留 → 画布永远跟手）
  const panStartRef = useRef<{ mx: number; my: number; tx: number; ty: number } | null>(null);
  // 当前持有指针捕获的元素与 pointerId（用于保证任何退出路径都能释放，防「鼠标粘在画布上」）
  const captureRef = useRef<{ el: Element; pointerId: number } | null>(null);

  const [vp, setVp] = useState({ w: 0, h: 0 });
  // 视图变换：缩放 z（1 = 适配窗口）与平移 pan（相对适配居中位置的位移，屏幕 px）
  const [z, setZ] = useState(1);
  const [pan, setPan] = useState({ tx: 0, ty: 0 });

  const [drawingRect, setDrawingRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  // 编辑手势状态全走 ref（2026-10-13 修复「拖动断掉/首帧无效」）：此前 editMode/editStart/
  // editOriginal 为 setState——按下立刻拖时首帧读到旧值导致拖不动；换拖目标时 prop selectedId
  // 尚未重渲，move 会把 B 的位移写到旧选区 A。ref 在 pointerdown 同步写入，move 读即所得。
  // targetId 显式记录被拖区域（不依赖 selectedId prop 的重渲时机）。
  const editRef = useRef<{
    mode: EditMode;
    handle: HandleKind | null;
    targetId: string;
    start: { x: number; y: number };
    orig: { x: number; y: number; w: number; h: number };
  } | null>(null);

  // 视口尺寸（ResizeObserver）
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => setVp({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 切换图片时重置缩放/平移，并清掉可能残留的手势/指针捕获状态
  useEffect(() => {
    setZ(1);
    setPan({ tx: 0, ty: 0 });
    panStartRef.current = null;
    movedRef.current = false;
    editRef.current = null;
    setDrawingRect(null);
  }, [imageUrl]);

  // ── 自适应 fit 计算（图片适配视口，保持宽高比，居中） ──
  const imgAspect = natW && natH ? natW / natH : 0;
  let fitW = 0;
  let fitH = 0;
  let fitLeft = 0;
  let fitTop = 0;
  if (vp.w && vp.h && imgAspect) {
    const areaAspect = vp.w / vp.h;
    if (imgAspect > areaAspect) {
      fitW = vp.w;
      fitH = vp.w / imgAspect;
    } else {
      fitH = vp.h;
      fitW = vp.h * imgAspect;
    }
    fitLeft = (vp.w - fitW) / 2;
    fitTop = (vp.h - fitH) / 2;
  }

  // 图片实际显示矩形（叠加缩放/平移）
  const dw = fitW * z;
  const dh = fitH * z;
  const actualLeft = fitLeft + pan.tx;
  const actualTop = fitTop + pan.ty;

  const scale = dw && natW ? dw / natW : 1; // 图片 px → 屏幕 px
  const pxPerScreen = scale ? 1 / scale : 1; // 屏幕恒定 1px → 图片 px
  // 手柄几何改为「按选中区域屏幕尺寸自适应」——见下方 selectedRect 之后（小区域手柄不再抢走拖动）

  // （2026-10-13 移除）进入绘制模式自动放大 2 倍——原为对齐 Flutter `_zoomBy(2.0)`，
  // 实机体感突兀（用户 2026-10-13 反馈「新增区域为什么会放大」）；需要放大走滚轮/加号。

  // 上报缩放比例给父级截图信息横幅（进入画布即上报初始值）
  useEffect(() => {
    onZoomChange?.(z);
  }, [z, onZoomChange]);

  /** 鼠标事件 → 图片像素坐标。 */
  const toImagePos = useCallback(
    (e: React.PointerEvent): { x: number; y: number } => {
      const svg = svgRef.current!;
      const rect = svg.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / rect.width) * natW,
        y: ((e.clientY - rect.top) / rect.height) * natH,
      };
    },
    [natW, natH],
  );

  const regionRectsById = useMemo(() => {
    const map: Record<string, { x: number; y: number; w: number; h: number }> = {};
    for (const r of regions) {
      map[r.id] = {
        x: r.ratio.left_ratio * natW,
        y: r.ratio.top_ratio * natH,
        w: r.ratio.width_ratio * natW,
        h: r.ratio.height_ratio * natH,
      };
    }
    return map;
  }, [regions, natW, natH]);

  const selectedRect = selectedId ? regionRectsById[selectedId] ?? null : null;
  const selectedRotation = useMemo(() => {
    if (!selectedId) return 0;
    return regions.find((r) => r.id === selectedId)?.ratio.rotation ?? 0;
  }, [selectedId, regions]);

  // 区域矩形层（2026-10-13 画布顿卡修复）：110 区域 × 每区域 2 rect + 2 text ≈ 500 节点，
  // 平移/拖动帧只改 pan/区域坐标，不该整层重建——useMemo 隔离；依赖=区域集/选中/识别
  // 结果/缩放档（文本尺寸按 scale 反算，缩放时必须重建）。
  const regionsLayer = useMemo(
    () =>
      regions.map((r, i) => {
        const rect = regionRectsById[r.id];
        if (!rect) return null;
        const isSel = r.id === selectedId;
        const res = recognitionResults?.find((x) => x.regionId === r.id);
        return (
          <g key={r.id} transform={`rotate(${r.ratio.rotation ?? 0} ${rect.x + rect.w / 2} ${rect.y + rect.h / 2})`}>
            {/* 深色垫底描边：纯白框线在浅色截图上会被吞掉，垫一层深色保证日夜/明暗背景都可辨认
                （标定工具专用对比色，非产品设计令牌色） */}
            <rect
              x={rect.x}
              y={rect.y}
              width={rect.w}
              height={rect.h}
              fill="none"
              stroke="rgba(0,0,0,0.55)"
              strokeWidth={isSel ? 3.5 : 3}
              vectorEffect="non-scaling-stroke"
              style={{ pointerEvents: 'none' }}
            />
            <rect
              x={rect.x}
              y={rect.y}
              width={rect.w}
              height={rect.h}
              fill={isSel ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.05)'}
              stroke="#FFFFFF"
              strokeOpacity={isSel ? 1 : 0.65}
              strokeWidth={isSel ? 1.5 : 1}
              vectorEffect="non-scaling-stroke"
              style={{ pointerEvents: 'none' }}
            />
            {/* 序号（替代区域名，降低画面占用；与右侧列表角标同源同序，1-based） */}
            <text
              x={rect.x + rect.w / 2}
              y={rect.y + rect.h / 2}
              fill="#FFFFFF"
              fillOpacity={isSel ? 1 : 0.85}
              fontSize={(isSel ? 13 : 11) / scale}
              fontWeight={600}
              textAnchor="middle"
              dominantBaseline="middle"
              stroke="rgba(0,0,0,0.75)"
              strokeWidth={(isSel ? 3.5 : 3) / scale}
              paintOrder="stroke"
              style={{ pointerEvents: 'none' }}
            >
              {i + 1}
            </text>
            {/* 识别预览结果（差距 2-4）：叠加在矩形内侧底部，成功绿/失败橙 */}
            {res && (
              <text
                x={rect.x + rect.w / 2}
                y={rect.y + rect.h - 6 / scale}
                fill={res.success ? colors.type.grass : colorsStatic.accent}
                fontSize={12 / scale}
                fontWeight={600}
                textAnchor="middle"
                stroke="rgba(255,255,255,0.9)"
                strokeWidth={3 / scale}
                paintOrder="stroke"
                style={{ pointerEvents: 'none' }}
              >
                {formatDisplayText(res)}
              </text>
            )}
          </g>
        );
      }),
    [regions, regionRectsById, selectedId, recognitionResults, scale],
  );

  // ── 手柄几何（按选中区域屏幕尺寸自适应） ──────────────────────
  //
  // 修复背景（2026-09-10）：此前手柄命中半径固定「屏幕 11px」、旋转柄固定「中心上方 32px」，
  // 对比较小的标定区域（如问号角标 ~29px、小头像）而言 4 个角手柄 + 旋转柄的命中圈会盖住
  // 整个框，导致按下框体总是被判定为「缩放/旋转」，**无法拖动移动**。
  // 现按区域屏幕短边自适应收缩手柄命中半径/旋转柄距离：区域越小手柄越小；
  // 小于阈值（[MIN_HANDLE_SCREEN]）时直接禁用 4 角/旋转手柄，只保留移动（精确尺寸走数值编辑）。
  // 旋钮位置（2026-09-16）：旋转柄改为从**上边线**往外偏移（见 `handleScreenPositions`），
  // 避免小区域时旋转柄落进框体中部遮挡拖动。
  const selRectScreenW = selectedRect ? selectedRect.w * scale : 0;
  const selRectScreenH = selectedRect ? selectedRect.h * scale : 0;
  const selMinScreen = Math.min(selRectScreenW, selRectScreenH);
  const handlesEnabled = selMinScreen >= MIN_HANDLE_SCREEN;
  const handleHitScreen = clamp(selMinScreen * 0.28, HANDLE_HIT_SCREEN_MIN, HANDLE_HIT_SCREEN_MAX);
  const rotDistScreen = clamp(selMinScreen * 0.8, ROT_DIST_SCREEN_MIN, ROT_DIST_SCREEN_MAX);
  const rotHandleDistImg = rotDistScreen * pxPerScreen; // 旋转手柄到上边线的距离（图片 px）
  const handleRadiusImg = handleHitScreen * pxPerScreen; // 手柄命中半径（图片 px）
  const handleVisualSizeImg = Math.min(HANDLE_VISUAL_MAX, Math.max(4, selMinScreen * 0.22)) * pxPerScreen;
  const rotHandleVisualRadiusImg = Math.min(ROT_VISUAL_MAX, Math.max(3, selMinScreen * 0.18)) * pxPerScreen;
  // 「内部核心」内缩量：命中核心即拖动移动（把角/旋转手柄的抢占用途限制在核心之外）
  const coreInsetImg = handleHitScreen * 1.2 * pxPerScreen;

  // ── 命中测试 ──────────────────────────────────────────────

  const hitHandle = useCallback(
    (pos: { x: number; y: number }): { kind: HandleKind } | null => {
      if (!selectedRect || !handlesEnabled) return null;
      const handles = handleScreenPositions(selectedRect, selectedRotation, rotHandleDistImg);
      const kinds: HandleKind[] = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'];
      for (let i = 0; i < 4; i++) {
        if (dist(pos, handles[i]) <= handleRadiusImg) return { kind: kinds[i] };
      }
      return null;
    },
    [selectedRect, selectedRotation, handlesEnabled, rotHandleDistImg, handleRadiusImg],
  );

  const isRotHandleHit = useCallback(
    (pos: { x: number; y: number }): boolean => {
      if (!selectedRect || !handlesEnabled) return false;
      const handles = handleScreenPositions(selectedRect, selectedRotation, rotHandleDistImg);
      return dist(pos, handles[4]) <= handleRadiusImg;
    },
    [selectedRect, selectedRotation, handlesEnabled, rotHandleDistImg, handleRadiusImg],
  );

  const hitRegion = useCallback(
    (pos: { x: number; y: number }): string | null => {
      // 命中区域按屏幕恒定 6px 膨胀（对齐 Flutter `_hitTest` 的 `inflate(_screenToChild(6))`）
      const inflateImg = 6 * pxPerScreen;
      for (const r of regions) {
        const rect = regionRectsById[r.id];
        if (rect && pointInRotatedRect(pos, rect, r.ratio.rotation, inflateImg)) return r.id;
      }
      return null;
    },
    [regions, regionRectsById, pxPerScreen],
  );

  // ── 指针处理 ──────────────────────────────────────────────
  // 指针捕获纪律（2026-09-17 修复「鼠标粘在画布 / 全应用小手 / 无响应」）：
  // 原实现无条件 `e.target.setPointerCapture()` 且全文件无 releasePointerCapture / pointercancel，
  // 一旦某次 pointerup 未送达（拖出窗口松手、Alt+Tab 失焦、右键菜单打断），捕获与拖拽状态永久残留 →
  // 整窗指针事件被重定向到画布且沿用 grab 光标。现改为「谁泄漏谁负责」：捕获只挂 <svg>（e.currentTarget），
  // 所有退出路径（up / cancel / lostpointercapture / 失焦 / 换图）统一经 resetGesture 释放。

  /** 钳制后的平移（图片至少保留 EDGE_MARGIN_SCREEN 像素在视口内）。 */
  const clampPan = (next: { tx: number; ty: number }) =>
    clampPanToViewport(next, { vpW: vp.w, vpH: vp.h, fitLeft, fitTop, dw, dh });

  /** 捕获指针到 <svg>：只在手势真正开始时调用（浏览模式的普通点击不捕获，避免劫持整窗指针）。 */
  const capturePointerAt = (e: React.PointerEvent) => {
    const el = e.currentTarget as Element;
    captureRef.current = { el, pointerId: e.pointerId };
    try {
      el.setPointerCapture?.(e.pointerId);
    } catch {
      // 指针已失效（如已抬起）：不影响手势判定
    }
  };

  /** 释放指针捕获（幂等）：捕获元素用 <svg>（e.currentTarget），不用 e.target（图形元素随重渲染会被替换）。 */
  const releasePointer = useCallback(() => {
    const cap = captureRef.current;
    captureRef.current = null;
    if (!cap) return;
    try {
      if (cap.el.hasPointerCapture?.(cap.pointerId)) cap.el.releasePointerCapture(cap.pointerId);
    } catch {
      // 元素已卸载或指针已失效：无需处理
    }
  }, []);

  /** 复位全部手势状态并释放捕获（幂等；React 处理器与 window 兜底监听共用）。 */
  const resetGesture = useCallback(() => {
    panStartRef.current = null;
    movedRef.current = false;
    releasePointer();
    setDrawingRect(null);
    editRef.current = null;
  }, [releasePointer]);

  // 兜底网：事件丢失 / 窗口失焦时 React 处理器收不到 pointerup，必须在此释放，否则鼠标会「粘」住
  useEffect(() => {
    const onPointerEnd = (e: PointerEvent) => {
      // 另一支指针仍在手势中时不动它（多点触控场景）
      if (captureRef.current && captureRef.current.pointerId !== e.pointerId) return;
      resetGesture();
    };
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    window.addEventListener('blur', resetGesture);
    return () => {
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('blur', resetGesture);
    };
  }, [resetGesture]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!imageUrl) return;
    if (e.button !== 0) return; // 仅主键参与标定手势：右键会弹上下文菜单打断事件流，易残留拖拽态
    // 灭原生拖拽/文字选择起点（「禁止拖动」光标与拖动中断的主要来源；画布不承载任何文本语义）
    e.preventDefault();
    const pos = toImagePos(e);

    // 绘制模式：开始画矩形
    if (drawing) {
      capturePointerAt(e);
      setDrawingRect({ x0: pos.x, y0: pos.y, x1: pos.x, y1: pos.y });
      return;
    }

    // 已有选中区域 → 编辑手势（对齐 Flutter `_onEditStart`）
    if (selectedId != null) {
      // 1. 旋转手柄 → rotate（小区域手柄禁用时不会命中）
      if (isRotHandleHit(pos)) {
        capturePointerAt(e);
        editRef.current = { mode: 'rotate', handle: null, targetId: selectedId, start: pos, orig: selectedRect! };
        return;
      }
      // 2. 选中区域「内部核心」→ move（优先于角手柄，保证小区域/中心也能拖动）
      if (selectedRect && pointInRotatedRect(pos, selectedRect, selectedRotation, -coreInsetImg)) {
        capturePointerAt(e);
        editRef.current = { mode: 'move', handle: null, targetId: selectedId, start: pos, orig: selectedRect };
        return;
      }
      // 3. 角手柄 → resize（核心之外才判手柄，仍可缩放）
      const h = hitHandle(pos);
      if (h && selectedRect) {
        capturePointerAt(e);
        editRef.current = { mode: 'resize', handle: h.kind, targetId: selectedId, start: pos, orig: selectedRect };
        return;
      }
      // 4. 区域内部（含边缘）/ 其他区域 → move + 切换选中
      //    targetId 用被点的区域（ref 同步写入）：不依赖 selectedId prop 重渲时机，
      //    首帧位移即生效且不会错写到旧选区。
      const hit = hitRegion(pos);
      if (hit) {
        capturePointerAt(e);
        onSelect(hit);
        editRef.current = { mode: 'move', handle: null, targetId: hit, start: pos, orig: regionRectsById[hit] };
        return;
      }
      // 5. 空白 → 取消选中 + 同一手势转平移（2026-10-13 修复「要点两次空白才能拖画布」：
      //    原实现只取消选中不启动平移，须松手再按一次才可拖）
      onSelect(null);
      movedRef.current = false;
      panStartRef.current = { mx: e.clientX, my: e.clientY, tx: pan.tx, ty: pan.ty };
      return;
    }

    // 浏览模式（非绘制、无选中）：开始平移；up 时若未移动则判定为 tap 选中
    // 此处刻意不捕获指针——普通点击不应劫持整窗指针；等拖动真正开始（超过阈值）再捕获
    movedRef.current = false;
    panStartRef.current = { mx: e.clientX, my: e.clientY, tx: pan.tx, ty: pan.ty };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const panStart = panStartRef.current;
    if (panStart) {
      // 平移：超过阈值才视为拖动画布，否则保留为潜在 tap（用于选中）
      const movedDist = Math.abs(e.clientX - panStart.mx) + Math.abs(e.clientY - panStart.my);
      if (!movedRef.current && movedDist > TAP_MOVE_THRESHOLD) {
        movedRef.current = true;
        capturePointerAt(e); // 拖动真正开始：此时才捕获，保证拖出画布仍持续平移
      }
      if (movedRef.current) {
        setPan(clampPan({ tx: panStart.tx + (e.clientX - panStart.mx), ty: panStart.ty + (e.clientY - panStart.my) }));
      }
      return;
    }
    const pos = toImagePos(e);
    if (drawing && drawingRect) {
      setDrawingRect({ ...drawingRect, x1: pos.x, y1: pos.y });
      return;
    }
    const ed = editRef.current;
    if (!ed) return;
    const origRatio = ratioOf(ed.targetId);
    if (ed.mode === 'rotate') {
      const cx = ed.orig.x + ed.orig.w / 2;
      const cy = ed.orig.y + ed.orig.h / 2;
      const dx = pos.x - cx;
      const dy = pos.y - cy;
      const angleDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
      onRegionChanged(ed.targetId, { ...origRatio, rotation: angleDeg });
      return;
    }
    const dx = pos.x - ed.start.x;
    const dy = pos.y - ed.start.y;
    let { x, y, w, h } = ed.orig;
    if (ed.mode === 'move') {
      x = clamp01((ed.orig.x + dx) / natW) * natW;
      y = clamp01((ed.orig.y + dy) / natH) * natH;
      x = Math.min(x, natW - w);
      y = Math.min(y, natH - h);
    } else if (ed.mode === 'resize' && ed.handle) {
      ({ x, y, w, h } = resizeRect(ed.orig, ed.handle, pos, natW, natH));
    }
    onRegionChanged(ed.targetId, {
      top_ratio: clamp01(y / natH),
      left_ratio: clamp01(x / natW),
      width_ratio: clamp01(w / natW),
      height_ratio: clamp01(h / natH),
      rotation: origRatio.rotation,
    });
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const panStart = panStartRef.current;
    if (panStart) {
      // 未移动 → tap：命中区域则选中（对齐 Flutter `_onTapUp`）
      if (!movedRef.current) {
        onSelect(hitRegion(toImagePos(e)));
      }
      resetGesture();
      return;
    }
    if (drawing && drawingRect) {
      const x0 = Math.min(drawingRect.x0, drawingRect.x1);
      const y0 = Math.min(drawingRect.y0, drawingRect.y1);
      const w = Math.abs(drawingRect.x1 - drawingRect.x0);
      const h = Math.abs(drawingRect.y1 - drawingRect.y0);
      if (w >= MIN_SIZE && h >= MIN_SIZE) {
        onRegionCreated({
          top_ratio: clamp01(y0 / natH),
          left_ratio: clamp01(x0 / natW),
          width_ratio: clamp01(Math.min(w, natW - x0) / natW),
          height_ratio: clamp01(Math.min(h, natH - y0) / natH),
          rotation: 0,
        });
      }
      resetGesture();
      return;
    }
    resetGesture();
  };

  // 捕获被动丢失（元素被替换 / 浏览器回收 / 窗口层干预）：window 兜底只能覆盖 up / cancel / blur，
  // lostpointercapture 必须在此接住；captureRef 已在主动释放时清空，故此处只处理「非主动」丢失。
  const onLostPointerCapture = () => {
    if (!captureRef.current) return;
    resetGesture();
  };

  // 滚轮缩放（锚点跟随缩放：选中区域时以该区域中心为锚点，未选中时以鼠标所指图片点为锚点；
  // 绘制模式禁止，避免边画边缩放）
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !fitW || !fitH) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (drawing) return;
      const rect = svg.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      // 锚点统一用「图片比例坐标」表达：选中区域 = 区域中心；未选中 = 鼠标所指的图片点
      const sel = selectedId ? regions.find((r) => r.id === selectedId) : undefined;
      const fx = sel ? sel.ratio.left_ratio + sel.ratio.width_ratio / 2 : (e.clientX - rect.left) / rect.width;
      const fy = sel ? sel.ratio.top_ratio + sel.ratio.height_ratio / 2 : (e.clientY - rect.top) / rect.height;
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const nz = clamp(z * factor, MIN_VIEW_SCALE, MAX_VIEW_SCALE);
      const nDw = fitW * nz;
      const nDh = fitH * nz;
      // pan 是相对「适配居中位置」的位移，故增量 = 锚点在旧尺寸下的局部坐标 - 在新尺寸下的局部坐标，
      // 保证该图片点在屏幕上原地不动（原实现漏掉当前 pan，导致每次滚轮都把图往居中位置拽）
      setZ(nz);
      setPan(
        clampPanToViewport(
          { tx: pan.tx + fx * (dw - nDw), ty: pan.ty + fy * (dh - nDh) },
          { vpW: vp.w, vpH: vp.h, fitLeft, fitTop, dw: nDw, dh: nDh },
        ),
      );
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawing, z, pan.tx, pan.ty, dw, dh, fitW, fitH, fitLeft, fitTop, vp.w, vp.h, imageUrl, selectedId, regions]);

  // 定位请求：把目标区域中心平移到视口中心，**保持当前缩放不变**（用户手调的 zoom 不被覆盖）。
  // 由父级右栏列表点击下发（canvas 内点选区域不触发，避免打断当前视野）。
  // 依赖只看 nonce：视口/图片尺寸在换图与 resize 时会重建组件视野，无需在此重定位。
  useEffect(() => {
    if (!focusRequest) return;
    if (!vp.w || !vp.h || !fitW || !fitH) return; // 视口未测到尺寸（vp 更新后会重跑）
    const r = regions.find((x) => x.id === focusRequest.id);
    if (!r || r.ratio.width_ratio <= 0 || r.ratio.height_ratio <= 0) return;
    // 区域中心的图片比例坐标在当前缩放下落到视口中心：pan 是相对「适配居中位置」的位移，故需减 fitLeft/fitTop
    const cx = r.ratio.left_ratio + r.ratio.width_ratio / 2;
    const cy = r.ratio.top_ratio + r.ratio.height_ratio / 2;
    setPan(
      clampPanToViewport(
        { tx: vp.w / 2 - cx * fitW * z - fitLeft, ty: vp.h / 2 - cy * fitH * z - fitTop },
        { vpW: vp.w, vpH: vp.h, fitLeft, fitTop, dw: fitW * z, dh: fitH * z },
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.nonce]);

  const ratioOf = (id: string): RegionRatio => {
    const r = regions.find((x) => x.id === id);
    return r?.ratio ?? { top_ratio: 0, left_ratio: 0, width_ratio: 0, height_ratio: 0, rotation: 0 };
  };

  // 手势进行中的光标（ref 读取，随拖动引发的重渲染刷新；拖完回落选中/浏览态）
  const ed = editRef.current;
  const cursor = drawing
    ? 'crosshair'
    : panStartRef.current && movedRef.current
      ? 'grabbing'
      : ed?.mode === 'move'
        ? 'move'
        : ed?.mode === 'resize'
          ? 'nwse-resize'
          : ed?.mode === 'rotate'
            ? 'grabbing'
            : selectedId != null
              ? 'default'
              : 'grab';

  // ── 渲染 ──────────────────────────────────────────────────

  return (
    <div
      ref={viewportRef}
      style={{
        position: 'relative',
        width: '100%',
        height: height ?? '56vh',
        minHeight: typeof height === 'number' ? height : 360,
        background: 'rgba(0,0,0,0.04)',
        borderRadius: borderRadius.lg,
        overflow: 'hidden',
        // 灭文字选择/原生拖拽（「禁止拖动」光标来源之一；画布不承载文本语义）
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      {!imageUrl ? (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'rgba(0,0,0,0.35)', fontSize: 14 }}>
          尚未加载截图
        </div>
      ) : (
        <>
          <img
            src={imageUrl}
            alt="标定截图"
            draggable={false}
            onDragStart={(ev) => ev.preventDefault()}
            style={{
              position: 'absolute',
              left: actualLeft,
              top: actualTop,
              width: dw,
              height: dh,
              display: 'block',
              userSelect: 'none',
              pointerEvents: 'none',
            }}
          />

          <svg
            ref={svgRef}
            viewBox={`0 0 ${natW} ${natH}`}
            preserveAspectRatio="none"
            style={{
              position: 'absolute',
              left: actualLeft,
              top: actualTop,
              width: dw,
              height: dh,
              overflow: 'visible',
              cursor,
              touchAction: 'none',
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onLostPointerCapture={onLostPointerCapture}
          >
            {/* 区域矩形层（useMemo：平移/拖动帧不重建 110×N SVG 节点，只更新样式定位——
                2026-10-13 画布顿卡修复；重渲条件=区域集/选中/识别结果/缩放档变化） */}
            {regionsLayer}

            {/* 绘制中的临时矩形（虚线） */}
            {drawingRect && (
              <rect
                x={Math.min(drawingRect.x0, drawingRect.x1)}
                y={Math.min(drawingRect.y0, drawingRect.y1)}
                width={Math.abs(drawingRect.x1 - drawingRect.x0)}
                height={Math.abs(drawingRect.y1 - drawingRect.y0)}
                fill="rgba(237,111,33,0.1)"
                stroke={colorsStatic.accent}
                strokeWidth={1.5}
                strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke"
              />
            )}

            {/* 选中区域的手柄：4 个角手柄 + 顶部旋转手柄
                （区域屏幕短边过小时一并隐藏——手柄已禁用，只保留移动，见 handlesEnabled 注释） */}
            {selectedRect &&
              handlesEnabled &&
              handleScreenPositions(selectedRect, selectedRotation, rotHandleDistImg).map((h, i) => {
                if (i === 4) {
                  return (
                    <circle
                      key="rot"
                      cx={h.x}
                      cy={h.y}
                      r={rotHandleVisualRadiusImg}
                      fill="#FFFFFF"
                      stroke={colorsStatic.accent}
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                }
                const kind = (['topLeft', 'topRight', 'bottomRight', 'bottomLeft'] as HandleKind[])[i];
                return (
                  <rect
                    key={kind}
                    x={h.x - handleVisualSizeImg / 2}
                    y={h.y - handleVisualSizeImg / 2}
                    width={handleVisualSizeImg}
                    height={handleVisualSizeImg}
                    fill="#FFFFFF"
                    stroke={colorsStatic.primary}
                    strokeWidth={1.5}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
          </svg>

          {/* 缩放控制（右上角） */}
          <div
            style={{
              position: 'absolute',
              top: 8,
              right: 8,
              display: 'flex',
              gap: 6,
              zIndex: 2,
              background: 'rgba(255,255,255,0.85)',
              backdropFilter: 'blur(4px)',
              borderRadius: borderRadius.md,
              padding: 4,
              boxShadow: '0 1px 4px rgba(0,0,0,0.08)',
            }}
          >
            <button
              type="button"
              onClick={() => setZ((c) => clamp(c / 1.2, MIN_VIEW_SCALE, MAX_VIEW_SCALE))}
              style={zoomBtnStyle}
              title="缩小"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => setZ((c) => clamp(c * 1.2, MIN_VIEW_SCALE, MAX_VIEW_SCALE))}
              style={zoomBtnStyle}
              title="放大"
            >
              +
            </button>
            <button
              type="button"
              onClick={() => {
                setZ(1);
                setPan({ tx: 0, ty: 0 });
              }}
              style={zoomBtnStyle}
              title="复位"
            >
              ⌂
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// memo 导出（2026-10-13 画布顿卡修复）：父页任何 state 变化（zoom 上报/保存提示等）不再
// 整体重渲画布；配合回调稳定化（页面侧 useCallback），画布只因自身 state 或区域集变化重渲。
const RegionCanvas = memo(RegionCanvasImpl);
export default RegionCanvas;

/**
 * resize 拖动：按角手柄调整矩形，固定对角锚点，裁剪到图片边界，保证 MIN_SIZE 最小尺寸。
 * 对齐 Flutter `_onEditUpdate` 的 resize 分支行为。
 */
function resizeRect(
  orig: { x: number; y: number; w: number; h: number },
  handle: HandleKind,
  pos: { x: number; y: number },
  natW: number,
  natH: number,
): { x: number; y: number; w: number; h: number } {
  const { x, y, w, h } = orig;
  const right = x + w;
  const bottom = y + h;
  let nx = x;
  let ny = y;
  let nr = right;
  let nb = bottom;

  if (handle === 'topLeft') {
    nx = clamp(pos.x, 0, right - MIN_SIZE);
    ny = clamp(pos.y, 0, bottom - MIN_SIZE);
  } else if (handle === 'topRight') {
    nr = clamp(pos.x, x + MIN_SIZE, natW);
    ny = clamp(pos.y, 0, bottom - MIN_SIZE);
  } else if (handle === 'bottomRight') {
    nr = clamp(pos.x, x + MIN_SIZE, natW);
    nb = clamp(pos.y, y + MIN_SIZE, natH);
  } else if (handle === 'bottomLeft') {
    nx = clamp(pos.x, 0, right - MIN_SIZE);
    nb = clamp(pos.y, y + MIN_SIZE, natH);
  }

  return { x: nx, y: ny, w: nr - nx, h: nb - ny };
}

const zoomBtnStyle: React.CSSProperties = {
  width: 26,
  height: 26,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: '1px solid rgba(94,126,162,0.35)',
  borderRadius: borderRadius.r6,
  background: '#FFF',
  color: colorsStatic.primary,
  fontSize: 15,
  lineHeight: 1,
  cursor: 'pointer',
};
