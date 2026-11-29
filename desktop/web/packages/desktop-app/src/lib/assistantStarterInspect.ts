/**
 * 悬浮助手 · 首发界面弹窗读取（批 11 第一阶段 2026-09-22：点击取证 + Esc；ADR-086 B2
 * 2026-10-05：长按弹窗识别闭环，兑现本文件原 `[PENDING·批11-第二阶段]` 挂账）。
 *
 * 完整链路（ADR-086 §二实测参数 + AD-2/AD-5/AD-7）：
 *   长按槽位（SendInput 按住 800ms，游戏阈值 ≈0.5s）→ 等弹窗 → 弹窗在场检测（奶白头部
 *   均亮度）→ 逐格滚动（每格后分隔线锚定分带 + 右侧条带暖色徽标分类出技能带，凑满 4 个
 *   即停；到底无进展则回滚步进——滚轮格数零契约依赖，全部靠帧证据收敛）→ 逐技能带名行
 *   OCR（行位不硬编码——行距随特性描述长短浮动，用户口径）→ 技能名入 starterPopupSkills
 *   存储（引擎播种以真值覆盖我方槽）→ Esc 关弹窗（失败回落点弹窗外空白）→ 下一槽。
 *
 * 性能契约：首发倒计时 27s 是硬上限（ADR-086 §六）——滚动分析一律在服务端裁剪小图上做
 * （capture_window_regions 一次出列表/头部两裁剪，read_image_as_data_url 回读，免每轮
 * 全帧 4MB data URL IPC）；单槽耗时 diagLog 留痕供 B4 实测校准。
 *
 * 触发：①浮窗面板按钮（EV_LINEUP_INSPECT_CONFIGS，取证/手动补读，保留 dry_run）；
 * ②首发面板弹出后自动接管（AD-5：开始/完成 showBriefNote 提示，禁止点「确认首发」，
 * 完成后给玩家留选首发时间；范围 = 设置项 readStarterInspectScope 两档）。
 *
 * 敌方槽不读（AD-6，用户 2026-10-05 拍板：敌方长按不生效）。
 *
 * 跨窗协作：入口在浮窗（LineupPanel 按钮 emit），执行在主窗（点击/截图/OCR 均主窗能力）。
 * 安全边界：只操作用户自己的游戏客户端；置前失败即中止整链；逐槽失败不阻断（如实带 error）。
 * 非安全说明：点击抖动用 Math.random 为**模拟人手**（±5px，非加密用途）。
 *
 * 合规：✅ 符合 L1-012（跨窗走 Tauri 事件契约）、L1-019（失败如实不静默）、L2-008（单文件专注）、
 * L2-011（几何/OCR/裁剪复用既有命令单点）。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  captureTargetWindow,
  diagLog,
  getTargetProcessName,
  isTauri,
  type StarterInspectScope,
} from './assistantCapture';
import { showBriefNote } from './assistantOverlayBridge';
import { decodeImage, loadCaptureRegions } from './assistantLineupFlow';
import { setStarterPopupSkillNames } from './starterPopupSkills';

/** 事件名（overlay → 主窗；字面值即契约，两端同源引用本常量导出）。 */
export const EV_LINEUP_INSPECT_CONFIGS = 'loy:overlay:lineup-inspect-configs';

/** 长按按住时长（ms）。游戏阈值 ≈0.5s（录屏两次实测 0.53/0.60s），800ms 留余量（ADR-086 §二）。 */
const LONG_PRESS_MS = 800;
/** 长按后等待弹窗弹出稳定的时长（ms；弹窗动画 <600ms）。 */
const POPUP_SETTLE_MS = 850;
/** 每格滚轮后等待列表滚动稳定（ms）。 */
const SCROLL_SETTLE_MS = 230;
/** 关弹窗后的等待（ms；防下一槽长按被关闭动画吞掉）。 */
const POPUP_CLOSE_MS = 320;
/** 到底判定：连续 N 轮滚动后列表分隔结构不变（滚轮格数零契约，靠帧证据收敛）。 */
const BOTTOM_STABLE_ROUNDS = 2;
/** 向下/向上滚动轮数上限（防呆）。 */
const MAX_SCROLL_DOWN = 8;
const MAX_SCROLL_UP = 4;
/** 弹窗在场阈值：奶白头部区均亮度下限（实测奶白 ≈230，首发背景 ≈90~150）。 */
const HEADER_CREAM_AVG_MIN = 180;
/** 长按落点的比例抖动（≈±4px@1440p，模拟人手）。 */
const PRESS_JITTER_RATIO = 0.0028;
/** 完整分隔带的高度范围（占帧高比例；实测技能带 100~160px@4K → 0.046~0.074）。 */
const BAND_MIN_H_RATIO = 0.03;
const BAND_MAX_H_RATIO = 0.13;
/** 分隔线亮度阈值：行均亮度高出列表底色（中位数）的增量（录屏实测 15~25）。 */
const SEPARATOR_BRIGHTNESS_DELTA = 12;
/** 分隔线厚度上限（占裁剪高比例；@1440p 列表裁剪高 ≈576px 时实测 2~4px）。 */
const SEPARATOR_MAX_THICKNESS = 6;
/** 技能名子裁剪（带内比例：x 越过图标区至右侧徽标列之前，y 取名行上半）。 */
const NAME_X0 = 0.16;
const NAME_X1 = 0.62;
const NAME_Y0 = 0.08;
const NAME_Y1 = 0.55;
/** 技能带判别：带右侧条带（★/耗能徽标区）暖色像素占比下限（对齐 AUX1 阈值口径）。 */
const SKILL_BADGE_RATIO_MIN = 0.04;
/** AD-7 关闭回落：弹窗外空白安全点（左下，避开 6 槽/按钮/弹窗）。 */
const OUTSIDE_CLICK = { x: 0.15, y: 0.88 };

/** 点击/长按命令结果（Rust ClickResult 同形 camelCase）。 */
interface ClickResult {
  clicked: boolean;
  screenX: number;
  screenY: number;
  clientW: number;
  clientH: number;
  foregroundNote: string;
}

/** 区域裁剪返回（Rust DtoWindowRegionsCapture/DtoRegionCapture 同形 camelCase）。 */
interface RegionsCapture {
  width: number;
  height: number;
  regions: Array<{ path: string; width: number; height: number }>;
}

/** 单槽读取结果。 */
export interface StarterInspectSlotResult {
  slot: number;
  petRegion: string;
  shotPath: string | null;
  /** 头部 OCR 的精灵显示名（尽力读取，失败为 null——身份以既有阵容识别链为准）。 */
  petName: string | null;
  /** 技能名 OCR 原文（归一化在消费端；读取失败如实少于 4 或空）。 */
  skills: string[];
  /** 单槽耗时 ms（B4 预算实测用）。 */
  costMs?: number;
  error?: string;
}

interface RatioRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 一次抓取列表+头部两裁剪（服务端同帧裁剪，两小图路径）。 */
async function capturePopupCrops(
  needle: string,
  list: RatioRect,
  header: RatioRect,
): Promise<{ listPath: string; headerPath: string; listW: number; listH: number; headerW: number; headerH: number }> {
  const cap = await invoke<RegionsCapture>('capture_window_regions', {
    processName: needle,
    regions: [
      { left: list.x, top: list.y, width: list.w, height: list.h },
      { left: header.x, top: header.y, width: header.w, height: header.h },
    ],
    // 语义命名（2026-10-13 训练粒度）：region_starter_{区域id}_{ms}.jpg。
    ids: ['starter_popup_list', 'starter_popup_header'],
    scene: 'starter',
  });
  if (cap.regions.length < 2) throw new Error('弹窗区域裁剪失败（区域越界或未标定）');
  return {
    listPath: cap.regions[0].path,
    headerPath: cap.regions[1].path,
    listW: cap.regions[0].width,
    listH: cap.regions[0].height,
    headerW: cap.regions[1].width,
    headerH: cap.regions[1].height,
  };
}

/** 解码裁剪小图为 canvas 像素（ analyses 用）。 */
async function decodeCrop(path: string): Promise<{ data: Uint8ClampedArray; w: number; h: number }> {
  const dataUrl = await invoke<string>('read_image_as_data_url', { path });
  const img = await decodeImage(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('canvas 2d 上下文不可用');
  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { data: imageData.data, w: canvas.width, h: canvas.height };
}

/** 弹窗在场检测：奶白头部裁剪均亮度。 */
async function isPopupPresent(headerPath: string): Promise<boolean> {
  const { data } = await decodeCrop(headerPath);
  let acc = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4 * 3) {
    acc += (data[i] + data[i + 1] + data[i + 2]) / 3;
    n += 1;
  }
  return n > 0 && acc / n >= HEADER_CREAM_AVG_MIN;
}

/** 分隔线 y 表（裁剪坐标，升序）：行均亮度高出底色中位数即记线，合并相邻行。 */
function detectSeparators(data: Uint8ClampedArray, w: number, h: number): number[] {
  const x0 = Math.round(w * 0.1);
  const x1 = Math.round(w * 0.9);
  const rowMeans: number[] = new Array(h);
  for (let y = 0; y < h; y += 1) {
    let acc = 0;
    let n = 0;
    for (let x = x0; x < x1; x += 2) {
      const i = (y * w + x) * 4;
      acc += (data[i] + data[i + 1] + data[i + 2]) / 3;
      n += 1;
    }
    rowMeans[y] = acc / Math.max(1, n);
  }
  const sorted = [...rowMeans].sort((a, b) => a - b);
  const bgMedian = sorted[Math.floor(sorted.length / 2)];
  const lines: number[] = [];
  let runStart = -1;
  for (let y = 0; y < h; y += 1) {
    const bright = rowMeans[y] > bgMedian + SEPARATOR_BRIGHTNESS_DELTA;
    if (bright && runStart < 0) runStart = y;
    if ((!bright || y === h - 1) && runStart >= 0) {
      if (y - runStart <= SEPARATOR_MAX_THICKNESS) lines.push(Math.round((runStart + y) / 2));
      runStart = -1;
    }
  }
  return lines;
}

/** 带右侧条带（★/耗能徽标列）暖色像素占比——技能带判别（特性/属性带右侧为空暗底）。 */
function warmBadgeRatio(data: Uint8ClampedArray, w: number, top: number, bottom: number): number {
  const x0 = Math.round(w * 0.74);
  const x1 = Math.round(w * 0.98);
  const y0 = Math.round(top + (bottom - top) * 0.1);
  const y1 = Math.round(bottom - (bottom - top) * 0.1);
  let vivid = 0;
  let n = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * w + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max - min > 55 && max > 120 && r >= b) vivid += 1;
      n += 1;
    }
  }
  return n > 0 ? vivid / n : 0;
}

interface SkillBand {
  /** 技能名子裁剪（列表裁剪坐标——OCR 直接用列表裁剪路径 + 本矩形）。 */
  nameRect: { x: number; y: number; width: number; height: number };
}

/** 分隔线 → 技能带集合（完整带 = 上下都有线且高度在实测范围；右徽标暖色占比过筛）。 */
function detectSkillBands(
  data: Uint8ClampedArray,
  w: number,
  h: number,
): { bands: SkillBand[]; sig: string } {
  const lines = detectSeparators(data, w, h);
  const minH = BAND_MIN_H_RATIO * h;
  const maxH = BAND_MAX_H_RATIO * h;
  const bands: SkillBand[] = [];
  const sigParts: string[] = [];
  for (let i = 0; i + 1 < lines.length; i += 1) {
    const top = lines[i];
    const bottom = lines[i + 1];
    const bh = bottom - top;
    sigParts.push(`${top}-${bh}`);
    if (bh < minH || bh > maxH) continue;
    if (warmBadgeRatio(data, w, top, bottom) < SKILL_BADGE_RATIO_MIN) continue;
    bands.push({
      nameRect: {
        x: Math.round(w * NAME_X0),
        y: Math.round(top + bh * NAME_Y0),
        width: Math.round(w * (NAME_X1 - NAME_X0)),
        height: Math.round(bh * (NAME_Y1 - NAME_Y0)),
      },
    });
  }
  return { bands, sig: sigParts.join('|') };
}

/** OCR 一块图（path = 裁剪小图路径，坐标同空间）。 */
async function ocrRect(path: string, rect: { x: number; y: number; width: number; height: number }): Promise<string> {
  const raw = await invoke<string>('ocr_region', {
    path,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  });
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * 单槽弹窗读取：滚动收敛（凑满 4 技能带即停；到底无进展则回滚）→ 并行 OCR 技能名 +
 * 头部名。滚动全程在列表裁剪小图上分析（性能契约见模块头）。
 */
async function readPopupOnce(
  needle: string,
  list: RatioRect,
  header: RatioRect,
): Promise<{ petName: string | null; skills: string[] }> {
  let listPath = '';
  let listW = 0;
  let listH = 0;
  let lastSig = '';
  let stableRounds = 0;
  let bands: SkillBand[] = [];
  // ── 向下：逐格滚，凑满 4 技能带即停；连续 BOTTOM_STABLE_ROUNDS 结构不变 = 到底 ──
  for (let i = 0; i < MAX_SCROLL_DOWN && bands.length < 4 && stableRounds < BOTTOM_STABLE_ROUNDS; i += 1) {
    await invoke<ClickResult>('assistant_scroll_client', {
      needle,
      xRatio: list.x + list.w / 2,
      yRatio: list.y + list.h / 2,
      notches: 1,
      dryRun: false,
    });
    await new Promise((r) => setTimeout(r, SCROLL_SETTLE_MS));
    const crops = await capturePopupCrops(needle, list, header);
    const decoded = await decodeCrop(crops.listPath);
    const analyzed = detectSkillBands(decoded.data, decoded.w, decoded.h);
    listPath = crops.listPath;
    listW = decoded.w;
    listH = decoded.h;
    if (analyzed.sig === lastSig) stableRounds += 1;
    else stableRounds = 0;
    lastSig = analyzed.sig;
    bands = analyzed.bands;
  }
  // ── 回滚步进：到底仍不足 4（首技能名被头部遮住——用户口径），向上帧验证收敛 ──
  for (let up = 0; up < MAX_SCROLL_UP && bands.length < 4; up += 1) {
    await invoke<ClickResult>('assistant_scroll_client', {
      needle,
      xRatio: list.x + list.w / 2,
      yRatio: list.y + list.h / 2,
      notches: -1,
      dryRun: false,
    });
    await new Promise((r) => setTimeout(r, SCROLL_SETTLE_MS));
    const crops = await capturePopupCrops(needle, list, header);
    const decoded = await decodeCrop(crops.listPath);
    const analyzed = detectSkillBands(decoded.data, decoded.w, decoded.h);
    listPath = crops.listPath;
    listW = decoded.w;
    listH = decoded.h;
    bands = analyzed.bands;
  }
  if (listPath && bands.length === 0) {
    // 结构完全没读出（分隔线/徽标双失效）——留一次整列表 OCR 兜底诊断信息。
    const whole = await ocrRect(listPath, { x: 0, y: 0, width: listW, height: listH });
    diagLog('starter-inspect', `列表结构未解析（整段 OCR 兜底）：${whole.slice(0, 120)}`);
  }
  // ── 技能名并行 OCR（末 4 带 = 4 技能；名行子裁剪见 NAME_*）──
  const skillRects = bands.slice(-4).map((b) => b.nameRect);
  const skills = (await Promise.all(skillRects.map((rect) => ocrRect(listPath, rect).catch(() => ''))))
    .map((s) => s.replace(/^[^一-鿿a-zA-Z0-9]+/, '').trim())
    .filter((s) => s.length > 0);
  // ── 头部名（尽力）：对头部裁剪的左上子区做坐标 OCR，去性别符号 ──
  let petName: string | null = null;
  try {
    const crops = await capturePopupCrops(needle, list, header);
    const raw = await ocrRect(crops.headerPath, {
      x: 0,
      y: Math.round(crops.headerH * 0.1),
      width: Math.round(crops.headerW * 0.37),
      height: Math.round(crops.headerH * 0.35),
    });
    petName = raw.replace(/[♂♀\s]+$/g, '').trim() || null;
  } catch {
    petName = null;
  }
  return { petName, skills };
}

/** 关弹窗（AD-7 双预案）：Esc 优先 → 在场复查不消失则点弹窗外空白 → 复查。 */
async function closeStarterPopup(needle: string, header: RatioRect): Promise<void> {
  const captureHeaderPath = async (): Promise<string> => {
    const cap = await invoke<RegionsCapture>('capture_window_regions', {
      processName: needle,
      regions: [{ left: header.x, top: header.y, width: header.w, height: header.h }],
      ids: ['starter_popup_header'],
      scene: 'starter',
    });
    if (cap.regions.length < 1) throw new Error('头部区域裁剪失败');
    return cap.regions[0].path;
  };
  await invoke<boolean>('assistant_send_escape', { needle });
  await new Promise((r) => setTimeout(r, POPUP_CLOSE_MS));
  if (!(await isPopupPresent(await captureHeaderPath()))) return;
  diagLog('starter-inspect', 'Esc 未关弹窗，回落点弹窗外空白（AD-7）');
  await invoke<ClickResult>('assistant_click_client', {
    needle,
    xRatio: OUTSIDE_CLICK.x,
    yRatio: OUTSIDE_CLICK.y,
    dryRun: false,
  });
  await new Promise((r) => setTimeout(r, POPUP_CLOSE_MS));
}

/**
 * 执行首发配置读取（主窗侧）。
 *
 * @param dryRun 只做坐标预检不点击（标定工具语义，保留批 11 契约）
 * @param onlySlots 指定槽位集合（自动接管 'random_only' 档传问号槽；缺省 = 全部 6 槽）
 * @param announce 是否播报接管开始/完成（AD-5；手动按钮触发也提示完成）
 */
export async function runStarterConfigInspect(
  dryRun = false,
  onlySlots?: number[],
  announce = false,
): Promise<StarterInspectSlotResult[]> {
  if (!isTauri()) throw new Error('读取链仅 Tauri 环境可用');
  const needle = getTargetProcessName();
  const cap = await captureTargetWindow(needle, { includeDataUrl: false });
  const regions = await loadCaptureRegions(cap.width, cap.height);
  const findRegion = (id: string) =>
    regions.find((r) => r.id === id && r.scene === 'lineup_selection' && r.ratio.width_ratio > 0);
  const popupHeader = findRegion('starter_popup_header');
  const popupList = findRegion('starter_popup_list');
  const results: StarterInspectSlotResult[] = [];
  if (dryRun) {
    // dry_run 保留批 11 语义：逐槽预检长按坐标（不发输入），弹窗区域缺标定如实标注。
    for (let slot = 0; slot < 6; slot += 1) {
      const id = `left_pet_${slot + 1}_avatar`;
      const region = findRegion(id);
      if (!region) {
        results.push({ slot, petRegion: id, shotPath: null, petName: null, skills: [], error: '头像区域未标定' });
        continue;
      }
      const cx = region.ratio.left_ratio + region.ratio.width_ratio / 2;
      const cy = region.ratio.top_ratio + region.ratio.height_ratio / 2;
      const click = await invoke<ClickResult>('assistant_press_client', {
        needle, xRatio: cx, yRatio: cy, holdMs: LONG_PRESS_MS, dryRun: true,
      });
      results.push({
        slot, petRegion: id, shotPath: null, petName: null, skills: [],
        error: `dry_run 长按坐标=(${click.screenX},${click.screenY})`,
      });
    }
    return results;
  }
  if (!popupHeader || !popupList) {
    throw new Error('弹窗区域未标定（starter_popup_*）——请先在标定页补齐或同步档位');
  }
  const header: RatioRect = {
    x: popupHeader.ratio.left_ratio,
    y: popupHeader.ratio.top_ratio,
    w: popupHeader.ratio.width_ratio,
    h: popupHeader.ratio.height_ratio,
  };
  const list: RatioRect = {
    x: popupList.ratio.left_ratio,
    y: popupList.ratio.top_ratio,
    w: popupList.ratio.width_ratio,
    h: popupList.ratio.height_ratio,
  };
  const slots = onlySlots ?? [0, 1, 2, 3, 4, 5];
  if (announce) {
    await showBriefNote(`开始读取首发实际配置（${slots.length} 只，约 ${Math.ceil(slots.length * 4)} 秒，期间会接管鼠标）…`);
  }
  for (const slot of slots) {
    const t0 = Date.now();
    const id = `left_pet_${slot + 1}_avatar`;
    const region = findRegion(id);
    if (!region) {
      results.push({ slot, petRegion: id, shotPath: null, petName: null, skills: [], error: '头像区域未标定' });
      continue;
    }
    const jx = (Math.random() * 2 - 1) * PRESS_JITTER_RATIO;
    const jy = (Math.random() * 2 - 1) * PRESS_JITTER_RATIO;
    const cx = region.ratio.left_ratio + region.ratio.width_ratio / 2 + jx;
    const cy = region.ratio.top_ratio + region.ratio.height_ratio / 2 + jy;
    try {
      await invoke<ClickResult>('assistant_press_client', {
        needle, xRatio: cx, yRatio: cy, holdMs: LONG_PRESS_MS, dryRun: false,
      });
      await new Promise((r) => setTimeout(r, POPUP_SETTLE_MS));
      let crops = await capturePopupCrops(needle, list, header);
      if (!(await isPopupPresent(crops.headerPath))) {
        // 一次重试（偶发按成短点击/动画吞帧），仍失败如实记错。
        await invoke<ClickResult>('assistant_press_client', {
          needle, xRatio: cx, yRatio: cy, holdMs: LONG_PRESS_MS + 200, dryRun: false,
        });
        await new Promise((r) => setTimeout(r, POPUP_SETTLE_MS));
        crops = await capturePopupCrops(needle, list, header);
        if (!(await isPopupPresent(crops.headerPath))) {
          results.push({
            slot, petRegion: id, shotPath: null, petName: null, skills: [],
            costMs: Date.now() - t0, error: '长按后弹窗未出现',
          });
          continue;
        }
      }
      const { petName, skills } = await readPopupOnce(needle, list, header);
      diagLog(
        'starter-inspect',
        `槽 ${slot + 1}${petName ? `「${petName}」` : ''} 技能=${skills.join('/') || '(空)'}（${Date.now() - t0}ms）`,
      );
      results.push({ slot, petRegion: id, shotPath: crops.listPath, petName, skills, costMs: Date.now() - t0 });
      await closeStarterPopup(needle, header);
    } catch (e) {
      // 逐槽失败不阻断；弹窗尽力收尾防悬挂（悬挂会挡住后续所有槽的识别）。
      try {
        await closeStarterPopup(needle, header);
      } catch {
        /* 收尾失败忽略（下一槽长按会重新置前） */
      }
      results.push({
        slot, petRegion: id, shotPath: null, petName: null, skills: [],
        costMs: Date.now() - t0, error: String(e),
      });
    }
  }
  // ── 结果入共享存储（引擎播种消费）+ 完成播报（AD-5）──
  const skillMap = new Map<number, string[]>();
  results.forEach((r) => {
    if (r.skills.length > 0) skillMap.set(r.slot, r.skills);
  });
  if (skillMap.size > 0) setStarterPopupSkillNames(skillMap);
  const ok = results.filter((r) => r.skills.length > 0).length;
  const summary = `首发配置读取完成：${ok}/${slots.length} 只读到技能`;
  diagLog(
    'starter-inspect',
    `${summary}（${results.map((r) => `槽${r.slot + 1}:${r.error ?? `${r.costMs ?? 0}ms`}`).join(' ')}）`,
  );
  if (announce) {
    await showBriefNote(`${summary}——请继续选择首发并确认`);
  }
  return results;
}

/** 按设置档解析自动接管的槽位集合（'random_only' 档传问号槽；空集 = 无问号，跳过）。 */
export function resolveAutoInspectSlots(
  scope: StarterInspectScope,
  randomMySlots: boolean[],
): number[] | undefined {
  if (scope !== 'random_only') return undefined;
  const slots = randomMySlots.map((isRandom, i) => (isRandom ? i : -1)).filter((i) => i >= 0);
  return slots.length > 0 ? slots : [];
}

/** 挂载监听（主窗 assistantBackgroundBoot 同位调用；幂等）。手动按钮链（浮窗面板 emit）。 */
let mounted = false;
export function mountStarterInspectListener(): void {
  if (mounted) return;
  void (async () => {
    await listen<{ dryRun?: boolean }>(EV_LINEUP_INSPECT_CONFIGS, (event) => {
      const dryRun = event.payload?.dryRun === true;
      void runStarterConfigInspect(dryRun, undefined, !dryRun)
        .then((results) => {
          const paths = results.filter((r) => r.shotPath).map((r) => r.shotPath);
          if (paths.length > 0) {
            diagLog('starter-inspect', `取证帧清单：${paths.join(' | ')}`);
          }
        })
        .catch((e) => diagLog('starter-inspect', `读取链异常中止：${String(e)}`));
    });
    mounted = true;
    diagLog('starter-inspect', '首发配置读取监听已挂载（主窗）');
  })();
}
