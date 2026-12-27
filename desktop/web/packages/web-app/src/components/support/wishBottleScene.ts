/**
 * 许愿瓶 canvas 场景引擎（ADR-566 视觉定稿：纯卡通圆角星 + 卡通瓶，夜色恒定）。
 *
 * 实际实现效果：
 * - 2D canvas 直绘：软木塞玻璃瓶（瓶身高光/刻度线/标签）+ 糖果色圆角胖五角星
 *   （渐变底 + 同色系描边 + 高光月牙，大小统一仅随机旋转）；
 * - 堆积：星按物理落瓶（重力 + 一次弹跳）后进入星堆，堆内轻微呼吸浮动；
 * - 两段式：setPending(true) 在瓶口画半透明星（「待核对」），不参与堆积；
 * - setTotal(animateDelta) 对比存量差值补落星动画；翻月（总数回落）瞬时重播；
 * - 成本标的线随 target 变色（漫过变金）；prefers-reduced-motion 全动效降级。
 *
 * 状态全在本模块的可变 ref 内，逐帧渲染不触发 React 重建（L1-011）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，计数/标的全来自服务端）、L1-007（页面场景插画非令牌面）
 */

/** 画布逻辑尺寸（CSS 宽度 100% 自适应，等比缩放） */
const W = 460;
const H = 400;
/** 星堆排布参数（px/颗）与锚点 */
const PX_PER_STAR = 1.25;
const CX = 230;
const FLOOR = 334;
const COST_Y = 184;
const RAD = Math.PI / 180;
const STAR_R = 12.5;
/** 单次 delta 补星上限：超过视为「存量直灌」（防月末/管理员大批量点亮时刷屏） */
const MAX_DELTA_ANIMATE = 40;

/** 糖果色系（金为主；对齐 2026-12-26 拍板口径） */
interface StarColor {
  base: string;
  outline: string;
  top: string;
  weight: number;
}
const STAR_COLORS: StarColor[] = [
  { base: '#ffd25e', outline: '#e39f2d', top: '#ffe9ad', weight: 14 },
  { base: '#ff9ebb', outline: '#e26a8e', top: '#ffd3e0', weight: 7 },
  { base: '#9be8c5', outline: '#54b78e', top: '#d2f5e6', weight: 6 },
  { base: '#c3a6ff', outline: '#9376dd', top: '#e2d6ff', weight: 6 },
  { base: '#a8cdec', outline: '#5b9be0', top: '#d8ecfb', weight: 5 },
];
const C_TOTAL = STAR_COLORS.reduce((s, c) => s + c.weight, 0);

interface SettledStar {
  x: number;
  y: number;
  rot: number;
  phase: number;
  ci: number;
}
interface FlyingStar {
  x: number;
  y: number;
  vx: number;
  vy: number;
  tx: number;
  ty: number;
  rot: number;
  spin: number;
  ci: number;
  bounced: boolean;
  fade: number;
  out: boolean;
}

function pickCi(): number {
  let x = Math.random() * C_TOTAL;
  for (let i = 0; i < STAR_COLORS.length; i++) {
    x -= STAR_COLORS[i].weight;
    if (x <= 0) return i;
  }
  return 0;
}

/** 星堆高度（与登记/点亮的服务端总数对应，纯展示排布） */
function pileH(n: number): number {
  return Math.min(n * PX_PER_STAR, 190);
}

/** 星堆落点：越堆越高、越往上摆幅越窄（贴壁收敛） */
function randX(hh: number): number {
  const amp = Math.min(30 + hh * 0.62, 92);
  const x = CX + (Math.random() * 2 - 1) * amp;
  return Math.max(143, Math.min(317, x));
}

/** 圆角胖五角星（尖角全圆润；渐变底 + 同色系描边 + 左上高光月牙） */
function drawCartoonStar(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  rot: number,
  ci: number,
  alpha: number,
): void {
  const P = STAR_COLORS[ci];
  const R = STAR_R;
  const pts: [number, number][] = [];
  const rad: number[] = [];
  for (let i = 0; i < 10; i++) {
    const ang = rot + (-90 + i * 36) * RAD;
    const rr = i % 2 === 0 ? R : R * 0.52;
    pts.push([x + Math.cos(ang) * rr, y + Math.sin(ang) * rr]);
    rad.push(i % 2 === 0 ? R * 0.18 : R * 0.08);
  }
  const unit = (dx: number, dy: number): [number, number] => {
    const l = Math.hypot(dx, dy) || 1;
    return [dx / l, dy / l];
  };
  const path: { a: [number, number]; v: [number, number]; b: [number, number] }[] = [];
  for (let i = 0; i < 10; i++) {
    const V = pts[i];
    const Pr = pts[(i + 9) % 10];
    const Nx = pts[(i + 1) % 10];
    const d1 = unit(V[0] - Pr[0], V[1] - Pr[1]);
    const d2 = unit(Nx[0] - V[0], Nx[1] - V[1]);
    path.push({
      a: [V[0] - d1[0] * rad[i], V[1] - d1[1] * rad[i]],
      v: V,
      b: [V[0] + d2[0] * rad[i], V[1] + d2[1] * rad[i]],
    });
  }
  c.save();
  c.globalAlpha = alpha;
  c.beginPath();
  c.moveTo(path[0].a[0], path[0].a[1]);
  for (let i = 0; i < 10; i++) {
    const seg = path[i];
    const nx = path[(i + 1) % 10];
    c.quadraticCurveTo(seg.v[0], seg.v[1], seg.b[0], seg.b[1]);
    c.lineTo(nx.a[0], nx.a[1]);
  }
  c.closePath();
  const gr = c.createLinearGradient(x, y - R, x, y + R);
  gr.addColorStop(0, P.top);
  gr.addColorStop(1, P.base);
  c.fillStyle = gr;
  c.fill();
  c.lineJoin = 'round';
  c.lineWidth = R * 0.16;
  c.strokeStyle = P.outline;
  c.stroke();
  // 高光月牙
  c.save();
  c.clip();
  c.globalAlpha = alpha * 0.5;
  c.fillStyle = '#ffffff';
  c.beginPath();
  c.ellipse(x - R * 0.24, y - R * 0.32, R * 0.3, R * 0.16, -0.55, 0, Math.PI * 2);
  c.fill();
  c.restore();
  c.restore();
}

function roundRectPath(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** 瓶身轮廓（inset = 内缩，用于玻璃内容裁剪） */
function bottlePath(c: CanvasRenderingContext2D, inset: number): void {
  const l = 126 + inset;
  const r = 334 - inset;
  const n = 203 + inset;
  const n2 = 257 - inset;
  const mt = 84;
  const nb = 128;
  const sh = 196;
  const bb = 334;
  const cr = 24;
  c.beginPath();
  c.moveTo(n, mt);
  c.lineTo(n, nb);
  c.bezierCurveTo(144 + inset * 0.5, nb + 10, l, sh - 40, l, sh);
  c.lineTo(l, bb - cr);
  c.quadraticCurveTo(l, bb, l + cr, bb);
  c.lineTo(r - cr, bb);
  c.quadraticCurveTo(r, bb, r, bb - cr);
  c.lineTo(r, sh);
  c.bezierCurveTo(r, sh - 40, 316 - inset * 0.5, nb + 10, n2, nb);
  c.lineTo(n2, mt);
  c.closePath();
}

/** 夜色场景配色（拍板：恒定夜色，不随页面主题切） */
const NIGHT = {
  glassStroke: 'rgba(150,185,235,0.85)',
  glassFill: 'rgba(150,185,235,0.09)',
  glassHi: 'rgba(255,255,255,0.45)',
  glow: '255,208,110',
  glowA: 0.3,
  floor: 'rgba(8,10,28,0.20)',
  tagBg: 'rgba(255,255,255,0.10)',
  tagLine: 'rgba(255,255,255,0.28)',
  twinkle: '255,255,255',
  accent: '#ffd25e',
  sub: '#b7b1d9',
  text: '#f4efff',
};

/** canvas 内文字（i18n 由组件经 setLabels 注入，画布不硬编码文案） */
export interface SceneLabels {
  /** 刻度线主文案 */
  cost: string;
  /** 刻度线目标文案（按当前 target 插值，随 setTarget/语言同步刷新） */
  costTarget: (n: number) => string;
  /** 待核对 */
  pending: string;
}

export interface WishBottleScene {
  /** 同步当月总星数（animateDelta=true 时差值走落星动画，回落则瞬时重播） */
  setTotal(total: number, animateDelta: boolean): void;
  /** 成本标的（颗）——影响刻度线文案与漫线变金 */
  setTarget(target: number): void;
  /** 登记态：瓶口半透明星（待核对） */
  setPending(pending: boolean): void;
  /** 语言切换时刷新画布文案 */
  setLabels(labels: SceneLabels): void;
  destroy(): void;
}

/**
 * 创建场景并启动渲染循环；调用方负责在卸载时 destroy()。
 */
export function createWishBottleScene(
  canvas: HTMLCanvasElement,
  reducedMotion: boolean,
  labels: SceneLabels,
): WishBottleScene {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      setTotal: () => undefined,
      setTarget: () => undefined,
      setPending: () => undefined,
      setLabels: () => undefined,
      destroy: () => undefined,
    };
  }
  ctx.scale(dpr, dpr);

  const state = {
    total: 0,
    target: 120,
    pending: false,
    labels,
    settled: [] as SettledStar[],
    flying: [] as FlyingStar[],
  };

  const mkSettled = (x: number, y: number): SettledStar => ({
    x,
    y,
    rot: Math.random() * Math.PI * 2,
    phase: Math.random() * Math.PI * 2,
    ci: pickCi(),
  });

  /** 存量直灌（首载 / 回落重播 / 超上限 delta） */
  const seed = (n: number): void => {
    state.settled = [];
    const hh = pileH(n);
    for (let i = 0; i < n; i++) {
      const fr = (i + Math.random()) / n;
      state.settled.push(mkSettled(randX(hh), FLOOR - 13 - fr * hh));
    }
  };

  /** 差值落星（重力 + 一次弹跳入堆） */
  const spawnFall = (n: number): void => {
    const hhBefore = pileH(state.settled.length);
    const hhAfter = pileH(state.settled.length + n);
    for (let i = 0; i < n; i++) {
      const fr = (i + Math.random()) / n;
      const ty =
        FLOOR -
        12 -
        Math.random() * 4 -
        (hhBefore + fr * (hhAfter - hhBefore));
      state.flying.push({
        x: CX + (Math.random() * 36 - 18),
        y: 98,
        vx: 0,
        vy: 0,
        tx: randX(hhAfter),
        ty,
        rot: Math.random() * Math.PI * 2,
        spin: 0.08 + (Math.random() * 0.2 - 0.1),
        ci: pickCi(),
        bounced: false,
        fade: 1,
        out: false,
      });
    }
  };

  const step = (): void => {
    const { flying, settled } = state;
    for (let i = flying.length - 1; i >= 0; i--) {
      const f = flying[i];
      if (f.out) {
        f.x += f.vx;
        f.y += f.vy;
        f.fade -= 0.03;
        if (f.fade <= 0) flying.splice(i, 1);
        continue;
      }
      f.vy += 0.55;
      f.y += f.vy;
      f.x += (f.tx - f.x) * 0.07;
      f.rot += f.spin;
      if (f.vy > 0 && f.y >= f.ty) {
        if (!f.bounced) {
          f.vy = -f.vy * 0.3;
          f.bounced = true;
          f.y = f.ty;
        } else {
          settled.push(mkSettled(f.tx, f.ty));
          flying.splice(i, 1);
        }
      }
    }
  };

  const draw = (now: number): void => {
    const c = ctx as CanvasRenderingContext2D;
    const T = NIGHT;
    c.clearRect(0, 0, W, H);

    // 背景星光
    const TX = [88, 58, 398, 428, 386];
    const TY = [152, 246, 118, 262, 322];
    c.save();
    for (let i = 0; i < 5; i++) {
      const a = 0.5 * (0.5 + 0.5 * Math.sin(now * 0.0012 + i * 1.7));
      c.globalAlpha = reducedMotion ? 0.4 : a;
      c.strokeStyle = `rgb(${T.twinkle})`;
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(TX[i] - 4, TY[i]);
      c.lineTo(TX[i] + 4, TY[i]);
      c.moveTo(TX[i], TY[i] - 4);
      c.lineTo(TX[i], TY[i] + 4);
      c.stroke();
    }
    c.restore();

    // 玻璃底 + 内容裁剪
    bottlePath(c, 0);
    c.fillStyle = T.glassFill;
    c.fill();
    c.save();
    bottlePath(c, 7);
    c.clip();
    // 瓶底软影
    c.fillStyle = T.floor;
    c.beginPath();
    c.ellipse(CX, FLOOR + 2, 100, 10, 0, 0, Math.PI * 2);
    c.fill();
    // 暖光
    const g = c.createRadialGradient(CX, 306, 10, CX, 306, 150);
    g.addColorStop(0, `rgba(${T.glow},${T.glowA})`);
    g.addColorStop(1, `rgba(${T.glow},0)`);
    c.fillStyle = g;
    c.fillRect(110, 150, 244, 200);
    // 星堆（呼吸浮动）
    for (const s of state.settled) {
      const bob = reducedMotion ? 0 : Math.sin(now * 0.0011 + s.phase) * 1.3;
      const wob = reducedMotion ? 0 : Math.sin(now * 0.0007 + s.phase) * 0.03;
      drawCartoonStar(c, s.x, s.y + bob, s.rot + wob, s.ci, 1);
    }
    // 落星
    for (const f of state.flying) {
      drawCartoonStar(c, f.x, f.y, f.rot, f.ci, Math.max(0, f.fade));
    }
    c.restore();

    // 玻璃描边 + 高光
    bottlePath(c, 0);
    c.strokeStyle = T.glassStroke;
    c.lineWidth = 3;
    c.stroke();
    c.save();
    c.strokeStyle = T.glassHi;
    c.lineCap = 'round';
    c.lineWidth = 4;
    c.globalAlpha = 0.8;
    c.beginPath();
    c.moveTo(154, 214);
    c.bezierCurveTo(149, 246, 150, 272, 157, 298);
    c.stroke();
    c.lineWidth = 2.5;
    c.globalAlpha = 0.4;
    c.beginPath();
    c.moveTo(300, 214);
    c.bezierCurveTo(305, 246, 304, 272, 297, 296);
    c.stroke();
    c.lineWidth = 2.2;
    c.globalAlpha = 0.7;
    c.beginPath();
    c.moveTo(209, 94);
    c.lineTo(209, 122);
    c.stroke();
    c.globalAlpha = 0.4;
    c.beginPath();
    c.moveTo(251, 94);
    c.lineTo(251, 116);
    c.stroke();
    c.restore();
    // 瓶口
    c.strokeStyle = T.glassStroke;
    c.lineWidth = 2.5;
    c.beginPath();
    c.ellipse(CX, 86, 29, 7, 0, 0, Math.PI * 2);
    c.stroke();

    // 成本标的刻度线（漫过变金）
    const covered = state.settled.length >= state.target;
    const cl = covered ? T.accent : T.sub;
    c.save();
    c.setLineDash([6, 5]);
    c.strokeStyle = cl;
    c.globalAlpha = covered ? 0.95 : 0.6;
    c.lineWidth = 1.6;
    c.beginPath();
    c.moveTo(136, COST_Y);
    c.lineTo(326, COST_Y);
    c.stroke();
    c.restore();
    c.fillStyle = cl;
    c.font = "11px 'Noto Sans SC',sans-serif";
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.fillText(state.labels.cost, 334, COST_Y - 4);
    c.globalAlpha = 0.75;
    c.fillText(state.labels.costTarget(state.target), 334, COST_Y + 12);
    c.globalAlpha = 1;

    // 软木塞 + 吊牌
    roundRectPath(c, 198, 52, 64, 40, 10);
    c.fillStyle = '#b9895a';
    c.fill();
    c.strokeStyle = '#8f6540';
    c.lineWidth = 1.5;
    c.stroke();
    c.beginPath();
    c.ellipse(230, 54, 32, 8, 0, 0, Math.PI * 2);
    c.fillStyle = '#caa071';
    c.fill();
    c.strokeStyle = '#a87e50';
    c.lineWidth = 1;
    c.stroke();
    c.strokeStyle = T.tagLine;
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(262, 86);
    c.quadraticCurveTo(292, 96, 314, 114);
    c.stroke();
    roundRectPath(c, 308, 112, 50, 28, 8);
    c.fillStyle = T.tagBg;
    c.fill();
    c.strokeStyle = T.tagLine;
    c.lineWidth = 1;
    c.stroke();

    // 待核对半透明星（两段式第一段）
    if (state.pending) {
      const px = 230;
      const py = 104 + (reducedMotion ? 0 : Math.sin(now * 0.0016) * 3);
      c.save();
      c.setLineDash([4, 4]);
      c.strokeStyle = T.sub;
      c.globalAlpha = 0.55;
      c.lineWidth = 1.2;
      c.beginPath();
      c.arc(px, py, 17, 0, Math.PI * 2);
      c.stroke();
      c.restore();
      drawCartoonStar(
        c,
        px,
        py,
        reducedMotion ? 0.3 : now * 0.0004,
        0,
        0.5,
      );
      c.fillStyle = T.sub;
      c.font = "11px 'Noto Sans SC',sans-serif";
      c.textAlign = 'center';
      c.fillText(state.labels.pending, 230, 44);
    }
  };

  let raf = 0;
  const loop = (now: number): void => {
    step();
    draw(now);
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  return {
    setTotal(total, animateDelta) {
      const n = Math.max(0, Math.floor(total));
      if (n === state.total) return;
      if (n < state.total || !animateDelta || reducedMotion) {
        state.total = n;
        seed(n);
        return;
      }
      const delta = n - state.total;
      state.total = n;
      if (delta > MAX_DELTA_ANIMATE) {
        seed(n);
      } else {
        spawnFall(delta);
      }
    },
    setTarget(target) {
      state.target = Math.max(1, Math.floor(target));
    },
    setPending(pending) {
      state.pending = pending;
    },
    setLabels(next) {
      state.labels = next;
    },
    destroy() {
      cancelAnimationFrame(raf);
    },
  };
}
