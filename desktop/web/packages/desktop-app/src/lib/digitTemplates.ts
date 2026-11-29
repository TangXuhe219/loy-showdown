/**
 * 数字模板匹配器（8B-2，TS 移植 core/battle-ai digit_matcher.rs，2026-09-10）。
 *
 * 背景：游戏中伤害/HP/能量等数字使用自绘位图字体（BattleCD），OCR 引擎识别描边
 * 圆胖数字效果差。按「头像模板同构」思路：离线生成器把 glyph 切分为灰度模板
 * （统一高 48，index.json + bin 拼包），运行时对区域灰度做垂直投影切块 + 逐块
 * NCC 匹配 → 数字串。纯函数 1:1 对齐 Rust 实现（切块/阈值/缩放/NCC 数学逐位同构）。
 *
 * 资产两端同源（android/app/src/main/assets/data/ 与仓库根 assets/data/ 同一产物）：
 * - digit_template_index.json：{"templateSize":48,"entries":[{label,w,h,offset,length}]}
 * - digit_templates.bin：灰度像素拼包
 *
 * 桌面加载优先级（对齐 Android RemoteTemplateUpdater/RegionConfigLoader override 语义）：
 * 1. assets/config 热更 override（digit_template_index.json + digit_templates.bin.b64，
 *    由 assistantTemplateUpdater 下载落盘）——每次加载直读磁盘，不缓存（热更即生效）
 * 2. 随包 assets/data/（dev 态仓库根直读；打包态经 tauri.conf bundle.resources 纳入，
 *    2026-09-10 W46 收尾补两行映射）
 *
 * 已知边界：WASM battleCore 未导出 Rust recognize_digits（mobile FFI 专属），本模块
 * 为纯 TS 同构实现，不依赖 WASM。加载失败静默返回 null，调用方回退 OCR。
 */
import { invoke } from '@tauri-apps/api/core';
import type { RegionDefinition } from './regionCalibration';
import { regionAbsRect } from './recognitionPreview';

/** 模板统一高度（离线生成器与两端匹配器的常量契约）。 */
export const DIGIT_TEMPLATE_H = 48;

/** 单个数字模板（灰度，w × h）。 */
export interface DigitTemplate {
  label: number;
  w: number;
  h: number;
  gray: Uint8Array;
}

/** 数字匹配器（模板一次性加载，匹配纯函数；Rust DigitMatcher 同构）。 */
export class DigitMatcher {
  templates: DigitTemplate[] = [];

  /** 加载模板包（index: {"templateSize":48,"entries":[{label,w,h,offset,length}]}）。 */
  load(indexJson: string, binData: Uint8Array): number {
    const index = JSON.parse(indexJson) as {
      templateSize: number;
      entries: Array<{ label: string; w: number; h: number; offset: number; length: number }>;
    };
    if (index.templateSize !== DIGIT_TEMPLATE_H) {
      throw new Error(`digit templateSize mismatch: ${index.templateSize} != ${DIGIT_TEMPLATE_H}`);
    }
    const templates: DigitTemplate[] = [];
    for (const e of index.entries) {
      const end = e.offset + e.length;
      if (end > binData.length) {
        throw new Error(`digit '${e.label}' offset ${e.offset} + len ${e.length} > bin ${binData.length}`);
      }
      if (e.label.length === 0) throw new Error('empty label');
      const label = e.label.charCodeAt(0);
      if (label < 48 || label > 57) throw new Error(`digit label not ascii digit: ${e.label}`);
      if (e.h !== DIGIT_TEMPLATE_H) throw new Error(`digit '${e.label}' h=${e.h} != ${DIGIT_TEMPLATE_H}`);
      templates.push({ label: label - 48, w: e.w, h: e.h, gray: binData.slice(e.offset, end) });
    }
    this.templates = templates;
    return templates.length;
  }

  /**
   * 匹配单个数字图像块：trim 字形 bbox → **双向尺度归一**（保比，不拉伸）→ 逐模板 NCC。
   * 返回 (label, ncc_score)；无模板/空块返回 null。
   *
   * 尺度方向（ADR-100 收尾批 2026-10-12，能量恒 1 根修之一）：原实现固定把块**上采样**到
   * 48 高——能量数字仅 ~16-19px，上采样糊化 ⇒ NCC 临界退化、简单字形「1」误配胜出
   * （实局 232/919 帧恒 1）。块更矮时改为把**模板下采样到块高**（缩小保细节优于放大糊化）；
   * 块更高时维持原方向（块缩到模板高）。Rust DigitMatcher 同构同步。
   */
  matchBlock(block: Uint8Array, w: number, h: number): [number, number] | null {
    if (this.templates.length === 0 || w === 0 || h === 0) return null;
    let maxV = 0;
    for (const v of block) if (v > maxV) maxV = v;
    const thr = Math.trunc(maxV * 0.45);
    const [bs, be, bt, bb] = trimBbox(block, w, h, 0, w, thr);
    const bw = be - bs;
    const bh = bb - bt;
    if (bw < 2 || bh < 2) return null;
    const inner = new Uint8Array(bw * bh);
    for (let y = bt; y < bb; y++) {
      inner.set(block.subarray(y * w + bs, y * w + be), (y - bt) * bw);
    }
    // 查询块硬二值化（与模板同态：柔边消除，Rust 2026-08-29 集成实测否则同源字形 NCC 仅 0.19）
    for (let i = 0; i < inner.length; i++) {
      inner[i] = inner[i] > thr ? 255 : 0;
    }
    const refH = Math.min(bh, DIGIT_TEMPLATE_H);
    const targetW = Math.min(96, Math.max(1, Math.trunc((bw * refH) / bh)));
    let resized: Uint8Array;
    if (bh <= DIGIT_TEMPLATE_H) {
      // 矮块：模板逐个下采样到块高（同一 refH，宽度按各自模板比例），块本体不动。
      let best: [number, number] | null = null;
      for (const t of this.templates) {
        const tw = Math.max(1, Math.trunc((t.w * refH) / t.h));
        const t2 = resizeBilinear(t.gray, t.w, t.h, tw, refH);
        const score = nccGray(inner, bw, bh, t2, tw, refH);
        if (!best || score > best[1]) best = [t.label, score];
      }
      return best;
    }
    resized = resizeBilinear(inner, bw, bh, targetW, DIGIT_TEMPLATE_H);
    let best: [number, number] | null = null;
    for (const t of this.templates) {
      const score = nccGray(resized, targetW, DIGIT_TEMPLATE_H, t.gray, t.w, t.h);
      if (!best || score > best[1]) best = [t.label, score];
    }
    return best;
  }

  /**
   * 匹配一行数字区域：垂直投影切块 → 逐块匹配 → (label, score) 平行序列；
   * `/` `%` 等非数字块自然低分被过滤（低于 minScore 丢弃）。
   */
  matchLineThreshold(gray: Uint8Array, width: number, height: number, fgThresh: number, minScore: number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (const [bs, be, bt, bb] of this.cutBlocks(gray, width, height, fgThresh)) {
      const bw = be - bs;
      const bh = bb - bt;
      if (bw === 0 || bh === 0) continue;
      const block = new Uint8Array(bw * bh);
      for (let y = bt; y < bb; y++) {
        block.set(gray.subarray(y * width + bs, y * width + be), (y - bt) * bw);
      }
      const hit = this.matchBlock(block, bw, bh);
      if (hit && hit[1] >= minScore) out.push(hit);
    }
    return out;
  }

  /** 同 matchLineThreshold，默认前景阈值 96 / 最低匹配分 0.30（Rust match_line 同参）。 */
  matchLine(gray: Uint8Array, width: number, height: number): Array<[number, number]> {
    return this.matchLineThreshold(gray, width, height, 96, 0.3);
  }

  /**
   * 数字行块切分：返回块 bbox (bs, be, bt, bb)。粗切（全空列）→ 窄谷细切；
   * 区域级边框行清洗（血条上下白色高光横贯行置 0）+ 外扩 2px 捞回背景上下文。
   */
  cutBlocks(gray: Uint8Array, width: number, height: number, fgThresh: number): Array<[number, number, number, number]> {
    if (width === 0 || height === 0 || gray.length < width * height) return [];
    // 区域级边框行清洗：fg ≥ 75% 宽的横贯行置 0（字形行占比 < 75% 不受影响）
    const clean = gray.slice();
    for (let y = 0; y < height; y++) {
      let cnt = 0;
      const rowOff = y * width;
      for (let x = 0; x < width; x++) if (clean[rowOff + x] > fgThresh) cnt++;
      if (cnt * 4 >= width * 3) clean.fill(0, rowOff, rowOff + width);
    }
    // 列前景计数（描边数字间隙 > 0 像素，全空切分失效，需谷切分）
    const colCount = new Array<number>(width).fill(0);
    for (let x = 0; x < width; x++) {
      let n = 0;
      for (let y = 0; y < height; y++) {
        if (clean[y * width + x] > fgThresh) n++;
      }
      colCount[x] = n;
    }
    let segments = coarseSegments(colCount, width);
    const valleyCount = Math.max(2, Math.trunc(height / 6));
    segments = refineValleys(colCount, segments, valleyCount);
    const out: Array<[number, number, number, number]> = [];
    for (const [s, e] of segments) {
      if (e <= s || e - s < 2) continue; // MIN_BLOCK_W = 2
      const [bs0, be0, bt0, bb0] = trimBbox(clean, width, height, s, e, fgThresh);
      const bs = Math.max(0, bs0 - 2);
      const be = Math.min(width, be0 + 2);
      const bt = Math.max(0, bt0 - 2);
      const bb = Math.min(height, bb0 + 2);
      if (be > bs && bb > bt) out.push([bs, be, bt, bb]);
    }
    return out;
  }
}

/** 粗切段：全空列（count==0）为主导间隙（MIN_GAP_PX = 2）。 */
function coarseSegments(colCount: number[], width: number): Array<[number, number]> {
  const segments: Array<[number, number]> = [];
  let segStart: number | null = null;
  let gap = 0;
  for (let x = 0; x < width; x++) {
    if (colCount[x] > 0) {
      if (segStart === null) segStart = x;
      gap = 0;
    } else if (segStart !== null) {
      gap += 1;
      if (gap >= 2) {
        segments.push([segStart, x - gap + 1]);
        segStart = null;
        gap = 0;
      }
    }
  }
  if (segStart !== null) segments.push([segStart, width]);
  return segments;
}

/** 细切：窄谷断开（谷计数 ≤ valleyCount 且谷宽 ≤5 列处断开；'0' 空腔宽谷不切）。 */
function refineValleys(colCount: number[], segments: Array<[number, number]>, valleyCount: number): Array<[number, number]> {
  const refined: Array<[number, number]> = [];
  for (const [s, e] of segments) {
    let x = s;
    let curStart = s;
    while (x < e) {
      if (colCount[x] <= valleyCount) {
        const vs = x;
        while (x < e && colCount[x] <= valleyCount) x += 1;
        const ve = x;
        if (ve - vs <= 5) {
          if (vs > curStart) refined.push([curStart, vs]);
          curStart = ve;
        }
      } else {
        x += 1;
      }
    }
    if (e > curStart) refined.push([curStart, e]);
  }
  return refined;
}

/** 块内前景 bbox（返回 (xs, xe, ys, ye)；纯 trim，any 逻辑）。 */
function trimBbox(gray: Uint8Array, w: number, h: number, xs: number, xe: number, thresh: number): [number, number, number, number] {
  let ys = h;
  let ye = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = xs; x < xe; x++) {
      if (gray[row + x] > thresh) {
        if (y < ys) ys = y;
        if (y + 1 > ye) ye = y + 1;
        break;
      }
    }
  }
  if (ye === 0) return [xs, xe, 0, 0];
  return [xs, xe, ys, ye];
}

/** 双线性缩放灰度图（Rust resize_bilinear 逐位同构：像素中心对齐 + 半像素偏移）。 */
export function resizeBilinear(src: Uint8Array, sw: number, sh: number, dw: number, dh: number): Uint8Array {
  if (sw === 0 || sh === 0 || dw === 0 || dh === 0) return new Uint8Array(0);
  const out = new Uint8Array(dw * dh);
  for (let dy = 0; dy < dh; dy++) {
    const fy = (dy + 0.5) * (sh / dh) - 0.5;
    const y0 = Math.min(sh - 1, Math.max(0, Math.floor(fy)));
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = fy - y0;
    for (let dx = 0; dx < dw; dx++) {
      const fx = (dx + 0.5) * (sw / dw) - 0.5;
      const x0 = Math.min(sw - 1, Math.max(0, Math.floor(fx)));
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = fx - x0;
      const v00 = src[y0 * sw + x0];
      const v01 = src[y0 * sw + x1];
      const v10 = src[y1 * sw + x0];
      const v11 = src[y1 * sw + x1];
      const v =
        v00 * (1.0 - wx) * (1.0 - wy) +
        v01 * wx * (1.0 - wy) +
        v10 * (1.0 - wx) * wy +
        v11 * wx * wy;
      out[dy * dw + dx] = Math.min(255, Math.max(0, Math.round(v)));
    }
  }
  return out;
}

/** 灰度 NCC（尺寸不一致按 a 的尺寸重采样 b 对齐，Rust ncc_gray 同构）。 */
export function nccGray(a: Uint8Array, aw: number, ah: number, b: Uint8Array, bw: number, bh: number): number {
  if (aw !== bw || ah !== bh || aw * ah === 0) {
    if (aw === 0 || ah === 0) return 0.0;
    const b2 = resizeBilinear(b, bw, bh, aw, ah);
    return nccGray(a, aw, ah, b2, aw, ah);
  }
  const n = aw * ah;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const u = a[i] - ma;
    const v = b[i] - mb;
    num += u * v;
    da += u * u;
    db += v * v;
  }
  const den = Math.sqrt(da * db);
  return den <= 1e-9 ? 0.0 : num / den;
}

/** 便捷：匹配单行灰度区域 → 数字串（如 "379"）。 */
export function matchDigitLine(matcher: DigitMatcher, gray: Uint8Array, w: number, h: number): string {
  return matcher
    .matchLine(gray, w, h)
    .map(([d]) => String.fromCharCode(48 + d))
    .join('');
}

// ── 桌面加载链（override 热更 → 随包资产，失败静默降级） ──────────────

/** 由 default_assets_config_dir（…/assets/config）推导仓库/安装根目录。 */
async function resolveRootDir(): Promise<string | null> {
  try {
    const dir = await invoke<string>('default_assets_config_dir');
    if (!dir) return null;
    return dir.replace(/[\\/]assets[\\/]config[\\/?]*$/, '') || null;
  } catch {
    return null;
  }
}

/** base64（含 data URL 前缀容忍）→ 字节。 */
function base64ToBytes(b64: string): Uint8Array {
  const raw = b64.includes('base64,') ? b64.slice(b64.indexOf('base64,') + 7) : b64;
  const bin = atob(raw.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export interface DigitMatcherSource {
  matcher: DigitMatcher;
  /** 模板来源（override = 热更落盘；bundled = 随包资产）。 */
  source: 'override' | 'bundled';
}

let matcherCache: DigitMatcherSource | null | undefined;

/** 清空匹配器缓存（热更落盘后调用，下次识别即用新模板）。 */
export function resetDigitMatcherCache(): void {
  matcherCache = undefined;
}

/**
 * 加载数字模板匹配器（优先热更 override，回退随包；任一失败返回 null）。
 * override 每次直读磁盘（热更即生效，不缓存）；bundled 成功后进程内缓存。
 */
export async function loadDigitMatcher(): Promise<DigitMatcherSource | null> {
  // override 优先：直读磁盘不缓存（对齐 Android RegionConfigLoader override 不缓存语义）
  try {
    const dir = await invoke<string>('default_assets_config_dir');
    if (dir) {
      const indexJson = await invoke<string>('load_region_config', {
        rootDir: dir,
        fileName: 'digit_template_index.json',
      });
      const binB64 = await invoke<string>('load_region_config', {
        rootDir: dir,
        fileName: 'digit_templates.bin.b64',
      });
      const matcher = new DigitMatcher();
      matcher.load(indexJson, base64ToBytes(binB64));
      if (matcher.templates.length > 0) return { matcher, source: 'override' };
    }
  } catch {
    /* 无 override / 读取失败 → 回退随包 */
  }
  if (matcherCache !== undefined) return matcherCache;
  matcherCache = await loadBundledMatcher();
  return matcherCache;
}

/** 随包资产加载（dev 仓库根 / 打包资源目录；bin 经 read_image_as_data_url 通道取字节）。 */
async function loadBundledMatcher(): Promise<DigitMatcherSource | null> {
  try {
    const root = await resolveRootDir();
    if (!root) return null;
    const sep = root.endsWith('/') || root.endsWith('\\') ? '' : '/';
    const indexJson = await invoke<string>('load_region_config', {
      rootDir: root,
      fileName: 'assets/data/digit_template_index.json',
    });
    const dataUrl = await invoke<string>('read_image_as_data_url', {
      path: `${root}${sep}assets/data/digit_templates.bin`,
    });
    const matcher = new DigitMatcher();
    matcher.load(indexJson, base64ToBytes(dataUrl));
    return matcher.templates.length > 0 ? { matcher, source: 'bundled' } : null;
  } catch {
    return null;
  }
}

/**
 * 识别数字区域集（Android runDigitRecognition 同语义：筛选 `_damage` / `_hp_percent` /
 * `_pet_energy` 区域，逐区域旋转反校正采样 → NCC → 数字串）。
 *
 * @param regions 当前场景区域定义（含 rotation）
 * @returns regionId → 数字串（如 {"skill_1_damage":"379"}；模板不可用返回空 Map）
 */
export async function recognizeDigitRegions(
  imageEl: HTMLImageElement,
  natW: number,
  natH: number,
  regions: RegionDefinition[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const loaded = await loadDigitMatcher();
  if (!loaded) return out;
  const targets = regions.filter((r) =>
    r.id.endsWith('_damage') || r.id.endsWith('_hp_percent') || r.id.endsWith('_pet_energy'),
  );
  for (const region of targets) {
    const rect = regionAbsRect(region, natW, natH);
    const gray = readRegionGray(imageEl, rect, region.ratio.rotation);
    if (!gray) continue;
    const digits = matchDigitLine(loaded.matcher, gray.gray, gray.width, gray.height);
    if (digits) out.set(region.id, digits);
  }
  return out;
}

/** 裁剪区域 → 灰度矩阵（rotation 非零时反向旋转采样，对齐 Rust recognize_digits 标定旋转反校正）。 */
function readRegionGray(
  img: HTMLImageElement,
  rect: { x: number; y: number; width: number; height: number },
  rotationDeg: number,
): { gray: Uint8Array; width: number; height: number } | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = rect.width;
    canvas.height = rect.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const rot = ((rotationDeg % 360) + 360) % 360;
    if (rot !== 0) {
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      ctx.translate(cx, cy);
      ctx.rotate((-rot * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }
    ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
    const data = ctx.getImageData(0, 0, rect.width, rect.height);
    const gray = new Uint8Array(rect.width * rect.height);
    for (let i = 0; i < gray.length; i++) {
      const idx = i * 4;
      gray[i] = Math.trunc(0.299 * data.data[idx] + 0.587 * data.data[idx + 1] + 0.114 * data.data[idx + 2]);
    }
    return { gray, width: rect.width, height: rect.height };
  } catch {
    return null;
  }
}

/** bytes → base64（热更落盘用；export 供 assistantTemplateUpdater 复用同编解码）。 */
export { bytesToBase64 };
