/**
 * 识别预览 — 对标 Flutter 参考端 `recognition_preview_service.dart` + `phash_matcher.dart`
 *
 * **V42o 整体切换（2026-09-23）**：头像匹配的**唯一实现**已切到 Rust `battle-ai` 掩码 NCC 管线
 * （`assistantRecognitionEngine.ts` → Tauri `recognize_lineup_v2`，与 Android 生产同函数）。
 * 本文件职责收敛为「裁剪 + 搬运 + 结果映射 + OCR」；TS 侧 pHash/颜色匹配仅在**引擎不可用时**
 * 降级生效（`matchAvatarTs`，登记为临时债，见 `docs/数据债台账.md`），正常路径不参与。
 * 切换动因：训练闭环附加索引（`head-templates_template_extra_v*`）只有掩码管线消费——
 * 桌面跑 TS 匹配时训练成果永远不生效（L1-003 / L1-016）。
 *
 * 最小闭环（用户确认 2026-08-30）：
 * - OCR：number/text 区域用 pytesseract（windows_ocr.py，经 Tauri `ocr_region` 命令）
 * - 头像：Rust 掩码管线（可信命中 = 掩码 ≥0.85 / 同源 ≥0.90；未达阈值为兜底猜测）
 * - E-20（2026-09-18 线 B1）：头像候选池按「本局协议真值白名单」**分区预筛**（空 = 全量匹配），
 *   非白名单候选**排除**（非降权）
 *
 * ✅ 符合 L1-003（业务规则只在 Rust）/ L2-004（映射纯函数可单测）/ L1-012（契约字段与参考端一致）
 * ✅ 符合 F4（OCR/匹配返回值 = 结构化输出）、F8（类型判定/匹配为确定性判定）
 */
import { invoke } from '@tauri-apps/api/core';
import { diagLog } from './assistantCapture';
import {
  ensureRecognitionEngine,
  noteEngineDegrade,
  recognizeLineupWithEngine,
  type EngineRoiInput,
  type RustRecognizedPet,
} from './assistantRecognitionEngine';
import type { RegionDefinition } from './regionCalibration';
import type { WhitelistPairs } from './assistantProtocolSeam';

// ── 类型（对齐参考端 `RecognitionType` / `AvatarConfidenceSource`） ─────

/** 识别类型枚举（对齐 Flutter `RecognitionType`）。 */
export type RecognitionType = 'avatar' | 'number' | 'text';

/** 头像识别置信度来源（最小闭环仅用 headBig，其余保留枚举供后续扩展）。 */
export type AvatarConfidenceSource = 'model' | 'template' | 'headBig' | 'none';

/** 单个区域的识别预览结果（对齐 Flutter `RecognitionPreviewResult` 字段）。 */
export interface RecognitionPreviewResult {
  regionId: string;
  regionName: string;
  type: RecognitionType;
  recognizedText?: string;
  matchedName?: string;
  /** 相似度/置信度（0.0-1.0）；OCR 结果固定 1.0。 */
  confidence: number;
  success: boolean;
  errorMessage?: string;
  /** 头像匹配最佳候选精灵名（即使失败也返回，用于诊断/入库）。 */
  bestCandidateName?: string;
  /** 匹配命中的形态名（8B-2 form 级反查透传；head 索引 form 字段，主形态/未知为空串）。 */
  matchedForm?: string;
  /** 候选建议名（按相似度降序）。 */
  suggestions: string[];
  /** 置信度来源。 */
  confidenceSource: AvatarConfidenceSource;
}

/** 头像兜底特征索引条目（对齐 Flutter `HeadBigTemplate`）。 */
export interface PhashEntry {
  petName: string;
  form: string;
  assetPath: string;
  phash: string;
}

// ── 展示文本（对齐参考端 `RecognitionPreviewResult.displayText`） ────────

/** 格式化识别结果的展示文本（UI 叠加渲染用）。 */
export function formatDisplayText(r: RecognitionPreviewResult): string {
  const pct = Math.round(r.confidence * 100);
  if (!r.success) {
    // 头像猜测（head_big 与游戏内截图异源，success 恒 false）分两档展示：
    // ① 过可信名门禁（≥ AVATAR_MATCH_MIN_CONFIDENCE）→ 「✗ 兜底」（该槽未命中，仅供参照）；
    // ② 低置信（< 门禁）→ 「? 名字 [兜底 n%]」——低置信也作名透传（见 matchAvatarTs），带问号与
    //    置信度提示其为猜测，避免与已确认槽混淆。无 bestCandidateName 才落 errorMessage 诊断分支。
    if (r.type === 'avatar' && r.bestCandidateName) {
      if (!avatarMatchTrusted(r.confidence)) {
        return `? ${r.bestCandidateName} [兜底 ${pct}%]`;
      }
      return `✗ 兜底: ${r.bestCandidateName}`;
    }
    return `✗ ${r.errorMessage ?? '识别失败'}`;
  }
  switch (r.type) {
    case 'avatar':
      switch (r.confidenceSource) {
        case 'model':
          return `→ ${r.matchedName ?? '?'} [模型 ${pct}%]`;
        case 'template':
          return `→ ${r.matchedName ?? '?'} [模板 ${pct}%]`;
        case 'headBig':
          return `→ ${r.matchedName ?? '?'} [兜底 ${pct}%]`;
        default:
          return `→ ${r.matchedName ?? '?'}`;
      }
    case 'number':
    case 'text': {
      const t = r.recognizedText ?? '';
      return t ? `→ "${t}"` : '→ (空)';
    }
  }
}

// ── pHash 感知哈希（对齐参考端 `phash_matcher.dart`） ──────────────────

/** 数值裁剪到整数区间。 */
function clampInt(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** 由图片裁剪区域计算 pHash（绘制到 32×32 离屏 canvas）。 */
export function computePhashFromImage(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
): string {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  // 高质量平滑（近似参考端 cubic / 构建脚本 BICUBIC）；残余浮点误差由兜底语义容忍
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 32, 32);
  return phashFromCanvas(canvas);
}

/** 由已装载 32×32 像素的画布计算 pHash（灰度 → DCT → 二值化）。 */
export function phashFromCanvas(canvas: HTMLCanvasElement): string {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const data = ctx.getImageData(0, 0, 32, 32);

  // 提取 32×32 灰度矩阵（对齐参考端 `gray.getPixel(j, i).r`）
  const matrix: number[][] = [];
  for (let i = 0; i < 32; i++) {
    matrix[i] = new Array(32);
    for (let j = 0; j < 32; j++) {
      const idx = (i * 32 + j) * 4;
      const r = data.data[idx];
      const g = data.data[idx + 1];
      const b = data.data[idx + 2];
      // 标准亮度权重（与 image 包 grayscale 一致）
      matrix[i][j] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }

  const dct = compute2dDct(matrix, 32);

  // 取左上角 8×8 低频分量（row-major：lowFreq[i*8+j] = dct[i][j]）
  const lowFreq: number[] = [];
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) {
      lowFreq.push(dct[i][j]);
    }
  }

  // 平均阈值（排除索引 0 = DC 分量）
  let sum = 0;
  for (let i = 1; i < lowFreq.length; i++) sum += lowFreq[i];
  const avg = sum / (lowFreq.length - 1);

  // 二值化（DC 分量固定为 0）
  const bits = new Array<number>(64).fill(0);
  for (let i = 1; i < 64; i++) {
    bits[i] = lowFreq[i] > avg ? 1 : 0;
  }

  // 每 4 bit 合成一个十六进制字符
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    const nibble = bits[i] * 8 + bits[i + 1] * 4 + bits[i + 2] * 2 + bits[i + 3];
    hex += nibble.toString(16);
  }
  return hex;
}

/**
 * 2D DCT-II（对齐参考端 `_compute2dDct`，可分离：先行 DCT 后列 DCT）。
 * 余弦表与系数预计算，保证与索引哈希可比。
 */
function compute2dDct(matrix: number[][], n: number): number[][] {
  // 预计算余弦表 cos(pi * (2m+1) * k / (2n))
  const cosTable: number[][] = [];
  for (let k = 0; k < n; k++) {
    cosTable[k] = new Array(n);
    for (let m = 0; m < n; m++) {
      cosTable[k][m] = Math.cos((Math.PI * (2 * m + 1) * k) / (2 * n));
    }
  }
  // 系数：C(0)=sqrt(1/n)，C(k>0)=sqrt(2/n)
  const coeffs: number[] = [];
  for (let k = 0; k < n; k++) {
    coeffs[k] = k === 0 ? Math.sqrt(1 / n) : Math.sqrt(2 / n);
  }

  // 行 DCT：rowDct[i][k] = coeffs[k] * Σ_m matrix[i][m]*cosTable[k][m]
  const rowDct: number[][] = [];
  for (let i = 0; i < n; i++) {
    rowDct[i] = new Array(n);
    for (let k = 0; k < n; k++) {
      let sum = 0;
      for (let m = 0; m < n; m++) {
        sum += matrix[i][m] * cosTable[k][m];
      }
      rowDct[i][k] = coeffs[k] * sum;
    }
  }

  // 列 DCT：result[i][k] = coeffs[k] * Σ_m rowDct[m][i]*cosTable[k][m]
  const result: number[][] = [];
  for (let i = 0; i < n; i++) {
    result[i] = new Array(n);
    for (let k = 0; k < n; k++) {
      let sum = 0;
      for (let m = 0; m < n; m++) {
        sum += rowDct[m][i] * cosTable[k][m];
      }
      result[i][k] = coeffs[k] * sum;
    }
  }
  return result;
}

/** 计算两个 pHash 的汉明距离（不同 bit 数）。 */
export function hammingDistance(hash1: string, hash2: string): number {
  if (hash1.length !== hash2.length) return 64;
  let distance = 0;
  for (let i = 0; i < hash1.length; i++) {
    const n1 = parseInt(hash1[i], 16);
    const n2 = parseInt(hash2[i], 16);
    distance += bitCount((n1 ^ n2) & 0xf);
  }
  return distance;
}

/** 计算 4bit 数中 1 的个数（对齐参考端 `_bitCount`）。 */
function bitCount(value: number): number {
  let count = 0;
  let v = value;
  while (v !== 0) {
    count += v & 1;
    v >>= 1;
  }
  return count;
}

/** 在候选 pHash 列表中查找最相似项。返回 (索引, 汉明距离)；候选为空返回 null。 */
export function findBestMatch(
  targetPhash: string,
  candidates: string[],
): { index: number; distance: number } | null {
  if (candidates.length === 0) return null;
  let bestIndex = 0;
  let bestDistance = hammingDistance(targetPhash, candidates[0]);
  for (let i = 1; i < candidates.length; i++) {
    const d = hammingDistance(targetPhash, candidates[i]);
    if (d < bestDistance) {
      bestDistance = d;
      bestIndex = i;
    }
  }
  return { index: bestIndex, distance: bestDistance };
}

/** 汉明距离 → 相似度（0.0-1.0）：距离 0 → 1.0，距离 64 → 0.0。 */
export function distanceToConfidence(distance: number): number {
  return 1.0 - distance / 64.0;
}

/**
 * 头像匹配**可信名门禁**阈值：低于该置信度的最佳猜测不进 `matchedName`（仅作 `bestCandidateName`）。
 *
 * 取值与消费端「低置信角标」同源（[LineupPanel.tsx](file:///d:/VScodeWorkspace/loy_showdown/desktop/web/packages/desktop-app/src/overlay/LineupPanel.tsx)
 * `LOW_CONFIDENCE_THRESHOLD` = 0.75；对齐 Android `LOW_CONFIDENCE_THRESHOLD`，ADR-013 S1-2）。
 *
 * 2026-09-18 用户实跑裁定（取代原 P0-2「低置信一律拒名」）：
 * 「**必须是头像匹配优先，有协议的情况下以协议推断的为准**，因为头像识别有准确率的问题」。
 * 原口径下真帧置信集中在 0.58–0.73（head_big 与游戏内截图异源，pair 距离天然偏大），
 * 12 槽被整片拒名 ⇒ 首发面板几乎全空（用户反馈「首发只识别到 2 个精灵」），识别链等于失效。
 * 现口径：**低置信沿用最佳猜测作名**（roster / 场次对齐 / 面板展示都吃 `matchedName ?? bestCandidateName`），
 * `matchedName` 退化为「可信名」标记——仅在对准确性敏感的消费点（训练样本标签）使用；
 * 协议推断（ADR-014 AD-6）接入后由协议侧覆盖本猜测（优先级：协议 > 头像 > OCR）。
 * （w2 真帧到位后按实测距离分布复核本阈值与距离上界。）
 */
export const AVATAR_MATCH_MIN_CONFIDENCE = 0.75;

/** 可信名门槛对应的汉明距离上界（距离 > 该值即只作猜测名，不进 `matchedName`；0.75 ↔ 16）。 */
export const AVATAR_MATCH_MAX_DISTANCE = Math.round((1 - AVATAR_MATCH_MIN_CONFIDENCE) * 64);

/** 该置信度是否达到「可作可信名透传」门槛（P0-2；TS 降级路径 `matchAvatarTs` 门禁判定单源）。 */
export function avatarMatchTrusted(confidence: number): boolean {
  return confidence >= AVATAR_MATCH_MIN_CONFIDENCE;
}

/** pHash 粗筛后进入颜色直方图精排的候选数（W34/6F-4；对齐参考端多阶段 Top-K 思路） */
const AVATAR_COLOR_RERANK_TOP_K = 20;

/** 两级融合评分中 pHash 相似度与颜色余弦的权重（等权；embedding 级属裁决区未做） */
const AVATAR_FUSE_PHASH_WEIGHT = 0.5;
const AVATAR_FUSE_COLOR_WEIGHT = 0.5;

// ── 颜色直方图（W34/6F-4 第二级；对齐参考端 color_histogram_util.dart） ──

/** 色相直方图配置（对齐参考端 HueHistogramConfig 默认值，与 fingerprint_spec.json 一致）。 */
const HUE_BINS = 12;
const HUE_S_MIN = 0.2;
const HUE_V_MIN = 0.15;
const HUE_CENTER_RATIO = 0.7;

/** RGB → HSV（h/s/v 均归一到 [0,1]，h ∈ [0,1)）。 */
function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

/**
 * ImageData → 12-bin 色相直方图（L1 归一化，元素和为 1）。
 * 中心 0.7 裁剪（降低边框/背景污染）+ S/V 掩码（过滤低饱和低明度像素）。
 * 全灰/全暗图返回全 0 直方图（对齐参考端 computeHueHistogram）。
 */
export function hueHistogramFromImageData(data: ImageData): number[] {
  const hist = new Array<number>(HUE_BINS).fill(0);
  const cw = Math.max(1, Math.min(data.width, Math.round(data.width * HUE_CENTER_RATIO)));
  const ch = Math.max(1, Math.min(data.height, Math.round(data.height * HUE_CENTER_RATIO)));
  const x0 = Math.floor((data.width - cw) / 2);
  const y0 = Math.floor((data.height - ch) / 2);
  let count = 0;
  for (let y = y0; y < y0 + ch; y++) {
    for (let x = x0; x < x0 + cw; x++) {
      const idx = (y * data.width + x) * 4;
      const hsv = rgbToHsv(data.data[idx], data.data[idx + 1], data.data[idx + 2]);
      if (hsv.s < HUE_S_MIN || hsv.v < HUE_V_MIN) continue;
      const bin = Math.min(HUE_BINS - 1, Math.floor(hsv.h * HUE_BINS));
      hist[bin] += 1;
      count++;
    }
  }
  if (count > 0) {
    for (let i = 0; i < hist.length; i++) hist[i] /= count;
  }
  return hist;
}

/** 两直方图余弦相似度；任一为零向量 → 0（无颜色信息不参与融合，对齐参考端 histogramCosine）。 */
export function histogramCosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length && i < b.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** 裁剪区域 → 64×64 缩放 → 色相直方图（查询图侧；与 pHash 裁剪同源 regionAbsRect 矩形）。 */
function cropHueHistogram(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
): number[] {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return new Array<number>(HUE_BINS).fill(0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 64, 64);
  return hueHistogramFromImageData(ctx.getImageData(0, 0, 64, 64));
}

/**
 * 模板直方图缓存（assetPath → 直方图；null = 解码失败不重试）。
 * 按需只解码 pHash Top-K 模板（1053 张全量预热无必要），命中后跨区域/跨截图复用。
 */
const templateHistCache = new Map<string, number[] | null>();

/** 仓库根目录缓存（undefined = 未探测；null = 探测失败，颜色级永久降级为 pHash 单级）。 */
let assetsRootCache: string | null | undefined;

/** 由 default_assets_config_dir（…/assets/config）推导仓库根，用于拼接索引里的相对 assetPath。RegionCalibratorPage 圆锚模式复用（2026-10-08）。 */
export async function resolveAssetsRoot(): Promise<string | null> {
  if (assetsRootCache !== undefined) return assetsRootCache;
  try {
    const dir = await invoke<string>('default_assets_config_dir');
    assetsRootCache = dir ? dir.replace(/[\\/]assets[\\/]config[\\/?]*$/, '') : null;
  } catch {
    assetsRootCache = null;
  }
  return assetsRootCache;
}

/** 模板图（本地绝对路径）→ data URL → 64×64 画布 → 色相直方图。失败缓存 null。 */
async function templateHueHistogram(absPath: string): Promise<number[] | null> {
  const cached = templateHistCache.get(absPath);
  if (cached !== undefined) return cached;
  try {
    const dataUrl = await invoke<string>('read_image_as_data_url', { path: absPath });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('template decode failed'));
      el.src = dataUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('canvas 2d context unavailable');
    ctx.drawImage(img, 0, 0, 64, 64);
    const hist = hueHistogramFromImageData(ctx.getImageData(0, 0, 64, 64));
    templateHistCache.set(absPath, hist);
    return hist;
  } catch {
    templateHistCache.set(absPath, null);
    return null;
  }
}

/** pHash Top-K 候选（按汉明距离升序；候选空返回空数组）。 */
function topKMatches(
  targetPhash: string,
  candidates: string[],
  k: number,
): Array<{ index: number; distance: number }> {
  if (candidates.length === 0) return [];
  const scored = candidates.map((phash, index) => ({ index, distance: hammingDistance(targetPhash, phash) }));
  scored.sort((a, b) => a.distance - b.distance);
  return scored.slice(0, k);
}

// ── E-20 协议真值白名单预筛（线 B1，2026-09-18） ────────────────────────
//
// 语义逐项参照 Rust `core/battle-ai/src/image_recognition/recognition_pipeline.rs:387-463`
// （`RecognitionWhitelist` + `filter_template_pools_by_whitelist`，L1-016 同名同义）：
// - 白名单 = 本局实际上场的 `(pet_name, form)` 集合，**分区隔离**（我方 / 敌方）；
// - 某分区集合为空 ⇒ 该分区回退**全量匹配**（向后兼容）；
// - 非白名单候选**排除**（在 pHash 粗筛**之前**裁剪候选池），是排除不是降权；
// - 形态口径降级（Rust `:414-416` 注释）：某条白名单的 `form` 在该池内**无任何命中**时，
//   放行该精灵**全部形态**；有精确命中时仍严格限定该形态（空 `form` 匹配空 `form` 语义不变）。
//   修复「主形态具名」精灵（索引记 `form=""`）被精确过滤为空 → 整局静默不可识别。
//
// ⚠ **分区判据与 Rust 不同形**（§8.1-④ 裁定）：Rust 仅认 `left_|my_` / `right_|enemy_`；
// TS 侧区域 id 另含 `ally_` / `battle7_ally_`（我方）与 `enemy_` / `battle7_enemy_`（敌方），
// 若照搬 Rust 前缀集，`battle` 与 `battle_7skills` 两场景的白名单会**静默失效**（恒全量）。
// 故此处自持合并前缀集（§8.5-②：语义对齐、实现分叉，不照搬）。
// 顺序敏感：更具体的长前缀（`battle7_*`）必须先于短前缀（`ally_` / `enemy_`）判定。
const WHITELIST_PARTITION_PREFIXES: ReadonlyArray<readonly [string, 'my' | 'enemy']> = [
  ['battle7_ally_', 'my'],
  ['battle7_enemy_', 'enemy'],
  ['ally_', 'my'],
  ['enemy_', 'enemy'],
  ['left_', 'my'],
  ['right_', 'enemy'],
  ['my_', 'my'],
];

/**
 * 白名单**完整性下限**：对局每侧最多 6 槽 ⇒ 名单条目少于 6 条即视为「不完整」。
 *
 * **实机教训（2026-09-21）**：大师以下段位敌方 6 槽在协议侧不可见（CORR-RECOG-001），
 * `0x1316` 只带 1 名敌方 ⇒ 硬过滤把整侧候选池从 1053 压到 2（日志
 * `enemy_pet_avatar(enemy):1053→2`），而画面里敌方确有 6 只不同精灵
 * ⇒ 整侧识别**结构性必错**（实机：12 槽只有 1 槽对，敌方 6 槽全错）。
 * 名单不完整时退回全量匹配并显式留痕（L1-019：降级不静默），完整（≥6）时才硬过滤。
 */
export const WHITELIST_COMPLETE_MIN = 6;

/** 白名单不完整提示的去重键（按「侧 + 条目数」变化才留痕，防每轮刷屏）。 */
let lastIncompleteWhitelistKey = '';

/**
 * 区域 id → 白名单分区（`null` = 不分区 ⇒ 沿用全量匹配）。
 *
 * 输入区域定义快照、输出恒定，无副作用（L2-004 可脱离平台单测）。
 * 仅对头像区域有意义（`recognizeRegions` 的 avatar 分支调用）。
 */
export function whitelistPartitionOf(region: RegionDefinition): 'my' | 'enemy' | null {
  const id = region.id.toLowerCase();
  for (const [prefix, side] of WHITELIST_PARTITION_PREFIXES) {
    if (id.startsWith(prefix)) return side;
  }
  return null;
}

/**
 * 按分区白名单裁剪 head_big 候选池（Rust `filter_template_pools_by_whitelist` 的 TS 单池等价物）。
 * 返回**保序子集**；`allowed` 为 `null` / 空 ⇒ 原样返回入参（= 全量匹配）。
 */
function filterHeadIndexByWhitelist(headIndex: PhashEntry[], allowed: WhitelistPairs | null): PhashEntry[] {
  if (!allowed || allowed.length === 0) return headIndex;
  // 池内实际存在的 (pet_name, form) 键集合（对齐 Rust `*_keys`），用于形态口径降级判定。
  const existingKeys = new Set(headIndex.map((e) => `${e.petName}\u0000${e.form ?? ''}`));
  return headIndex.filter((e) =>
    allowed.some(
      ([an, af]) =>
        an === e.petName && (af === (e.form ?? '') || !existingKeys.has(`${an}\u0000${af}`)),
    ),
  );
}

// ── 类型判定（对齐参考端 `_determineType`） ────────────────────────────

/** 根据区域 id/名称关键词判定识别类型。 */
export function determineType(id: string, name: string): RecognitionType {
  const i = id.toLowerCase();
  const n = name.toLowerCase();
  if (i.includes('avatar') || n.includes('头像') || i.includes('head')) return 'avatar';
  if (i.includes('rank') || n.includes('排名') || i.includes('score') || n.includes('分数')) return 'number';
  return 'text';
}

// ── 区域矩形计算（对齐参考端 `toAbsoluteRect` + clamp） ───────────────

/** 将比例坐标换算为图片像素矩形，并按图片边界 clamp（对齐参考端 `_matchAvatar`/`_recognizeText`）。 */
export function regionAbsRect(
  region: RegionDefinition,
  natW: number,
  natH: number,
): { x: number; y: number; width: number; height: number } {
  const x = region.ratio.left_ratio * natW;
  const y = region.ratio.top_ratio * natH;
  const w = region.ratio.width_ratio * natW;
  const h = region.ratio.height_ratio * natH;
  const sx = clampInt(Math.round(x), 0, Math.max(0, natW - 1));
  const sy = clampInt(Math.round(y), 0, Math.max(0, natH - 1));
  const sw = clampInt(Math.round(w), 1, Math.max(1, natW - sx));
  const sh = clampInt(Math.round(h), 1, Math.max(1, natH - sy));
  return { x: sx, y: sy, width: sw, height: sh };
}

// ── 索引加载与识别主流程 ──────────────────────────────────────────────

/** 加载 head_big 兜底特征索引（Tauri `load_head_phash_index`）。 */
export async function loadHeadPhashIndex(): Promise<PhashEntry[]> {
  const raw = await invoke<string>('load_head_phash_index');
  const json = JSON.parse(raw) as { entries?: Array<{ petName: string; form?: string; assetPath: string; phash: string }> };
  return (json.entries ?? []).map((e) => ({
    petName: e.petName,
    form: e.form ?? '',
    assetPath: e.assetPath,
    phash: e.phash,
  }));
}

/** 识别参数（对齐参考端 `recognizeRegions` 入参子集；最小闭环模板库/模型恒为空）。 */
export interface RecognizeOptions {
  imageEl: HTMLImageElement;
  natW: number;
  natH: number;
  /** 截图文件路径（OCR 用）；样本来源可能为 null。 */
  screenshotPath: string | null;
  regions: RegionDefinition[];
  headIndex: PhashEntry[];
  /**
   * E-20 本局协议真值白名单（`null` / 空数组 = 全量匹配）。
   *
   * **可选且仅限注入范围 #1-3 传入**（§8.1-⑥ 裁定）：自动轮询链 / 战斗场识别链 /
   * 助手阵容链；标定页（`RegionCalibratorPage`）与扫描页（`DesktopAssistantScanPage`）
   * **不传** ⇒ 恒全量匹配（标定需全图库验证区分度；扫描页无会话边界，注入有跨局泄漏风险）。
   */
  whitelist?: { my: WhitelistPairs | null; enemy: WhitelistPairs | null };
  /**
   * 对局上下文门禁（透传引擎 `in_battle`：结算分支仅在为真时采信图标信号，防结算误判）。
   * 缺省 false；战场链（`battleFieldRecognition` / poller 对局分支）应传 true。
   */
  inBattle?: boolean;
  /** 逐区域进度回调（7B-4：管线无内建进度，封装方透传实现实时进度；可选）。 */
  onProgress?: (done: number, total: number, partial: RecognitionPreviewResult[]) => void;
}

// ── 引擎区域 id 适配（L1-012：平台差异经适配层隔离） ─────────────────────

/**
 * 桌面标定区域 id → Rust 引擎（v2）区域 id 的规范化映射。
 *
 * 引擎按 `left_` / `my_`（我方）与 `right_` / `enemy_`（敌方）前缀**分侧**并派生显示名区域 key；
 * 桌面标定档另有 `ally_*` / `enemy_*`（battle）与 `battle7_*`（battle_7skills）词汇——
 * 直接透传会让引擎既不分侧也不匹配（头像结果两侧都收不到）。故在边界规范化到引擎词汇。
 *
 * 结果侧**不按引擎 id 回传**：调用方按「本侧 ROI 顺序」取用（见 `mapEngineTeam`），
 * 因此本映射只影响引擎内部分侧，不影响原 id 的消费面。
 *
 * ✅ 符合 L1-012（适配层隔离平台词汇，不动引擎既有语义）
 */
export function engineRegionId(id: string): { engineId: string; side: 'my' | 'enemy' | null } {
  const lower = id.toLowerCase();
  if (/^left_pet_[1-6]_avatar$/.test(lower)) return { engineId: id, side: 'my' };
  if (/^right_pet_[1-6]_avatar$/.test(lower)) return { engineId: id, side: 'enemy' };
  if (lower === 'ally_pet_avatar' || lower === 'battle7_ally_pet_avatar') {
    return { engineId: 'left_pet_1_avatar', side: 'my' };
  }
  if (lower === 'enemy_pet_avatar' || lower === 'battle7_enemy_pet_avatar') {
    return { engineId: 'right_pet_1_avatar', side: 'enemy' };
  }
  return { engineId: id, side: null };
}

/** 裁剪区域为 RGBA8888 字节（引擎入参；与 `regionAbsRect` 同源矩形，全分辨率不缩放）。 */
export function cropRegionRgbaBytes(
  img: HTMLImageElement,
  rect: { x: number; y: number; width: number; height: number },
): Uint8Array | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = rect.width;
  canvas.height = rect.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
  const data = ctx.getImageData(0, 0, rect.width, rect.height).data;
  return new Uint8Array(data.buffer.slice(0));
}

/**
 * 引擎命中池 → 预览结果字段（**单点映射**，禁止各消费方各自推断阈值语义）。
 *
 * `matched_pool` 由引擎给出（masked ≥0.85 / same_source ≥0.90 才算可信命中），
 * 桌面侧不再复刻阈值（L1-016）；`success` 沿用参考端语义 = 「可信命中」。
 */
function petToPreviewResult(
  pet: RustRecognizedPet,
  region: RegionDefinition,
): RecognitionPreviewResult {
  const guess = pet.form_name ? `${pet.pet_name}（${pet.form_name}）` : pet.pet_name;
  const trusted = pet.matched_pool === 'masked' || pet.matched_pool === 'same_source';
  const confidenceSource: AvatarConfidenceSource =
    pet.matched_pool === 'none' ? 'none' : pet.matched_pool === 'head_big' ? 'headBig' : 'template';
  const base: RecognitionPreviewResult = {
    regionId: region.id,
    regionName: region.name,
    type: 'avatar',
    confidence: pet.confidence,
    success: trusted,
    suggestions: [],
    confidenceSource,
    bestCandidateName: guess || undefined,
    errorMessage: trusted
      ? `${matchedPoolLabel(pet.matched_pool)}匹配 ${guess}（conf=${pet.confidence.toFixed(3)}）`
      : `低置信猜测（conf=${pet.confidence.toFixed(3)}）：${guess || '(无候选)'}`,
  };
  if (!trusted) return base;
  return {
    ...base,
    matchedName: pet.pet_name,
    // 形态名单独透传（与 Android resolveFormId(petName, formName) 同语义入参）
    matchedForm: pet.form_name ?? '',
  };
}

/** 命中池中文标签（诊断文案）。 */
function matchedPoolLabel(pool: RustRecognizedPet['matched_pool']): string {
  switch (pool) {
    case 'masked':
      return '掩码模板';
    case 'same_source':
      return '同源模板';
    case 'head_big':
      return '兜底';
    default:
      return '无';
  }
}

/**
 * 按「本侧 ROI 顺序」把引擎结果映射回原始区域 id。
 *
 * 引擎按 ROI 传入顺序推入 `my_team` / `enemy_team`，故同侧下标一一对应；
 * 数量不符时（段位门控跳过敌方 / 像素缺失）**逐项显式留痕**并按最短对齐，
 * 余下区域产出 error 结果（不静默错位——错位会把 A 槽的名字贴到 B 槽）。
 */
function mapEngineTeam(
  pets: RustRecognizedPet[],
  regions: RegionDefinition[],
  tier: string,
): RecognitionPreviewResult[] {
  const out: RecognitionPreviewResult[] = [];
  const n = Math.min(pets.length, regions.length);
  for (let i = 0; i < n; i += 1) {
    out.push(petToPreviewResult(pets[i], regions[i]));
  }
  if (pets.length !== regions.length) {
    const skipped = regions.slice(n);
    const why =
      tier === 'master_below'
        ? '大师以下敌方不可见（段位门控跳过，CORR-RECOG-001）'
        : `引擎返回 ${pets.length} 条 vs 传入 ${regions.length} 区域（像素缺失 / 门控跳过）`;
    for (const region of skipped) {
      out.push({
        regionId: region.id,
        regionName: region.name,
        type: 'avatar',
        confidence: 0,
        success: false,
        errorMessage: why,
        suggestions: [],
        confidenceSource: 'none',
      });
    }
    diagLog('recognition', `引擎结果数量不符：${why}`);
  }
  return out;
}


/**
 * 对指定区域列表执行识别预览。
 *
 * **主路径 = Rust 引擎**（`recognizeRegionsViaEngine`：头像匹配走 battle-ai 掩码管线，
 * 与 Android 生产同实现）；引擎不可用（非 Tauri 上下文 / 模板缺失）时降级
 * `recognizeRegionsLocal`（TS pHash+颜色，登记为临时债）。
 *
 * - avatar：裁剪区域 → Rust 掩码匹配（可信命中写 `matchedName`；否则 `bestCandidateName` 兜底名）
 * - number/text：OCR（python/native），合并文字（两条路径一致）
 * - 捕获异常 → 单区域 error 结果（不中断整体）
 */
export async function recognizeRegions(opts: RecognizeOptions): Promise<RecognitionPreviewResult[]> {
  const engine = await ensureRecognitionEngine();
  if (engine) {
    try {
      return await recognizeRegionsViaEngine(opts);
    } catch (e) {
      noteEngineDegrade(`引擎调用失败：${String(e)}`);
      return recognizeRegionsLocal(opts);
    }
  }
  noteEngineDegrade('引擎未就绪（非 Tauri 上下文 / 模板资产缺失）');
  return recognizeRegionsLocal(opts);
}

/**
 * 白名单解析（**单点**，两条识别路径共用）：分区 + 完整性门禁。
 *
 * E-20 语义（含 2026-09-21 实机教训）：白名单 = 本局实际上场的 `(pet_name, form)` 集合，
 * 按区域 id 前缀分侧；某侧名单条目 < `WHITELIST_COMPLETE_MIN`（协议侧本就看不全，
 * CORR-RECOG-001）⇒ **不作硬过滤**（退回全量匹配），并显式留痕（L1-019：降级不静默）。
 */
function gateSideWhitelist(side: 'my' | 'enemy', raw: WhitelistPairs | null): WhitelistPairs | null {
  if (!raw || raw.length === 0) return null;
  if (raw.length >= WHITELIST_COMPLETE_MIN) return raw;
  const key = `${side}:${raw.length}`;
  if (key !== lastIncompleteWhitelistKey) {
    lastIncompleteWhitelistKey = key;
    diagLog(
      'recognition',
      `E-20 白名单不完整（${side} n=${raw.length} < ${WHITELIST_COMPLETE_MIN}）⇒ 本侧退回全量匹配（不硬过滤；原因见 CORR-RECOG-001 大师以下敌方不可见）`,
    );
  }
  return null;
}

/** 逐区域解析（TS 降级路径用；分区判据 = `whitelistPartitionOf`）。 */
function resolveSideWhitelist(
  opts: RecognizeOptions,
  region: RegionDefinition,
): WhitelistPairs | null {
  const wl = opts.whitelist;
  if (!wl) return null;
  const side = whitelistPartitionOf(region);
  if (!side) return null;
  return gateSideWhitelist(side, side === 'my' ? (wl.my ?? null) : (wl.enemy ?? null));
}

/** 引擎路径用：按 ROI 实际出现的侧别解析（未出现的侧不传，避免无谓收窄）。 */
function resolveWhitelistForEngine(
  opts: RecognizeOptions,
  sides: ReadonlySet<'my' | 'enemy'>,
): { my: WhitelistPairs | null; enemy: WhitelistPairs | null } {
  const wl = opts.whitelist;
  const out: { my: WhitelistPairs | null; enemy: WhitelistPairs | null } = { my: null, enemy: null };
  if (!wl) return out;
  if (sides.has('my')) out.my = gateSideWhitelist('my', wl.my ?? null);
  if (sides.has('enemy')) out.enemy = gateSideWhitelist('enemy', wl.enemy ?? null);
  return out;
}

/**
 * Rust 引擎识别路径（主路径）。
 *
 * 流程：逐区域裁剪 / OCR（文本区域）→ 一次引擎调用（整队）→ 按侧顺序映射回区域结果。
 * 头像区域的引擎 id 经 [`engineRegionId`] 规范化（桌面 battle 档 `ally_*` / `battle7_*` 词汇）。
 */
async function recognizeRegionsViaEngine(
  opts: RecognizeOptions,
): Promise<RecognitionPreviewResult[]> {
  const results: RecognitionPreviewResult[] = [];
  const rois: EngineRoiInput[] = [];
  /** 引擎 id → 该 id 下的原始区域列表（同侧顺序即为引擎返回顺序）。 */
  const avatarRois: Array<{ region: RegionDefinition; side: 'my' | 'enemy' | null }> = [];
  const whitelistNotes: string[] = [];

  // 1) 逐区域准备：avatar 裁像素；text/number 走 OCR（结果与 TS 路径同源）。
  for (const region of opts.regions) {
    const type = determineType(region.id, region.name);
    const rect = regionAbsRect(region, opts.natW, opts.natH);
    if (type === 'avatar') {
      const rgba = cropRegionRgbaBytes(opts.imageEl, rect);
      const { engineId, side } = engineRegionId(region.id);
      if (!rgba) {
        results.push({
          regionId: region.id,
          regionName: region.name,
          type: 'avatar',
          confidence: 0,
          success: false,
          errorMessage: '头像区域裁剪失败（尺寸为 0）',
          suggestions: [],
          confidenceSource: 'none',
        });
        continue;
      }
      rois.push({
        id: engineId,
        width: rect.width,
        height: rect.height,
        screenX: rect.x,
        screenY: rect.y,
        rgba,
      });
      avatarRois.push({ region, side });
      continue;
    }
    try {
      results.push(await recognizeText(opts, region, type));
    } catch (e) {
      results.push({
        regionId: region.id,
        regionName: region.name,
        type,
        confidence: 0,
        success: false,
        errorMessage: `识别异常: ${String(e)}`,
        suggestions: [],
        confidenceSource: 'none',
      });
    }
    opts.onProgress?.(results.length, opts.regions.length, [...results]);
  }

  // 2) 一次引擎调用（白名单两侧一次性传入；完整性门禁按侧别在解析时完成）。
  const sides = new Set<'my' | 'enemy'>();
  for (const r of avatarRois) if (r.side) sides.add(r.side);
  const wl = resolveWhitelistForEngine(opts, sides);
  const rawMy = opts.whitelist?.my?.length ?? 0;
  const rawEnemy = opts.whitelist?.enemy?.length ?? 0;
  if (rawMy > 0 || rawEnemy > 0) {
    whitelistNotes.push(
      `我方=${wl.my?.length ?? 0}(原始${rawMy}) 敌方=${wl.enemy?.length ?? 0}(原始${rawEnemy})`,
    );
  }
  const engineResult = await recognizeLineupWithEngine({
    ocrText: '',
    rois,
    myPairs: wl.my,
    enemyPairs: wl.enemy,
    inBattle: opts.inBattle === true,
  });

  // 3) 映射回原始区域 id（按侧顺序配对；数量不符逐项留痕，见 mapEngineTeam）。
  const myAvatarRegions = avatarRois.filter((r) => r.side === 'my').map((r) => r.region);
  const enemyAvatarRegions = avatarRois.filter((r) => r.side === 'enemy').map((r) => r.region);
  const others = avatarRois.filter((r) => r.side === null).map((r) => r.region);
  const mapped = [
    ...mapEngineTeam(engineResult.my_team ?? [], myAvatarRegions, engineResult.tier),
    ...mapEngineTeam(engineResult.enemy_team ?? [], enemyAvatarRegions, engineResult.tier),
  ];
  // 无侧别归属的头像区域（不属引擎词汇）：显式失败结果（不静默丢弃）。
  for (const region of others) {
    mapped.push({
      regionId: region.id,
      regionName: region.name,
      type: 'avatar',
      confidence: 0,
      success: false,
      errorMessage: `区域 id「${region.id}」无侧别归属（引擎词汇未覆盖），未参与匹配`,
      suggestions: [],
      confidenceSource: 'none',
    });
  }
  results.push(...mapped);
  opts.onProgress?.(results.length, opts.regions.length, [...results]);

  if (whitelistNotes.length > 0) {
    diagLog(
      'recognition',
      `引擎识别：场景=${engineResult.scene_type} 段位=${engineResult.tier} 我方命中=${engineResult.my_team.length}/${myAvatarRegions.length} 敌方命中=${engineResult.enemy_team.length}/${enemyAvatarRegions.length} 白名单[${whitelistNotes.join(' ')}]`,
    );
  }
  // 保留输入顺序（消费方多按 id 查找，此处仅维持与入参一致的可读性）。
  const byId = new Map(results.map((r) => [r.regionId, r]));
  return opts.regions.map((r) => byId.get(r.id)).filter((r): r is RecognitionPreviewResult => !!r);
}

/**
 * TS 本地识别路径（**降级**：引擎不可用时）。
 *
 * 与切换前行为逐字一致（pHash 两级 + 颜色直方图融合 + 兜底名透传），
 * 保持可回退性；登记为临时债，触发条件见 `docs/数据债台账.md` DBT-RECOG-001。
 */
async function recognizeRegionsLocal(
  opts: RecognizeOptions,
): Promise<RecognitionPreviewResult[]> {
  const results: RecognitionPreviewResult[] = [];
  /** E-20 预筛埋点（仅在确有裁剪时输出一行，避免逐区域刷屏）。 */
  const whitelistNotes: string[] = [];
  for (const region of opts.regions) {
    const type = determineType(region.id, region.name);
    try {
      switch (type) {
        case 'avatar': {
          // E-20：按本局协议真值白名单**分区预筛**候选池（空 = 全量匹配）。裁剪在 pHash 粗筛
          // 之前，且以**同一数组**作为 opts.headIndex 传入 matchAvatarTs ⇒ topKMatches 返回的
          // index 与 headIndex 下标保持同源（避免下标错位）。
          const allowed = resolveSideWhitelist(opts, region);
          const headIndex = filterHeadIndexByWhitelist(opts.headIndex, allowed);
          if (headIndex.length !== opts.headIndex.length) {
            whitelistNotes.push(
              `${region.id}(${whitelistPartitionOf(region)}):${opts.headIndex.length}→${headIndex.length}`,
            );
          }
          // eslint-disable-next-line no-await-in-loop
          results.push(await matchAvatarTs({ ...opts, headIndex }, region));
          break;
        }
        case 'number':
        case 'text':
          results.push(await recognizeText(opts, region, type));
          break;
      }
    } catch (e) {
      results.push({
        regionId: region.id,
        regionName: region.name,
        type,
        confidence: 0,
        success: false,
        errorMessage: `识别异常: ${String(e)}`,
        suggestions: [],
        confidenceSource: 'none',
      });
    }
    opts.onProgress?.(results.length, opts.regions.length, [...results]);
  }
  if (whitelistNotes.length > 0) {
    diagLog('recognition', `E-20 白名单预筛${whitelistNotes.join(' ')}（裁剪后为 0 = 本局该侧无候选，非全量）`);
  }
  return results;
}

/**
 * 头像匹配（**TS 降级路径** · 引擎不可用时生效；W34/6F-4 两级）：
 * - Stage 1：pHash 全量粗筛（索引预计算哈希，零解码）→ Top-K
 * - Stage 2：颜色直方图精排（Top-K 模板图按需解码 + 余弦融合重排；模板图不可用
 *   或查询图无颜色信息时自动降级回 pHash 单级，行为与升级前一致）
 * - 兜底语义：success=false 恒不成立「命中」；**可信度门禁**（P0-2）下低置信
 *   （< AVATAR_MATCH_MIN_CONFIDENCE）最佳猜测**仍作名透传**（写 `bestCandidateName`，下游
 *   `matchedName ?? bestCandidateName` 取真值），但不写 `matchedName` / `matchedForm`
 *   ——该门禁语义已于 2026-09-18 用户实跑裁定后变更，详见 AVATAR_MATCH_MIN_CONFIDENCE 注释
 *   （head_big 与游戏内截图异源，置信度不虚标；embedding 级属裁决区未做）
 * - E-20：`opts.headIndex` 由调用方（`recognizeRegionsLocal`）**已按白名单分区裁剪**；
 *   本函数不自持分区参数，`topKMatches` 下标与传入口径同源（详见 `filterHeadIndexByWhitelist`）。
 *
 * ⚠ **V42o 后本函数不在主路径**：主路径 = Rust 掩码管线（`recognizeRegionsViaEngine`）。
 * 保留原因：非 Tauri 上下文（浏览器冒烟 / 独立标定页）与引擎资产缺失时的可回退性，
 * 登记为临时债 `DBT-RECOG-001`（移除触发条件见台账）。
 */
async function matchAvatarTs(opts: RecognizeOptions, region: RegionDefinition): Promise<RecognitionPreviewResult> {
  const rect = regionAbsRect(region, opts.natW, opts.natH);
  const phash = computePhashFromImage(opts.imageEl, rect.x, rect.y, rect.width, rect.height);
  const top = topKMatches(phash, opts.headIndex.map((e) => e.phash), AVATAR_COLOR_RERANK_TOP_K);

  if (top.length === 0 || opts.headIndex.length === 0) {
    return {
      regionId: region.id,
      regionName: region.name,
      type: 'avatar',
      confidence: 0,
      success: false,
      errorMessage: '无 head_big 特征索引可匹配',
      bestCandidateName: undefined,
      suggestions: [],
      confidenceSource: 'none',
    };
  }

  // Stage 2：颜色直方图融合重排（best-effort，任一环节不可用即保持 pHash 序）
  let bestIndex = top[0].index;
  let bestDistance = top[0].distance;
  let bestScore = -1;
  const queryHist = cropHueHistogram(opts.imageEl, rect.x, rect.y, rect.width, rect.height);
  if (queryHist.some((v) => v > 0)) {
    const root = await resolveAssetsRoot();
    if (root) {
      for (const t of top) {
        const entry = opts.headIndex[t.index];
        // eslint-disable-next-line no-await-in-loop
        const hist = await templateHueHistogram(`${root}${root.endsWith('/') || root.endsWith('\\') ? '' : '/'}${entry.assetPath}`);
        if (!hist) continue;
        const score =
          AVATAR_FUSE_PHASH_WEIGHT * distanceToConfidence(t.distance) +
          AVATAR_FUSE_COLOR_WEIGHT * histogramCosine(queryHist, hist);
        if (score > bestScore) {
          bestScore = score;
          bestIndex = t.index;
          bestDistance = t.distance;
        }
      }
    }
  }

  const hit = opts.headIndex[bestIndex];
  const confidence = distanceToConfidence(bestDistance);
  const guess = hit.form ? `${hit.petName}（${hit.form}）` : hit.petName;
  // 兜底来源：返回最佳猜测但 success=false（对齐 Flutter head_big 兜底语义）
  const base: RecognitionPreviewResult = {
    regionId: region.id,
    regionName: region.name,
    type: 'avatar',
    confidence,
    success: false,
    suggestions: top.slice(0, 5).map((t) => opts.headIndex[t.index].petName),
    confidenceSource: 'headBig',
  };
  // 2026-09-18 用户实跑裁定：低置信猜测**仍作名透传**——写 `bestCandidateName`（下游
  // `matchedName ?? bestCandidateName` 取真值：roster、场次对齐、面板展示），但**不写** `matchedName`
  // / `matchedForm`：前者退化为「可信名」标记（仅供对准确性敏感的消费点，如样本标签），
  // 后者需高置信才透传（形态名错配代价高于名字）。协议推断（ADR-014 AD-6）接入后由协议侧覆盖。
  if (!avatarMatchTrusted(confidence)) {
    return {
      ...base,
      bestCandidateName: guess,
      errorMessage: `低置信猜测（距离 ${bestDistance}，置信 ${confidence.toFixed(2)} < ${AVATAR_MATCH_MIN_CONFIDENCE}）：${guess}`,
    };
  }
  return {
    ...base,
    matchedName: hit.petName,
    errorMessage: `pHash+颜色两级兜底匹配 ${guess}（距离 ${bestDistance}）`,
    bestCandidateName: guess,
    // 8B-2 form 级反查：形态名单独透传（Android resolveFormId(petName, formName) 同语义入参）
    matchedForm: hit.form ?? '',
  };
}

/** 文字/数字区域 OCR（pytesseract）。 */
async function recognizeText(
  opts: RecognizeOptions,
  region: RegionDefinition,
  type: 'number' | 'text',
): Promise<RecognitionPreviewResult> {
  const base = {
    regionId: region.id,
    regionName: region.name,
    type,
    suggestions: [] as string[],
    confidenceSource: 'none' as AvatarConfidenceSource,
  };

  if (!opts.screenshotPath) {
    return {
      ...base,
      confidence: 0,
      success: false,
      errorMessage: '当前来源无文件路径（样本），请用截图或手动选图以启用 OCR',
    };
  }

  const rect = regionAbsRect(region, opts.natW, opts.natH);
  let raw: string;
  try {
    raw = await invoke<string>('ocr_region', {
      path: opts.screenshotPath,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
  } catch (e) {
    return { ...base, confidence: 0, success: false, errorMessage: `OCR 调用失败: ${String(e)}` };
  }

  const text = parseOcrText(raw);
  if (!text) {
    return { ...base, confidence: 0, success: false, errorMessage: '未识别到文字' };
  }
  return { ...base, recognizedText: text, confidence: 1.0, success: true };
}

/** 解析 windows_ocr.py 输出 JSON，合并所有 blocks 文字（合并后统一降噪）。 */
export function parseOcrText(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { blocks?: Array<{ text: string }>; count?: number };
    const blocks = parsed.blocks ?? [];
    if (blocks.length === 0) return '';
    return stripOcrNoise(blocks.map((b) => (b.text ?? '').trim()).filter(Boolean).join(' '));
  } catch {
    // 非 JSON（异常输出）→ 视为识别失败
    return '';
  }
}

/**
 * OCR 文本降噪（2026-09-21 用户口径「精灵名称就是纯文本」）。
 *
 * 起因：精灵名所在标定区域**宽度固定**（名称长度不一，用户无法按名字调区域宽度），OCR 会把
 * 名字后面的**性别小图标**（♀ / ♂ 一类图形符号）一并读进来，面板上就出现「XXX♀」这种尾巴。
 * 图标属图形符号，不属名字 —— 一律剔除。玩家名/横幅文本同经此函数，剔除同样安全。
 *
 * 保留：CJK（含扩展）、拉丁字母数字、常见标点（含**全角括号**——形态名「（杏黄百合）」是
 * 名字的一部分，必须保留）、以及空格；剔除：emoji（``Extended_Pictographic``）、男女符号等
 * 杂项图形（U+2190–U+2BFF 区段）、变体选择符/零宽连接符等不可见控制字符。
 */
const OCR_NOISE_RE =
  /[\u200B-\u200F\u2028-\u202E\u2060-\u206F\u2190-\u2BFF\uFE00-\uFE0F\uFEFF]|\p{Extended_Pictographic}/gu;

export function stripOcrNoise(text: string): string {
  return text.replace(OCR_NOISE_RE, '').replace(/\s+/g, ' ').trim();
}
