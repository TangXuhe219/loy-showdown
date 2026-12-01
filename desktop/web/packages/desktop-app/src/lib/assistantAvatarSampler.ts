/**
 * 小头像样本采集（M1 · 2026-09-23）——识别域训练闭环的**客户端侧**实现。
 *
 * 设计基线：`docs/识别域_小头像训练闭环设计_20260923.md`
 * - §3.1 标签分级：**L0（仅协议显示名，可被玩家改）一律不入集**；L1 弱标签只作阈值校准；
 *   **L2 = confId 反查名/形态（不可伪造）**；**L3 = 人工确认/修正（最高可信）**。
 * - §3.2 上传内容：12 槽头像裁剪（PNG 无损）+ 元数据（槽位/侧别/标签等级/名/形态/confId/分辨率/DPI/置信度）。
 * - §3.2 隐私闸门：沿用既有样本管道开关（本地 × 远端 × 对局中抑制），**默认关闭**。
 *
 * 另按用户 2026-09-23 追加口径：「每个新的标定规格**每个场景至少保留一张完整图**，用来修正标定」——
 * 本模块负责判定（`needCalibrationFrame`）与标记（`calibrationFrame: true`）；整帧本身由既有
 * 纠正帧 relay 上传（同一张截图，不额外抓帧）。
 *
 * 纪律：本模块**只产出样本**，绝不回写名单/形态/血量/回合等任何真值面（设计文档 §6）。
 */
import {
  diagLog,
  isSampleContributionEnabled,
  isSamplePushEnabled,
  isVisionCaptureEnabled,
} from './assistantCapture';

/** 单槽头像样本（元数据 + PNG base64；图像以裁剪后的实际像素为准）。 */
export interface AvatarPatch {
  /** 槽位（1..6）。 */
  slot: number;
  side: 'my' | 'enemy';
  /** 标签等级：L1 弱 / L2 confId / L3 人工（L0 不会出现在这里——调用方已过滤）。 */
  labelLevel: 'L1' | 'L2' | 'L3';
  /** 标签精灵名（L2/L3 视为可用；L1 仅作弱标签桶）。 */
  labelName: string;
  /** 标签形态名（空 = 该形态无名）。 */
  labelForm: string;
  /** confId（0x132c；L2 标签的来源，缺省 = 无）。 */
  confId?: number;
  /** 识别侧置信度（阈值校准用；缺省 = 无）。 */
  matchedConfidence?: number;
  /** 裁剪 PNG（base64，无 data URL 前缀）。 */
  pngB64: string;
  cropW: number;
  cropH: number;
}

/** 标定帧登记键（档位 × DPI × 场景；localStorage 持久化——"每档每场景至少一张完整图"）。 */
const CALIB_KEY = 'loyshowdown_desktop_assistant.calibFramesUploaded';

function calibKeyOf(natW: number, natH: number, dpi: number, scene: string): string {
  return `${natW}x${natH}@${dpi.toFixed(2)}/${scene}`;
}

function readCalibSet(): Set<string> {
  try {
    const raw = localStorage.getItem(CALIB_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

/** 该「分辨率档 × DPI × 场景」是否还需要一张完整图（用于修正标定）。 */
export function needCalibrationFrame(natW: number, natH: number, dpi: number, scene: string): boolean {
  return !readCalibSet().has(calibKeyOf(natW, natH, dpi, scene));
}

/** 标记该组合已上传过标定帧（幂等；写失败仅影响去重，不影响上传）。 */
export function markCalibrationFrameUploaded(
  natW: number,
  natH: number,
  dpi: number,
  scene: string,
): void {
  try {
    const set = readCalibSet();
    set.add(calibKeyOf(natW, natH, dpi, scene));
    localStorage.setItem(CALIB_KEY, JSON.stringify([...set]));
  } catch {
    /* 存储不可用：下次仍会判定需要（多发一张无害） */
  }
}

/** 样本上传门禁是否开启（与既有管道同口径：本地开关 或 远端推送开关；ADR-437 画面识别为总闸）。 */
export function avatarSamplingEnabled(): boolean {
  return isVisionCaptureEnabled() && (isSampleContributionEnabled() || isSamplePushEnabled());
}

/**
 * 把整帧按区域定义裁剪出 12 槽头像（PNG base64）。
 *
 * @param imageEl 已解码的整帧（与 `regions` 同一坐标系：自然像素）
 * @param regions 区域定义（`left_pet_{1..6}_avatar` / `right_pet_{1..6}_avatar`）
 * @param labels  每槽标签（调用方按 §3.1 分级后给出；L0 已剔除）
 */
export async function collectAvatarPatches(
  imageEl: HTMLImageElement,
  natW: number,
  natH: number,
  regions: Array<{
    id: string;
    ratio: { top_ratio: number; left_ratio: number; width_ratio: number; height_ratio: number };
  }>,
  labels: Array<{
    side: 'my' | 'enemy';
    slot: number;
    labelLevel: 'L1' | 'L2' | 'L3';
    labelName: string;
    labelForm?: string;
    confId?: number;
    matchedConfidence?: number;
  }>,
): Promise<AvatarPatch[]> {
  const need = labels.filter((l) => l.labelName.trim().length > 0);
  if (need.length === 0) return [];
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  const out: AvatarPatch[] = [];
  for (const l of need) {
    const regionId = `${l.side === 'my' ? 'left' : 'right'}_pet_${l.slot}_avatar`;
    const region = regions.find((r) => r.id === regionId);
    if (!region) continue;
    // 比例 → 自然像素（与识别链 regionAbsRect 同式；越界钳制）
    const x = Math.max(0, Math.round(region.ratio.left_ratio * natW));
    const y = Math.max(0, Math.round(region.ratio.top_ratio * natH));
    const w = Math.min(natW - x, Math.round(region.ratio.width_ratio * natW));
    const h = Math.min(natH - y, Math.round(region.ratio.height_ratio * natH));
    if (w < 16 || h < 16) continue; // 过小不入集（设计 §3.2：不足则丢弃不放大）
    canvas.width = w;
    canvas.height = h;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(imageEl, x, y, w, h, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/png');
    const pngB64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (!pngB64) continue;
    out.push({
      slot: l.slot,
      side: l.side,
      labelLevel: l.labelLevel,
      labelName: l.labelName.trim(),
      labelForm: (l.labelForm ?? '').trim(),
      ...(l.confId !== undefined ? { confId: l.confId } : {}),
      ...(l.matchedConfidence !== undefined ? { matchedConfidence: l.matchedConfidence } : {}),
      pngB64,
      cropW: w,
      cropH: h,
    });
  }
  diagLog(
    'sample',
    `头像样本裁剪：${out.length}/${need.length} 槽（L2/L3=${out.filter((p) => p.labelLevel !== 'L1').length}，L1=${out.filter((p) => p.labelLevel === 'L1').length}）`,
  );
  return out;
}

/** 首发 12 槽裁剪（无标签；供 Windows avatar_truth exact_set 使用）。 */
export interface StarterCropPatch {
  side: 'my' | 'enemy';
  starterSlot: number;
  regionId: string;
  pngB64: string;
  width: number;
  height: number;
  /** 边缘密度（0~1）：用于拒绝转场/纯色帧，避免把未加载画面当首发真值。 */
  edgeRatio: number;
}

function edgeRatioOf(ctx: CanvasRenderingContext2D, w: number, h: number): number {
  try {
    const px = ctx.getImageData(0, 0, w, h).data;
    let n = 0;
    let edge = 0;
    for (let y = 0; y < h - 1; y += 2) {
      for (let x = 0; x < w - 1; x += 2) {
        const i = (y * w + x) * 4;
        const j = (y * w + x + 1) * 4;
        const k = ((y + 1) * w + x) * 4;
        const lum = (p: number): number => (px[p] * 299 + px[p + 1] * 587 + px[p + 2] * 114) / 1000;
        const l0 = lum(i);
        n += 1;
        if (Math.abs(l0 - lum(j)) > 12 || Math.abs(l0 - lum(k)) > 12) edge += 1;
      }
    }
    return n > 0 ? edge / n : 0;
  } catch {
    return 0;
  }
}

/**
 * 裁首发 12 槽头像（PNG），并计算边缘密度。
 *
 * 与 [collectAvatarPatches] 的差异：本函数**不要求 labelName**，因为 exact_set 的
 * 单图身份在结算 roster 到达前不可知；调用方按 (side, starter_slot) 保存，结算后再
 * 用 match.json 的 roster 做集合级约束。
 */
export async function collectStarterCrops(
  imageEl: HTMLImageElement,
  natW: number,
  natH: number,
  regions: Array<{
    id: string;
    ratio: { top_ratio: number; left_ratio: number; width_ratio: number; height_ratio: number };
  }>,
): Promise<StarterCropPatch[]> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  const out: StarterCropPatch[] = [];
  for (const side of ['my', 'enemy'] as const) {
    for (let slot = 1; slot <= 6; slot += 1) {
      const regionId = `${side === 'my' ? 'left' : 'right'}_pet_${slot}_avatar`;
      const region = regions.find((r) => r.id === regionId);
      if (!region) continue;
      const x = Math.max(0, Math.round(region.ratio.left_ratio * natW));
      const y = Math.max(0, Math.round(region.ratio.top_ratio * natH));
      const w = Math.min(natW - x, Math.round(region.ratio.width_ratio * natW));
      const h = Math.min(natH - y, Math.round(region.ratio.height_ratio * natH));
      if (w < 16 || h < 16) continue;
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(imageEl, x, y, w, h, 0, 0, w, h);
      const edgeRatio = edgeRatioOf(ctx, w, h);
      const dataUrl = canvas.toDataURL('image/png');
      const pngB64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      if (!pngB64) continue;
      out.push({ side, starterSlot: slot, regionId, pngB64, width: w, height: h, edgeRatio });
    }
  }
  diagLog(
    'truth',
    `首发裁剪 ${out.length}/12（edge=${out.map((c) => c.edgeRatio.toFixed(2)).join(',')}）`,
  );
  return out;
}

/** 供上传载荷用的元数据 JSON（拼进既有样本管道的 `metaJson`；不改后端 schema）。 */
export function buildAvatarMetaJson(
  patches: AvatarPatch[],
  extra: { scene: string; dpiScale: number; resolution: string; calibrationFrame: boolean },
): string {
  return JSON.stringify({
    kind: 'avatar_patches_v1',
    scene: extra.scene,
    dpiScale: extra.dpiScale,
    resolution: extra.resolution,
    /** true = 本次整帧按「新标定规格」保留（用于修正标定；每档每场景至少一张）。 */
    calibrationFrame: extra.calibrationFrame,
    patches: patches,
  });
}
