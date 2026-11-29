/**
 * 段位**颜色**判定（HSV 闭集）—— ADR-279。
 *
 * 为什么按颜色而不是按文本/图标形状：
 * - 每赛季徽章**换皮**（图形/纹样变），但**色相基本不变**（用户 2026-11-04 口径）；
 * - 敌方段位在首发界面只有徽章（无文字），露出的稳定特征只有颜色；
 * - 文本 OCR 只在局外面板可靠（`lobby_tier_name`），且 PC 低段区未标定。
 *
 * 标定来源（本文件全部阈值来自 **S4 赛季奖励页实拍**三张 1920×862 截图的文字色实测，
 * 每档 1~2 行取样，取饱和度前 40% 像素的中位 HSV）：
 *
 * | 档位 | H | S | V | 样本 |
 * |---|---|---|---|---|
 * | 见习决斗家 | 41.6 | **0.26** | 0.89 | Ⅲ/Ⅳ |
 * | 初级决斗家 | 84.8~84.9 | 0.79 | 0.61 | Ⅰ/Ⅲ |
 * | 中级决斗家 | 194.3 | 0.56 | 0.76 | Ⅰ |
 * | 高级决斗家 | 259.1~259.8 | 0.50 | 0.91 | Ⅰ/Ⅲ |
 * | 特级决斗家 | 25.7~26.0 | 0.74~0.78 | 0.80~0.81 | Ⅰ/Ⅲ ×2 图 |
 * | 首席决斗家 | 4.2~4.8 | 0.60~0.61 | 0.745 | Ⅰ/Ⅲ ×2 图 |
 * | 大师决斗家 | 40.5 | **0.875** | 0.871 | 大师 |
 *
 * 判据设计（**先宽后校准**，用户口径）：
 * - 灰 vs 金 H 都≈41 ⇒ **必须靠 S 区分**（0.26 vs 0.875），这是唯一的近邻歧义对；
 * - 红(4.5) vs 橙(26) 边界取 14/15；橙 vs 金 边界取 33/36（实测 26 vs 40.5）；
 * - 其余档位 H 间隔 ≥60，范围放到 ±20~25 仍无重叠；
 * - **空档一律 null**（不猜）——留出的空档正是"新赛季色相漂移"的缓冲带。
 *
 * **徽章 / 旗帜色**（跨赛季两面旗实拍，2026-11-04；用户口径「不同赛季旗帜花纹变、颜色一致」）：
 *
 * | 档位 | 旗1 H/S/V | 旗2 H/S/V | 与文字色差 | 处理 |
 * |---|---|---|---|---|
 * | 见习 | 34.7 / 0.15 / 0.49 | 35.3 / 0.27 / 0.38 | S 更低、更暗 | 灰档 vMin 0.35→0.30 |
 * | 初级 | **143.2** / 0.41 / 0.57 | **145.1** / 0.56 / 0.58 | **+58（青绿）** | 独立区间 126~164 |
 * | 中级 | 203.1 / 0.58 / 0.59 | 204.3 / 0.65 / 0.46 | +9 | 沿用文字区间 + 放宽 |
 * | 高级 | 254.1 / 0.50 / 0.65 | 254.1 / 0.57 / 0.59 | -5 | 同上 |
 * | 特级 | 24.9 / 0.74 / 0.68 | 23.9 / 0.80 / 0.68 | -1 | 同上 |
 * | 首席 | 1.2 / 0.61 / 0.67 | 1.0 / 0.68 / 0.60 | -3 | 同上 |
 * | 大师 | 45.6 / 0.60 / 0.92 | 44.3 / 0.64 / 0.92 | +5 | 同上 |
 *
 * 关键结论：**只有绿是"另一个峰"**（旗帜青绿 143~145 vs 文字草绿 85），其余 6 档跨材质
 * 差异 ≤10 度。因此徽章用**独立区间表**（`BADGE_BANDS`），而不是单一 hue offset——
 * 58 度的偏移若写成常数会把其余档一起带偏。
 *
 * 已知偏差（L1-019 显式登记）：
 * - 灰档与金档的**低饱和淡金**仍可能互相靠拢：灰用 S≤0.32 + V≥0.30，金用 S≥0.50，
 *   中间 0.32~0.50 落空 ⇒ 返回 null（不猜）。
 * - 旗帜截图含木纹背景与金色星星，靠"最大色相桶"取主色规避；对局内小徽章取色更干净。
 *
 * 纯函数 / 无 IO / 无 DOM（入参为像素数组），可 node 冒烟（L1-003 / L2-004）。
 */

import type { TierFamily } from './rankVision';

/** HSV（H 0~360，S/V 0~1）。 */
export interface Hsv {
  h: number;
  s: number;
  v: number;
}

/** 取色来源（决定是否套用徽章偏移与放宽量）。 */
export type ColorSource = 'text' | 'badge';

/** RGB(0~255) → HSV。 */
export function rgbToHsv(r: number, g: number, b: number): Hsv {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

/**
 * 从像素集合提取主色（HSV）。
 *
 * 算法（与实测脚本一致，保证阈值可复现）：先剔除**背景像素**（`v>0.90 && s<0.30` 的
 * 米白/浅色花纹），再按饱和度降序取前 40% 求中位——文字/图标主色通常是区域内最饱和的
 * 那一撮；灰档因饱和度普遍低，取前 40% 后中位仍稳定（实测 0.26）。
 *
 * 返回 `null` = 有效像素过少（区域没标定 / 被遮挡），调用方按"未识别"处理（不猜）。
 */
export function dominantHsv(pixels: Iterable<readonly [number, number, number]>): Hsv | null {
  const list: Hsv[] = [];
  for (const [r, g, b] of pixels) {
    const hsv = rgbToHsv(r, g, b);
    if (hsv.v > 0.9 && hsv.s < 0.3) continue; // 背景（米白/浅花纹）
    list.push(hsv);
  }
  if (list.length < 40) return null; // 样本不足：多半是区域没框住内容
  list.sort((a, b) => b.s - a.s);
  const top = list.slice(0, Math.max(1, Math.floor(list.length * 0.4)));
  const med = (arr: number[]): number => {
    const s = [...arr].sort((x, y) => x - y);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
  };
  return {
    h: med(top.map((p) => p.h)),
    s: med(top.map((p) => p.s)),
    v: med(top.map((p) => p.v)),
  };
}

/** 一条颜色区间（闭区间；`sMin` 是主要判别量，灰/金靠它分开）。 */
interface ColorBand {
  family: TierFamily;
  hMin: number;
  hMax: number;
  sMin: number;
  /** 灰档专用：S 上限（超过即不是灰）。 */
  sMax?: number;
  /** 明度下限（防全黑描边）。 */
  vMin?: number;
}

/**
 * 文字色区间（S4 实测中心 ± 余量；空档 = 不猜）。
 *
 * 顺序无关（互斥由区间保证），但灰档需先判（`sMax`）。
 */
const TEXT_BANDS: readonly ColorBand[] = [
  // 灰：H 无意义（实测 41 是被背景带偏），只看 S 低 + 明度中高
  { family: '见习', hMin: 0, hMax: 360, sMin: 0, sMax: 0.32, vMin: 0.35 },
  // 红：实测 4.2~4.8（跨 0 点，两段）
  { family: '首席', hMin: 0, hMax: 14, sMin: 0.4 },
  { family: '首席', hMin: 335, hMax: 360, sMin: 0.4 },
  // 橙：实测 25.7~26.0
  { family: '特级', hMin: 15, hMax: 33, sMin: 0.55 },
  // 金：实测 40.5（S 高，与灰区分）
  { family: '大师', hMin: 36, hMax: 55, sMin: 0.6 },
  // 绿：实测 84.8（**文字**草绿）
  { family: '初级', hMin: 68, hMax: 110, sMin: 0.45 },
  // 蓝：实测 194.3
  { family: '中级', hMin: 168, hMax: 222, sMin: 0.35 },
  // 紫：实测 259.1
  { family: '高级', hMin: 232, hMax: 292, sMin: 0.3 },
];

/**
 * **徽章/旗帜**色区间（跨赛季两面旗实测，见文件头「旗帜实测」表）。
 *
 * 与 `TEXT_BANDS` 的唯一实质差异 = **绿**：旗帜布面是**青绿**（H 143~145，两赛季一致），
 * 而奖励页文字是**草绿**（H 85）。这不是"偏移"而是一个**独立的峰**——偏移量 58 度远超
 * 其它档（±10），用单一 offset 表达会失真，故徽章单独成表。
 *
 * 其余 6 档沿用文字区间（实测差异 ≤10：中级 +9 / 高级 -5 / 特级 -1 / 首席 -3 / 金 +5），
 * 仅在 `BADGE_TOLERANCE_DEG` 上放宽，覆盖换皮与光照。
 */
const BADGE_BANDS: readonly ColorBand[] = [
  // 灰：旗帜实测 S=0.15/0.27、V=0.38~0.49（比文字更暗）⇒ vMin 降到 0.30
  { family: '见习', hMin: 0, hMax: 360, sMin: 0, sMax: 0.32, vMin: 0.30 },
  // 红：实测 1.0~1.2 ⇒ 上界 12（给 7 度余量，但**不得**吃到橙 24——见下方 tol=0 说明）
  { family: '首席', hMin: 0, hMax: 12, sMin: 0.40 },
  { family: '首席', hMin: 333, hMax: 360, sMin: 0.40 },
  // 橙：实测 23.9~24.9
  { family: '特级', hMin: 14, hMax: 36, sMin: 0.55 },
  // 金：实测 44.3~45.6
  { family: '大师', hMin: 38, hMax: 58, sMin: 0.50 },
  // 绿（旗帜/徽章）：两赛季实测 143.2 / 145.1 ⇒ 区间 126~164
  { family: '初级', hMin: 126, hMax: 164, sMin: 0.38 },
  { family: '中级', hMin: 178, hMax: 232, sMin: 0.40 },
  { family: '高级', hMin: 236, hMax: 288, sMin: 0.30 },
];

/**
 * 徽章取色的额外容差 = **0**。
 *
 * 为什么不加容差：`BADGE_BANDS` 的区间本身就是"实测值 ±10~18"（跨两个赛季验证过，同档
 * 差异 ≤2 度）。若再叠 12 度容差，相邻档会互相侵入——实测踩到：橙 24.9 被红（0~16 + 12）
 * 抢走。区间即余量，容差必须为 0，否则判定结果依赖循环顺序（不可预测）。
 */
const BADGE_TOLERANCE_DEG = 0;

/**
 * HSV → 段位档（闭集；判不出返回 `null`，不猜）。
 *
 * @param hsv 区域主色
 * @param opts.source `text`（奖励页/局外文字，默认）或 `badge`（徽章本体 / 旗帜取色）
 */
export function classifyTierHsv(
  hsv: Hsv | null,
  opts?: { source?: ColorSource },
): TierFamily | null {
  if (!hsv) return null;
  const source = opts?.source ?? 'text';
  const bands = source === 'badge' ? BADGE_BANDS : TEXT_BANDS;
  const tol = source === 'badge' ? BADGE_TOLERANCE_DEG : 0;
  const h = ((hsv.h % 360) + 360) % 360;

  // 灰档优先（唯一的低饱和档）：命中即返回，避免灰被后面的彩色区间按 H 抢走。
  const gray = bands[0];
  if (hsv.s <= (gray.sMax ?? 0.32) && hsv.v >= (gray.vMin ?? 0.35)) return gray.family;

  for (const band of bands) {
    if (band.family === gray.family) continue;
    if (hsv.s < band.sMin) continue;
    const center = (band.hMin + band.hMax) / 2;
    const halfWidth = (band.hMax - band.hMin) / 2 + tol;
    const circDist = Math.abs(((h - center + 540) % 360) - 180);
    if (circDist <= halfWidth) return band.family;
  }
  return null;
}

/** 便捷入口：像素 → 档位（取色 + 判定一步）。 */
export function classifyTierFromPixels(
  pixels: Iterable<readonly [number, number, number]>,
  opts?: { source?: ColorSource },
): { family: TierFamily; hsv: Hsv } | null {
  const hsv = dominantHsv(pixels);
  if (!hsv) return null;
  const family = classifyTierHsv(hsv, opts);
  return family ? { family, hsv } : null;
}

/** 阈值表只读快照（测试/诊断/标定页用；禁止消费方按它二次实现判定）。 */
export function tierColorBands(source: ColorSource = 'text'): ReadonlyArray<{
  family: TierFamily;
  hMin: number;
  hMax: number;
  sMin: number;
  sMax?: number;
  vMin?: number;
}> {
  return source === 'badge' ? BADGE_BANDS : TEXT_BANDS;
}
