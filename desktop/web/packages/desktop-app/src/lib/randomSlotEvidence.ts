/**
 * 随机精灵槽位证据（批10B/10B-3①，移植 core/battle-ai avatar_hybrid_matcher.detect_question_mark）。
 *
 * 证据源（对齐 Android 识别层 isRandom 判定，MainActivity.kt:2750 上游）：
 * 首发页随机槽头像左上角带「黑底白问号」角标，标定档以 `random_mark_{left|right}_{1-6}`
 * 区域就近覆盖（mobile_2_17/2_33 已标定；PC 10 档已播种 `random_mark_*` 键但为零面积
 * 占位 → `regionRectsById` 产出 0×0，探针在 `w === 0 || h === 0` 处返回 null，全 false 不硬造。
 * 用户标定某一 PC 档后该档探针立即生效）。
 * 判定 = 区域内黑底占比 ≥ QUESTION_MARK_BLACK_RATIO 且白问号可见
 * （≥ QUESTION_MARK_WHITE_RATIO），阈值/亮度门逐字移植 Rust 实现
 * （avatar_hybrid_matcher.rs:85-94），与 Android 端同标定同阈值行为一致。
 *
 * 实证记录（2026-09-10，真实帧回放 mobile_2_33 标定）：
 * - starter_select包含随机精灵示例.jpg：left_2..6 五个随机槽全检出（black 0.52-0.57/white
 *   0.09-0.11）；首发1/首发2/starter_sample 对照帧 24 槽零误报（敌方隐藏剪影高黑零白被
 *   白色门正确拒绝）；
 * - 边界案例：右侧真实精灵头像亮色部分跨入 random_mark_right_1 区域角（0.33/0.04）判 Q，
 *   Rust 同阈值同标定同帧同判（非桌面缺陷），面板人工纠偏为两端共同恢复路径。
 *
 * 分层：纯函数零 import（node 冒烟直跑）；DOM 像素抽取经 extractRegionRgba 单点隔离并
 * 做 document 守卫（node 下返回 null → 探针全 false，不抛错）。
 */

/** 问号角标判定的黑底占比阈值（黑色像素 / 区域总像素；Rust QUESTION_MARK_BLACK_RATIO）。 */
export const QUESTION_MARK_BLACK_RATIO = 0.25;
/** 白问号可见占比阈值（白色像素 / 区域总像素；Rust QUESTION_MARK_WHITE_RATIO）。 */
export const QUESTION_MARK_WHITE_RATIO = 0.03;
/** 黑色像素亮度门（灰度 < 该值视为黑底；Rust QUESTION_MARK_BLACK_LUM）。 */
export const QUESTION_MARK_BLACK_LUM = 45.0;
/** 白色像素亮度门（灰度 > 该值视为白问号；Rust QUESTION_MARK_WHITE_LUM）。 */
export const QUESTION_MARK_WHITE_LUM = 200.0;

/** 问号角标检测统计（对齐 Rust QuestionMarkStats，供诊断/调参）。 */
export interface QuestionMarkStats {
  blackRatio: number;
  whiteRatio: number;
  isQuestionMark: boolean;
}

/** RGBA 像素 → 黑/白占比 + 是否问号角标（detect_question_mark 逐字移植；像素数取实际数组长度）。 */
export function questionMarkStatsFromRgba(rgba: ArrayLike<number>): QuestionMarkStats {
  const n = Math.floor(rgba.length / 4);
  if (n === 0) return { blackRatio: 0, whiteRatio: 0, isQuestionMark: false };
  let black = 0;
  let white = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const lum = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
    if (lum < QUESTION_MARK_BLACK_LUM) black += 1;
    else if (lum > QUESTION_MARK_WHITE_LUM) white += 1;
  }
  const blackRatio = black / n;
  const whiteRatio = white / n;
  return {
    blackRatio,
    whiteRatio,
    isQuestionMark: blackRatio >= QUESTION_MARK_BLACK_RATIO && whiteRatio >= QUESTION_MARK_WHITE_RATIO,
  };
}

/** 标定区域比例形状（RegionDefinition.ratio 的结构子集，避免拖入类型依赖保持零 import）。 */
interface RegionRatioLike {
  left_ratio: number;
  top_ratio: number;
  width_ratio: number;
  height_ratio: number;
}

/** 区域定义子集（id + ratio）。 */
interface RegionLike {
  id: string;
  ratio: RegionRatioLike;
}

/**
 * 已装载图片的指定比例矩形 → RGBA 像素（regionAbsRect 同款比例换算 + 边界钳制）。
 * 非 DOM 环境（node 冒烟）返回 null。
 */
export function extractRegionRgba(
  img: HTMLImageElement,
  natW: number,
  natH: number,
  ratio: RegionRatioLike,
): Uint8ClampedArray | null {
  if (typeof document === 'undefined') return null;
  try {
    const x = Math.max(0, Math.min(Math.round(ratio.left_ratio * natW), natW - 1));
    const y = Math.max(0, Math.min(Math.round(ratio.top_ratio * natH), natH - 1));
    const w = Math.max(0, Math.min(Math.round(ratio.width_ratio * natW), natW - x));
    const h = Math.max(0, Math.min(Math.round(ratio.height_ratio * natH), natH - y));
    if (w === 0 || h === 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, x, y, w, h, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  } catch {
    return null;
  }
}

/** 随机槽探针产物（下标 = 槽位 0-5；true = 该槽问号角标命中）。 */
export interface StarterRandomSlots {
  mySlots: boolean[];
  enemySlots: boolean[];
}

/** random_mark 区域 id 解析（`random_mark_left_3` → 我方槽 2）。 */
function randomMarkSlotOf(regionId: string): { side: 'my' | 'enemy'; slot: number } | null {
  const m = regionId.match(/^random_mark_(left|right)_([1-6])$/);
  if (!m) return null;
  return { side: m[1] === 'left' ? 'my' : 'enemy', slot: Number(m[2]) - 1 };
}

/**
 * 首发帧随机槽探针：对 regions 中全部 `random_mark_*` 区域做问号角标像素判定。
 * 无标定区域（PC 档）/非 DOM 环境/抽取失败 → 对应槽 false（「缺证据不置位」语义）。
 */
export function probeStarterRandomSlots(
  img: HTMLImageElement | null,
  natW: number,
  natH: number,
  regions: ReadonlyArray<RegionLike>,
): StarterRandomSlots {
  const out: StarterRandomSlots = {
    mySlots: Array.from({ length: 6 }, () => false),
    enemySlots: Array.from({ length: 6 }, () => false),
  };
  if (!img) return out;
  for (const region of regions) {
    const pos = randomMarkSlotOf(region.id);
    if (!pos) continue;
    const rgba = extractRegionRgba(img, natW, natH, region.ratio);
    if (!rgba) continue;
    if (questionMarkStatsFromRgba(rgba).isQuestionMark) {
      out[`${pos.side}Slots`][pos.slot] = true;
    }
  }
  return out;
}
