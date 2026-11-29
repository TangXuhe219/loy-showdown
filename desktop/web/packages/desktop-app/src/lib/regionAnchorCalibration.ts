/**
 * 圆锚标定推导核心（桌面端 RegionCalibratorPage 圆锚模式使用）。
 *
 * 与 Python 端（tools/recognition_eval/overlay_calibrate.py + sync_region_geometry.py）口径一致：
 *   框 = 素材内容 bbox（alpha 包络，敌方镜像 dx 取反）在圆心坐标系下的列内包络 + 5% 余量；
 *   左右镜像 UI 共用最大宽高（包络取 max）；跨档相对量常量 框高=行距×1.029、框宽=框高×0.477。
 * 规范文档：docs/标定规范_圆锚定与框推导_v1.md。
 */

/** 推导常量（2_33 实测权威，跨宽高比以相对量使用）。 */
export const ANCHOR_CONSTANTS = {
  /** 框高 / 行距（左右包络 max 口径实测）。 */
  K_H: 1.029,
  /** 框宽 / 框高。 */
  K_WH: 0.477,
  /** 包络外扩余量比例。 */
  MARGIN: 0.05,
} as const;

/** 圆层参数（ratio 系；d 与 step 为 height ratio，cx/y0 为各自轴 ratio）。 */
export interface CircleParams {
  cx: number;
  y0: number;
  d: number;
  step: number;
}

/** 素材层参数（独立于圆层；size 为像素高，其余 ratio 系）。 */
export interface SpriteParams {
  sx: number;
  sy: number;
  step: number;
  size: number;
}

/** 素材内容 bbox，归一到图中心（dx/dy ∈ [-0.5,0.5]，w/h ∈ (0,1]）。 */
export interface SpriteBBox {
  dx: number;
  dy: number;
  w: number;
  h: number;
}

/** [l, t, w, h] 像素系矩形。 */
export type PixelRect = [number, number, number, number];

/**
 * 计算图片的 alpha 内容 bbox（归一到图中心）。
 * 跨域/读像素失败时返回满幅（保守：宁可框大不可框小——与 Python 端 getbbox 兜底一致）。
 */
export function computeAlphaBbox(img: HTMLImageElement): SpriteBBox {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { dx: 0, dy: 0, w: 1, h: 1 };
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let minx = canvas.width, miny = canvas.height, maxx = -1, maxy = -1;
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        if (data[(y * canvas.width + x) * 4 + 3] > 8) {
          if (x < minx) minx = x;
          if (x > maxx) maxx = x;
          if (y < miny) miny = y;
          if (y > maxy) maxy = y;
        }
      }
    }
    if (maxx < 0) return { dx: 0, dy: 0, w: 1, h: 1 };
    return {
      dx: (minx + maxx) / 2 / canvas.width - 0.5,
      dy: (miny + maxy) / 2 / canvas.height - 0.5,
      w: (maxx - minx + 1) / canvas.width,
      h: (maxy - miny + 1) / canvas.height,
    };
  } catch {
    return { dx: 0, dy: 0, w: 1, h: 1 };
  }
}

/** 素材层布局：槽位 i（1 起）的素材渲染矩形（像素，图坐标系）。 */
export function spriteRectFor(
  sp: SpriteParams,
  slot: number,
  natW: number,
  natH: number,
): PixelRect {
  const cy = (sp.sy + (slot - 1) * sp.step) * natH;
  const cx = sp.sx * natW;
  return [cx - sp.size / 2, cy - sp.size / 2, sp.size, sp.size];
}

export interface DeriveInput {
  natW: number;
  natH: number;
  /** 左右两侧的圆层/素材层参数。 */
  circle: { left: CircleParams; right: CircleParams };
  sprite: { left: SpriteParams; right: SpriteParams };
  /** 槽位素材 bbox（键 = 区域 id）。 */
  bboxes: Record<string, SpriteBBox>;
  /** 本场景的区域 id（含侧别与槽位信息：left_pet_1_avatar / ally_pet_avatar 等）。 */
  keys: string[];
}

export interface DeriveOutput {
  boxes: Record<string, PixelRect>;
  /** 导出 anchors 元数据（合入 assets/config/calibration_geometry.json 用）。 */
  anchors: Record<string, unknown>;
}

function sideOf(key: string): 'left' | 'right' {
  return key.startsWith('right') || key.startsWith('enemy') ? 'right' : 'left';
}

function slotOf(key: string): number {
  const parts = key.split('_');
  return parts.length > 2 && /^\d+$/.test(parts[2]) ? Number(parts[2]) : 1;
}

/**
 * 推导框：每侧取素材内容 bbox（映射到屏幕）相对圆心的包络 + 5% 余量，列内统一尺寸。
 * 敌方（right/enemy）素材为镜像显示，dx 取反。
 */
export function deriveBoxes(input: DeriveInput): DeriveOutput {
  const { natW, natH, circle, sprite, bboxes, keys } = input;
  const boxes: Record<string, PixelRect> = {};
  for (const side of ['left', 'right'] as const) {
    const sideKeys = keys.filter((k) => sideOf(k) === side);
    if (!sideKeys.length) continue;
    const c = circle[side];
    const sp = sprite[side];
    let L: number | null = null, R = 0, T: number | null = null, B = 0;
    for (const key of sideKeys) {
      const slot = slotOf(key);
      const [gl, gt, gw, gh] = spriteRectFor(sp, slot, natW, natH);
      const bb = bboxes[key] ?? { dx: 0, dy: 0, w: 1, h: 1 };
      const dx = side === 'right' ? -bb.dx : bb.dx;
      const ccx = gl + gw / 2 + dx * gw;
      const ccy = gt + gh / 2 + bb.dy * gh;
      const cw = bb.w * gw;
      const ch = bb.h * gh;
      const l = ccx - cw / 2 - c.cx * natW;
      const t = ccy - ch / 2 - (c.y0 + (slot - 1) * c.step) * natH;
      L = L === null ? l : Math.min(L, l);
      R = Math.max(R, l + cw);
      T = T === null ? t : Math.min(T, t);
      B = Math.max(B, t + ch);
    }
    if (L === null || T === null) continue;
    const m = ANCHOR_CONSTANTS.MARGIN;
    const bw = (R - L) * (1 + 2 * m);
    const bh = (B - T) * (1 + 2 * m);
    const ox = (L + R) / 2;
    const oy = (T + B) / 2;
    for (const key of sideKeys) {
      const slot = slotOf(key);
      const ccx = c.cx * natW;
      const ccy = (c.y0 + (slot - 1) * c.step) * natH;
      boxes[key] = [ccx + ox - bw / 2, ccy + oy - bh / 2, bw, bh];
    }
  }
  const isLineup = keys.some((k) => k.startsWith('left_pet_'));
  const anchors = isLineup
    ? {
        lineup: {
          left_cx: round5(circle.left.cx),
          right_cx: round5(circle.right.cx),
          first_row_cy: round5(circle.left.y0),
          step: round5(circle.left.step),
        },
      }
    : {
        battle: {
          ally_cx: round5(circle.left.cx),
          enemy_cx: round5(circle.right.cx),
          cy: round5(circle.left.y0),
        },
      };
  return { boxes, anchors };
}

function round5(v: number): number {
  return Math.round(v * 100000) / 100000;
}

/** 相对量常量尺寸（无该档实测时用：h = step×K_H，w = h×K_WH）。 */
export function relativeBoxSize(step: number): { w: number; h: number } {
  const h = step * ANCHOR_CONSTANTS.K_H;
  return { w: h * ANCHOR_CONSTANTS.K_WH, h };
}

/** 从现有 regions 反推圆层初始参数（权威缺省；keys 同 deriveBoxes 口径）。 */
export function circleFromRegions(
  regions: Record<string, { left_ratio: number; top_ratio: number; width_ratio: number; height_ratio: number }>,
  keys: string[],
  natH: number,
): { left: CircleParams; right: CircleParams } {
  const firstOf = (side: 'left' | 'right') => keys.find((k) => sideOf(k) === side) ?? '';
  const lastOf = (side: 'left' | 'right') => [...keys].reverse().find((k) => sideOf(k) === side) ?? firstOf(side);
  const mk = (side: 'left' | 'right'): CircleParams => {
    const r1 = regions[firstOf(side)];
    const rN = regions[lastOf(side)];
    if (!r1) return { cx: 0.08, y0: 0.3, d: 0.09, step: 0.11 };
    const slots = keys.filter((k) => sideOf(k) === side).length;
    const cy1 = r1.top_ratio + r1.height_ratio / 2;
    const cyN = rN ? rN.top_ratio + rN.height_ratio / 2 : cy1 + 0.11 * (slots - 1);
    return {
      cx: r1.left_ratio + r1.width_ratio / 2,
      y0: cy1,
      d: r1.height_ratio,
      step: slots > 1 ? (cyN - cy1) / (slots - 1) : ANCHOR_CONSTANTS.K_H * 0.11,
    };
  };
  void natH;
  return { left: mk('left'), right: mk('right') };
}

/** 素材层初始参数（对齐圆心；size 为像素，需 natH）。 */
export function spriteFromCircle(
  c: { left: CircleParams; right: CircleParams },
  natH: number,
): { left: SpriteParams; right: SpriteParams } {
  const mk = (cc: CircleParams): SpriteParams => ({
    sx: cc.cx,
    sy: cc.y0,
    step: cc.step,
    size: cc.d * natH * 1.3,
  });
  return { left: mk(c.left), right: mk(c.right) };
}
