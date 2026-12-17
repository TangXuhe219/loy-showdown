// @theme-fixed: 分享卡固定视觉语言（离屏 DOM/Canvas 导出，var() 不可用），不随应用主题（ADR-274 §9.12）
/**
 * 阵容分享图 Canvas 渲染器（T8，对齐 Flutter lineup_share_page.dart v5 横版布局）
 *
 * 布局（逻辑 780×480，导出 ×3 → 2340×1440，与 share_constants.dart 一致）：
 * - 左侧（~74%）：左缘 4px 主色装饰条 + 队伍标题（名称 + 共鸣魔法）+ 6 精灵卡片（2 列 × 3 行，
 *   **列优先**：左列上→下 = 槽位 1/2/3，右列上→下 = 槽位 4/5/6，对齐游戏布阵读图顺序）
 * - 卡片横向布局：左侧立绘 90×90 + 右侧信息列（名称/属性/血脉、性格增减箭头、个体加点、技能图标+名称）
 * - 立绘候选链复用 `petCatalog.petSpriteUrlChain`（缩略图本地 → 缩略图 CDN → 原图本地 → 原图 CDN，
 *   精确形态 → 家族 default）；仅整链失败才降级小头像，失败留痕（CORR-LINEUP-012）
 * - 右侧（~26%）：品牌渐变面板（Logo + Loy Showdown + 标语）+ 二维码 + 「长按二维码 用同款阵容」
 * - 底图：浅米色（Flutter 自定义背景图为原生平台专属，Flutter Web 同样降级奶油底，Web 行为一致）
 *
 * 二维码内容与 Flutter _buildQrContent 同式：官方活动页 URL + shareData=阵容码 + name=队名，
 * 供 Flutter 端 / Web 扫码页（LineupScanPage）互相识别。
 */
import QRCode from 'qrcode';
import { getTypeColor, battleState } from '@loyshowdown/shared-ui';
import type { Team, TeamSlot } from '../../data/teamStore';
import { petAvatarUrlByPetName, petHeadUrl, petSpriteUrlChain, type PetFamily } from '../../data/petCatalog';
import { skillIconUrl, type SkillEntry } from '../../data/skillCatalog';
import { seedDataSource, type ResonanceMagicData } from '../../data/seedDataSource';
import { assetUrl } from '../../utils/assetPath';

// ── 配色常量（与 Flutter lineup_share_page.dart 一一对应） ──
const BG_CREAM = '#F5F0E6';
const DEFAULT_ACCENT = '#C67B47';
const CARD_BG = '#FAF6EE';
const CARD_BORDER = '#E8DCC8';
/** 技能名带深底（对齐 Flutter 参考端 _skillNameBg = 0xFF2D2D2D；纯深底白字，白字不糊） */
const SKILL_NAME_BG = '#2D2D2D';
const TEXT_PRIMARY = '#3D3229';
const TEXT_SECONDARY = 'rgba(61,50,41,0.62)';
const TEXT_TERTIARY = 'rgba(61,50,41,0.42)';
const STAT_INC = battleState.positive; // tokens.json v1.8 battleState
const STAT_DEC = battleState.danger;
const QR_FOREGROUND = '#1A1F36';

// 智能配色（2026-10-25 用户口径：分享图主题色依据队伍属性色自动派生）：
// 属性主色计权平均后饱和度低于该阈值（互补属性互混出脏灰）时，向最高频属性色回融 50%。
const SMART_ACCENT_SATURATION_FLOOR = 0.15;
// 底部站点链接（分享图设计常量，非 UI 令牌域；先例：QR 内容 URL / 标语同为画布常量）
const SITE_LINK_TEXT = 'www.loyshowdown.com';
// 应用图标（真实品牌图标，2026-10-25 补上；链尾 favicon.svg 兜底）

/** 逻辑画布尺寸（Flutter kShareImageWidth/Height） */
export const SHARE_W = 780;
export const SHARE_H = 480;
/** 导出倍率（Flutter kShareExportPixelRatio：780×480 → 2340×1440） */
export const SHARE_SCALE = 3;

const FONT_STACK = '"HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

/** 个体值键 → 中文显示名（对齐 Flutter _buildIvRow 展示口径） */
const IV_CN: Array<{ key: 'hp' | 'attack' | 'magicAttack' | 'defense' | 'magicDefense' | 'speed'; label: string }> = [
  { key: 'attack', label: '物攻' },
  { key: 'hp', label: '生命' },
  { key: 'magicAttack', label: '魔攻' },
  { key: 'defense', label: '物防' },
  { key: 'magicDefense', label: '魔防' },
  { key: 'speed', label: '速度' },
];

export interface LineupShareRenderInput {
  team: Team;
  families: PetFamily[];
  skills: SkillEntry[];
  /** 已生成的阵容码（exportLineupCode().code） */
  lineupCode: string;
  /** 共鸣魔法展示名（null = 未选择） */
  magicName: string | null;
  /** 主题色 #RRGGBB（用户自选色板）；'auto' 或缺省 = 智能配色（依据队伍属性色派生，2026-10-25 口径） */
  accentColor?: string;
  /**
   * 2026-11-23 用户口径：分享图**跟随当前界面状态**（不在分享页再放开关）。
   * true = 卡片带技能名 / 性格 / 个体（对应界面上「展开全部详情」）。
   */
  expanded?: boolean;
  /**
   * 右侧信息卡（跟随界面当前选中项）：平均能耗 / 打击面 / 描述片段。
   * 数据由调用方按现有分析口径构造，画布只负责绘制（L1-003）。
   */
  infoCard?: ShareInfoCard | null;
}

/** 分享图右侧信息卡（标题 + 若干行 + 可选柱状）；缺省则不画。 */
export interface ShareInfoCard {
  title: string;
  lines: string[];
  /** 平均能耗柱状（0~4+ 五档计数）；长度不为 5 时忽略。 */
  bars?: number[];
  /** 描述片段：走渐隐遮罩的长文本（与 lines 二选一）。 */
  paragraph?: string;
}

// ── 颜色工具（Flutter ensureContrast / lighten 的最小移植） ──

type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const v = parseInt(full, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function rgbStr(rgb: Rgb): string {
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

export function mixRgb(base: Rgb, target: Rgb, t: number): Rgb {
  const m = (c: number, d: number) => Math.round(c + (d - c) * t);
  return [m(base[0], target[0]), m(base[1], target[1]), m(base[2], target[2])];
}

export function lighten(base: Rgb, t: number): string {
  return rgbStr(mixRgb(base, [255, 255, 255], t));
}

function relativeLuminance(rgb: Rgb): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 品牌渐变顶色：向黑调整直至与白字对比 ≥4.5（Flutter ensureBackdropFor 最小移植） */
export function ensureBackdropForWhite(hex: string): string {
  const base = hexToRgb(hex);
  let t = 0;
  let rgb = base;
  while (contrastRatio(rgb, [255, 255, 255]) < 4.5 && t < 1) {
    t += 0.05;
    rgb = mixRgb(base, [0, 0, 0], t);
  }
  return rgbStr(rgb);
}

/** 标签文字强调色：保证在浅色标签底（奶油底近似）上 ≥4.5:1（Flutter ensureContrast 最小移植） */


/**
 * 智能主题色派生（2026-10-25 用户口径：依据队伍属性色自动配色）。
 *
 * 算法：队伍全部属性主色（getTypeColor().color，tokens 属性品牌色）按出现次数计权平均；
 * 互补属性互混易出脏灰，平均结果饱和度低于阈值时向最高频属性色回融 50%；
 * 无属性（空队）回退默认暖橙。与 Android LineupShareScreen.deriveSmartAccent 同口径。
 */
export function deriveAccentFromTypes(types: string[]): string {
  const counts = new Map<string, number>();
  for (const t of types) counts.set(t, (counts.get(t) ?? 0) + 1);
  if (counts.size === 0) return DEFAULT_ACCENT;
  let r = 0;
  let g = 0;
  let b = 0;
  let total = 0;
  for (const [t, n] of counts) {
    const rgb = hexToRgb(getTypeColor(t).color);
    r += rgb[0] * n;
    g += rgb[1] * n;
    b += rgb[2] * n;
    total += n;
  }
  const avg: Rgb = [Math.round(r / total), Math.round(g / total), Math.round(b / total)];
  const max = Math.max(...avg);
  const min = Math.min(...avg);
  const sat = max === 0 ? 0 : (max - min) / max;
  if (sat < SMART_ACCENT_SATURATION_FLOOR) {
    let topType = '';
    let topCount = -1;
    for (const [t, n] of counts) {
      if (n > topCount) {
        topCount = n;
        topType = t;
      }
    }
    return rgbStr(mixRgb(avg, hexToRgb(getTypeColor(topType).color), 0.5));
  }
  return rgbStr(avg);
}

// ── 文本 / 图形小工具 ──

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 单行文本，超出 maxW 追加省略号（Flutter maxLines:1 + ellipsis） */
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  lineH: number,
  maxH: number,
): void {
  let line = '';
  let cy = y;
  for (const ch of Array.from(text)) {
    const next = line + ch;
    if (ctx.measureText(next).width > maxW && line) {
      ctx.fillText(line, x, cy);
      line = ch;
      cy += lineH;
      if (cy - y > maxH) return;
    } else {
      line = next;
    }
  }
  if (line && cy - y <= maxH) ctx.fillText(line, x, cy);
}

function fillTextEllipsis(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number): void {
  if (ctx.measureText(text).width <= maxW) {
    ctx.fillText(text, x, y);
    return;
  }
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  ctx.fillText(`${t}…`, x, y);
}

/** 单张图片加载超时（超时按失败处理，继续下一候选） */
const IMAGE_TIMEOUT_MS = 6000;
/**
 * 单槽位图片总预算：候选链逐级兜底时防止「全部失败 × 每级超时」把分享图渲染拖到几十秒。
 * 6 个槽位并行，故整图渲染的最坏等待 ≈ 本预算 + 其余资源加载。
 */
export const SPRITE_SLOT_BUDGET_MS = 12000;

export function loadImage(url: string, timeoutMs = IMAGE_TIMEOUT_MS): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!url) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * 按候选链顺序加载，返回首个成功的图片及其 URL（全部失败 → null）。
 *
 * 每个候选失败重试 1 次（抗网络抖动），重试同样受 [budgetMs] 总预算约束；
 * 预算耗尽立即放弃后续候选，避免分享图长时间空转。
 */
export async function loadFirstAvailable(
  urls: string[],
  budgetMs: number,
): Promise<{ img: HTMLImageElement; url: string } | null> {
  const deadline = Date.now() + budgetMs;
  for (const url of urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      const img = await loadImage(url, Math.min(IMAGE_TIMEOUT_MS, remaining));
      if (img) return { img, url };
    }
  }
  return null;
}

/** 头像兜底 URL 的路径特征（用于识别「立绘链失败、已用头像」并留痕） */
const HEAD_FALLBACK_PATH = '/images/icons/pets/';

/**
 * 槽位立绘候选链：立绘（缩略图优先 → 原图 → CDN，精确形态 → 家族 default）
 * → 形态级小头像 → 名字级小头像。
 *
 * 2026-10-25 修复：原实现只有「本地原图立绘 → 小头像」两级 + 单次 6s 超时，
 * 一次网络抖动 / 请求排队就静默把小头像画进分享图（用户实测同一张图 4 张立绘 + 2 张头像，
 * 队尾两只最易中招）。现复用 petSpriteUrlChain（与 PetSpriteImage 同一实现，L1-016），
 * 头像降为「整条立绘链全部失败」后的最后兜底，且优先取槽位形态的头像（对齐 ADR-055）。
 *
 * 导出仅供单测断言候选顺序（头像必须排在全部立绘候选之后），业务侧只用 renderLineupShareCanvas。
 */
export function slotSpriteUrlCandidates(families: PetFamily[], slot: TeamSlot): string[] {
  const pet = slot.pet;
  if (!pet) return [];
  const family = families.find((f) => f.id === pet.familyId) ?? null;
  const form = family
    ? (pet.formId != null ? family.forms.find((f) => f.formId === pet.formId) : undefined) ?? family.mainForm
    : null;
  const urls = family && form ? petSpriteUrlChain(family.name, form, true) : [];
  // CDN 候选跨域：loadImage 统一 crossOrigin='anonymous'（R2 已对站点 origin 开 CORS）。
  // 未开 CORS 的环境（如 Tauri 的 tauri://localhost）该候选只会 load 失败、**不可绘制**，
  // 因此不存在「跨域图污染画布致 toDataURL 抛错」的风险，失败即顺延下一候选。
  const heads = [family && form ? petHeadUrl(family.name, form) : null, petAvatarUrlByPetName(pet.name)];
  for (const head of heads) {
    if (head && !urls.includes(head)) urls.push(head);
  }
  return urls;
}

/**
 * 共鸣魔法真图（5B-6）：seed icon_local_path → public 资源（对齐 ResonanceMagicIcon 主路径）。
 * magicId 缺失 / seed 缺失 / 加载失败 → null（绘制层回退既有渐变块+首字）。
 */
async function loadMagicIcon(magicId: number | null | undefined): Promise<HTMLImageElement | null> {
  if (magicId == null) return null;
  try {
    const res = await seedDataSource.loadResonanceMagics();
    const magic = (res.resonance_magics ?? []).find((m: ResonanceMagicData) => m.item_id === magicId);
    const path = typeof magic?.icon_local_path === 'string' ? magic.icon_local_path : null;
    return path ? await loadImage(assetUrl(`/assets/${path}`) ?? '') : null;
  } catch {
    return null;
  }
}

/** 属性真图 URL（5B-6：public/assets/icons/type/large/<type>.webp，键同 getTypeColor 英文键） */
function typeIconUrl(type: string): string {
  return assetUrl(`/assets/icons/type/large/${type}.webp`) ?? '';
}

/**
 * 血脉真图文件名（5B-6，映射对齐 Flutter BloodlineIcon._assetPathFor）：
 * 首领 → bloodline_leader_shouling.png；地面系特例 bloodline_ground_1.png；其余 bloodline_{type}.png。
 */
function bloodlineIconFile(key: string): string {
  if (key === 'leader') return 'bloodline_leader_shouling.png';
  const type = key.startsWith('type:') ? key.slice(5) : key;
  return `bloodline_${type === 'ground' ? 'ground_1' : type}.png`;
}

/** 性格串解析：「固执 物攻+ 魔攻-」→ { name: '固执', inc: '物攻', dec: '魔攻' } */
function parseNature(nature: string | null): { name: string; inc: string | null; dec: string | null } {
  if (!nature) return { name: '', inc: null, dec: null };
  const parts = nature.trim().split(/\s+/);
  const inc = parts.find((p) => p.endsWith('+'))?.slice(0, -1) ?? null;
  const dec = parts.find((p) => p.endsWith('-'))?.slice(0, -1) ?? null;
  return { name: parts[0] ?? '', inc, dec };
}

/** 二维码内容（与 Flutter _buildQrContent 同式；扫码页 shareData 参数可互相识别） */
export function buildShareQrContent(lineupCode: string, teamName: string): string {
  return `https://rocom.qq.com/act/a20250703array/index.html?shareData=${encodeURIComponent(lineupCode)}&name=${encodeURIComponent(teamName)}`;
}

/** 导出文件名（与 Flutter _generateFileName 同式） */
export function shareImageFileName(now = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `loyshowdown_${p(now.getFullYear(), 4)}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.png`;
}

// ── 区块绘制 ──

/** 精灵卡片（Flutter _buildPetCard v5 横向布局） */
function drawPetCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  sprite: HTMLImageElement | null,
  slot: TeamSlot,
  families: PetFamily[],
  skillInfoMap: Map<number, { name: string; icon: HTMLImageElement | null }>,
  typeIcons: Map<string, HTMLImageElement | null>,
  bloodlineIcons: Map<string, HTMLImageElement | null>,
  expanded = false,
): void {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, 8);
  ctx.fillStyle = CARD_BG;
  ctx.fill();
  ctx.strokeStyle = CARD_BORDER;
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.clip();

  const pet = slot.pet;

  // 空槽（Flutter _buildEmptySlot：50% 透明底 + 半透明边）
  if (!pet) {
    const isRandom = slot.slotType === 'random';
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = CARD_BG;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = CARD_BORDER;
    ctx.strokeRect(x, y, w, h);
    ctx.globalAlpha = 1;
    if (isRandom) {
      // Web 特有随机位：Flutter Team.members 无此概念，信息不丢（虚线 ? + 属性系）
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = CARD_BORDER;
      ctx.strokeRect(x + 6, y + 6, w - 12, h - 12);
      ctx.setLineDash([]);
      ctx.fillStyle = TEXT_PRIMARY;
      ctx.font = `600 13px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const typeInfo = slot.randomType ? getTypeColor(slot.randomType) : null;
      ctx.fillText(`? 随机精灵${typeInfo ? `·${typeInfo.label}` : ''}`, x + w / 2, y + h / 2);
    }
    ctx.restore();
    return;
  }

  // ── 竖版槽卡（2026-11-23 用户口径，对齐广场/编辑页 TeamSlotCardView）：
  // 立绘（上）→ 名字 → 属性·血脉 → 4 技能格；展开时技能图标下出现名字带 + 性格 + 个体
  const family = families.find((f) => f.id === pet.familyId);
  const form = (pet.formId != null ? family?.forms.find((f) => f.formId === pet.formId) : undefined) ?? family?.mainForm;
  const types = [form?.primaryType, form?.secondaryType].filter((v): v is string => Boolean(v));
  const primaryType = types[0] ?? 'normal';
  const ti = getTypeColor(primaryType);

  // 2026-11-24 用户口径（对齐 Flutter 参考端 _buildPetCard）：槽位底 = **纯奶油底**，
  // 不再画「属性浅色 → 奶油白」的渐变（该渐变被点名「那个白的渐变」，且参考端从未有）。
  // 属性信息由名字行的属性点/血脉点承载。
  ctx.fillStyle = CARD_BG;
  ctx.fillRect(x, y, w, h);

  const pad = 8;
  const cx = x + w / 2;
  let cy = y + pad;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // 1) 立绘（占卡宽 60%，contain）
  const artSize = Math.min(w - pad * 2, 84);
  if (sprite) {
    const scale = Math.min(artSize / sprite.naturalWidth, artSize / sprite.naturalHeight);
    const dw = sprite.naturalWidth * scale;
    const dh = sprite.naturalHeight * scale;
    ctx.drawImage(sprite, cx - dw / 2, cy + (artSize - dh) / 2, dw, dh);
  } else {
    ctx.fillStyle = ti.background;
    roundRectPath(ctx, cx - artSize / 2, cy, artSize, artSize, 8);
    ctx.fill();
    ctx.fillStyle = ti.color;
    ctx.font = `700 30px ${FONT_STACK}`;
    ctx.fillText(pet.name.charAt(0), cx, cy + artSize / 2);
  }
  cy += artSize + 4;

  // 2) 名字（无等级；显式 left —— 立绘首字回退把 textAlign 留成 center，继承会左移出卡）
  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `700 13px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  fillTextEllipsis(ctx, pet.name, x + pad, cy + 8, w - pad * 2);
  cy += 17;

  // 3) 属性点 · 血脉点（居中一行；真图优先，缺失回退色块/描边圆）
  const iconW = 13;
  const segW = types.length * iconW + (pet.bloodline ? iconW + 8 : 0);
  let px = cx - segW / 2;
  for (const type of types) {
    const tIcon = typeIcons.get(type) ?? null;
    if (tIcon) {
      const scale = Math.min(iconW / tIcon.naturalWidth, iconW / tIcon.naturalHeight);
      const dw = tIcon.naturalWidth * scale;
      const dh = tIcon.naturalHeight * scale;
      ctx.drawImage(tIcon, px + (iconW - dw) / 2, cy + (iconW - dh) / 2, dw, dh);
    } else {
      const tc = getTypeColor(type);
      ctx.fillStyle = tc.background;
      ctx.beginPath();
      ctx.arc(px + iconW / 2, cy + iconW / 2, iconW / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    px += iconW + 2;
  }
  if (pet.bloodline) {
    ctx.fillStyle = TEXT_TERTIARY;
    ctx.font = `400 9px ${FONT_STACK}`;
    ctx.fillText('·', px + 3, cy + iconW / 2);
    px += iconW + 2;
    const isLeader = pet.bloodline === 'leader';
    const bType = pet.bloodline.startsWith('type:') ? pet.bloodline.slice(5) : null;
    const blKey = isLeader ? 'leader' : `type:${bType ?? 'normal'}`;
    const bIcon = bloodlineIcons.get(blKey) ?? null;
    if (bIcon) {
      const scale = Math.min(iconW / bIcon.naturalWidth, iconW / bIcon.naturalHeight);
      const dw = bIcon.naturalWidth * scale;
      const dh = bIcon.naturalHeight * scale;
      ctx.drawImage(bIcon, px + (iconW - dw) / 2, cy + (iconW - dh) / 2, dw, dh);
    } else {
      ctx.strokeStyle = getTypeColor(bType ?? primaryType).color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px + iconW / 2, cy + iconW / 2, iconW / 2 - 1, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 0.5;
    }
  }
  cy += iconW + 4;

  // 4) 4 技能格（图标；展开时图标下出现名字带，渐显语义同界面）
  const skillN = 4;
  const skillGap = 3;
  const skillW = (w - pad * 2 - (skillN - 1) * skillGap) / skillN;
  const skX0 = x + pad;
  const skY = cy;
  // 2026-11-23 用户口径（对齐官方分享图）：技能格整体一个高度，图标撑满格内；
  // 展开时名字带**覆盖在底部**（半透明深底 + 白字），不再共用高度压小图标
  const nameH = expanded ? 14 : 0;
  const skH = 44;
  const ids = pet.skills.slice(0, 4);
  for (let i = 0; i < skillN; i++) {
    const kx = skX0 + i * (skillW + skillGap);
    const id = ids[i];
    const info = id != null ? skillInfoMap.get(id) : undefined;
    // 2026-11-24 用户口径：技能图标直接压在奶油底上（对齐参考端 _buildSkillRow），
    // 不再铺半透明白格（白格把图标洗白，是「看不清」的来源之一）。
    const icon = info?.icon ?? null;
    if (icon) {
      const scale = Math.min((skillW - 2) / icon.naturalWidth, (skH - 2) / icon.naturalHeight);
      const dw = icon.naturalWidth * scale;
      const dh = icon.naturalHeight * scale;
      ctx.drawImage(icon, kx + (skillW - dw) / 2, skY + (skH - dh) / 2, dw, dh);
    } else {
      // 图标缺失：极淡底 + 首字占位（不猜图标，L1-019）
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      roundRectPath(ctx, kx, skY, skillW, skH, 6);
      ctx.fill();
    }
    if (expanded) {
      // 名字带覆盖底部（纯深底 + 白字，对齐参考端 _skillNameBg=#2D2D2D）
      ctx.fillStyle = SKILL_NAME_BG;
      ctx.fillRect(kx, skY + skH - nameH, skillW, nameH);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `400 8.5px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      const nm = info?.name ?? '';
      ctx.fillText(nm.length > 5 ? nm.slice(0, 5) : nm, kx + skillW / 2, skY + skH - nameH / 2 + 0.5);
      ctx.textAlign = 'center';
    }
  }
  cy = skY + skH;

  // 5) 展开态：性格（粗体原名 + 一加一减）→ 个体（加点项名，无数值）
  if (expanded) {
    const nat = parseNature(pet.nature);
    if (nat.name) {
      // 2026-11-23 用户口径：性格行首标「性格」，不呈现性格名本身
      ctx.textAlign = 'left';
      ctx.font = `700 10px ${FONT_STACK}`;
      ctx.fillStyle = TEXT_PRIMARY;
      ctx.fillText('性格', x + pad, cy + 8);
      let nx = x + pad + ctx.measureText('性格').width + 5;
      ctx.font = `400 9.5px ${FONT_STACK}`;
      if (nat.inc) {
        ctx.fillStyle = STAT_INC;
        ctx.fillText(`${nat.inc}+`, nx, cy + 8);
        nx += ctx.measureText(`${nat.inc}+`).width + 4;
      }
      if (nat.dec) {
        ctx.fillStyle = STAT_DEC;
        ctx.fillText(`${nat.dec}−`, nx, cy + 8);
      }
      cy += 15;
    }
    const boosted = IV_CN.filter(({ key }) => (pet.ivs?.[key] ?? 0) > 0).map(({ label }) => label);
    if (boosted.length > 0) {
      ctx.textAlign = 'left';
      ctx.font = `700 10px ${FONT_STACK}`;
      ctx.fillStyle = TEXT_PRIMARY;
      ctx.fillText('个体', x + pad, cy + 8);
      ctx.font = `400 9.5px ${FONT_STACK}`;
      ctx.fillStyle = TEXT_SECONDARY;
      fillTextEllipsis(ctx, boosted.join(' '), x + pad + ctx.measureText('个体').width + 5, cy + 8, w - pad * 2 - 24);
      cy += 14;
    }
  }
  ctx.restore();
}

/**
 * 渲染阵容分享图。
 *
 * 返回 2340×1440 画布（PNG 导出用）；内部图片全部同源/数据 URL 加载，
 * 保证 toBlob/toDataURL 不受跨域污染。
 */
export async function renderLineupShareCanvas(input: LineupShareRenderInput): Promise<HTMLCanvasElement> {
  const { team, families, skills, lineupCode, magicName, expanded = false, infoCard = null } = input;

  const canvas = document.createElement('canvas');
  canvas.width = SHARE_W * SHARE_SCALE;
  canvas.height = SHARE_H * SHARE_SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  ctx.scale(SHARE_SCALE, SHARE_SCALE);

  // 预加载：立绘 + 技能图标 + Logo + 二维码（绘制期零异步）
  const filled = team.slots.filter((s) => s.pet || s.slotType === 'random');
  const spriteBySlotId = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    filled.map(async (s) => {
      const candidates = slotSpriteUrlCandidates(families, s);
      const loaded = await loadFirstAvailable(candidates, SPRITE_SLOT_BUDGET_MS);
      // 降级留痕（原来全静默）：整链失败 → 首字占位；落到头像 → 说明立绘链没拿到
      if (!loaded) {
        if (s.pet) console.warn('[share] 立绘候选链全部失败，已降级占位', s.pet.name, candidates);
      } else if (s.pet && loaded.url.includes(HEAD_FALLBACK_PATH)) {
        console.warn('[share] 立绘链加载失败，已用头像兜底', s.pet.name, loaded.url, candidates);
      }
      spriteBySlotId.set(s.slotId, loaded?.img ?? null);
    }),
  );
  const skillInfoMap = new Map<number, { name: string; icon: HTMLImageElement | null }>();
  await Promise.all(
    Array.from(new Set(team.slots.flatMap((s) => s.pet?.skills.slice(0, 4) ?? []))).map(async (id) => {
      const name = skills.find((s) => s.id === id)?.name;
      skillInfoMap.set(id, { name: name ?? '', icon: name ? await loadImage(skillIconUrl(name) ?? '') : null });
    }),
  );
  // 5B-6 预加载：共鸣魔法 / 属性 / 血脉真图（本地同源资产无 tainted 风险；失败回退原绘制）
  const magicIcon = await loadMagicIcon(team.magicId);
  const usedTypes = new Set<string>();
  const usedBloodlines = new Set<string>();
  // 智能配色样本：已配置精灵双属性 + 随机位指定属性（2026-10-25 口径：主题色随队伍属性色）
  const accentTypes: string[] = [];
  for (const s of filled) {
    const pet = s.pet;
    if (pet) {
      const family = families.find((f) => f.id === pet.familyId) ?? null;
      const form =
        (pet.formId != null ? family?.forms.find((f) => f.formId === pet.formId) : undefined) ?? family?.mainForm ?? null;
      for (const t of [form?.primaryType, form?.secondaryType]) {
        if (t) {
          usedTypes.add(t);
          accentTypes.push(t);
        }
      }
      if (pet.bloodline) {
        usedBloodlines.add(pet.bloodline === 'leader' ? 'leader' : `type:${pet.bloodline.slice(5)}`);
      }
    } else if (s.slotType === 'random' && s.randomType) {
      accentTypes.push(s.randomType);
    }
  }
  // 主题色：用户自选色板 > 智能派生（'auto' / 缺省 = 依据队伍属性色，2026-10-25 口径）
  const ACCENT =
    input.accentColor && input.accentColor !== 'auto' ? input.accentColor : deriveAccentFromTypes(accentTypes);
  const typeIcons = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    Array.from(usedTypes).map(async (t) => {
      typeIcons.set(t, await loadImage(typeIconUrl(t)));
    }),
  );
  const bloodlineIcons = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    Array.from(usedBloodlines).map(async (key) => {
      bloodlineIcons.set(key, await loadImage(assetUrl(`/assets/icons/bloodline/${bloodlineIconFile(key)}`) ?? ''));
    }),
  );

  const qrDataUrl = await QRCode.toDataURL(buildShareQrContent(lineupCode, team.name), {
    margin: 1,
    width: 110 * SHARE_SCALE,
    errorCorrectionLevel: 'M',
    color: { dark: QR_FOREGROUND, light: '#FFFFFF' },
  });
  const qrImg = await loadImage(qrDataUrl);

  // 底图：奶油底（自定义背景图为 Flutter 原生专属，Flutter Web 亦降级，行为一致）
  ctx.fillStyle = BG_CREAM;
  ctx.fillRect(0, 0, SHARE_W, SHARE_H);

  // 布局常量（Flutter Row：strip 4 + flex 74 + flex 26）
  const LEFT_W = (SHARE_W - 4) * 0.74;
  const RIGHT_X = 4 + LEFT_W;
  const RIGHT_W = SHARE_W - RIGHT_X;

  // 右侧品牌渐变面板
  const accentRgb = hexToRgb(ACCENT);
  const brandTop = ensureBackdropForWhite(ACCENT);
  const brandBottom = lighten(accentRgb, 0.35);
  const grad = ctx.createLinearGradient(0, 0, 0, SHARE_H);
  grad.addColorStop(0, brandTop);
  grad.addColorStop(1, brandBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(RIGHT_X, 0, RIGHT_W, SHARE_H);

  // 左缘装饰条
  ctx.fillStyle = ACCENT;
  ctx.fillRect(0, 0, 4, SHARE_H);

  // ── 左侧：队伍标题 + 精灵网格 ──
  const contentX = 4 + 12;
  const contentW = LEFT_W - 12 - 8;

  // 共鸣魔法图标（2026-11-23 用户口径：放在**阵容名左侧**）+ 队伍名
  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `700 18px ${FONT_STACK}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const nameText = team.name || '未命名阵容';
  let nameX = contentX;
  if (magicName) {
    // 5B-6 起消费 seed icon_local_path 真图（对齐 Flutter ResonanceMagicIcon）；
    // 缺失/加载失败回退渐变圆角块 + 首字（原降级路径保留）
    if (magicIcon) {
      const scale = Math.min(32 / magicIcon.naturalWidth, 32 / magicIcon.naturalHeight);
      const dw = magicIcon.naturalWidth * scale;
      const dh = magicIcon.naturalHeight * scale;
      ctx.drawImage(magicIcon, contentX + (32 - dw) / 2, 10 + (32 - dh) / 2, dw, dh);
    } else {
      const mg = ctx.createLinearGradient(contentX, 10, contentX + 32, 42);
      mg.addColorStop(0, brandTop);
      mg.addColorStop(1, brandBottom);
      ctx.fillStyle = mg;
      roundRectPath(ctx, contentX, 10, 32, 32, 8);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 15px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.fillText(magicName.charAt(0), contentX + 16, 26.5);
      ctx.textAlign = 'left';
    }
    nameX = contentX + 40;
  }
  fillTextEllipsis(ctx, nameText, nameX, 26, contentW - (nameX - contentX));

  // 6 宫格（2026-11-23 用户口径：**3 列 × 2 行**——上排槽位 1/2/3、下排 4/5/6，行优先落位）
  const gridY = 50;
  const gridH = SHARE_H - 10 - gridY;
  const cols = 3;
  const rows = 2;
  const gap = 8;
  const cellW = (contentW - (cols - 1) * gap) / cols;
  const cellH = (gridH - (rows - 1) * gap) / rows;

  // 6 槽固定：有效槽位在前（随机位保留），其余空槽（对齐 Flutter itemCount: 6）
  const ordered: TeamSlot[] = Array.from({ length: 6 }, (_, i) => filled[i] ?? { slotId: `share_empty_${i}`, pet: null });
  for (let i = 0; i < 6; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const slot = ordered[i];
    drawPetCard(
      ctx,
      contentX + col * (cellW + gap),
      gridY + row * (cellH + gap),
      cellW,
      cellH,
      slot.pet ? spriteBySlotId.get(slot.slotId) ?? null : null,
      slot,
      families,
      skillInfoMap,
      typeIcons,
      bloodlineIcons,
      expanded,
    );
  }

  // ── 右侧：信息卡（跟随界面所选）+ 二维码（右下） ──
  const cx = RIGHT_X + RIGHT_W / 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // 信息卡（2026-11-23 用户口径：右侧可放平均能耗 / 打击面 / 描述片段，跟随界面所选）
  if (infoCard) {
    const cardX = RIGHT_X + 8;
    const cardW = RIGHT_W - 16;
    const cardY = 12;
    const cardH = SHARE_H - 24 - 150; // 给底部二维码留位
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    roundRectPath(ctx, cardX, cardY, cardW, cardH, 10);
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `600 11px ${FONT_STACK}`;
    fillTextEllipsis(ctx, infoCard.title, cardX + 10, cardY + 16, cardW - 20);
    let cy2 = cardY + 30;

    if (infoCard.bars && infoCard.bars.length === 5) {
      // 五档柱状（0/1/2/3/4+）
      const maxV = Math.max(1, ...infoCard.bars);
      const barW = (cardW - 20 - 4 * 4) / 5;
      const baseY = cy2 + 56;
      infoCard.bars.forEach((v, i) => {
        const bh = Math.max(3, (v / maxV) * 52);
        ctx.fillStyle = i === 2 ? '#FFFFFF' : 'rgba(255,255,255,0.55)';
        roundRectPath(ctx, cardX + 10 + i * (barW + 4), baseY - bh, barW, bh, 3);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.6)';
        ctx.font = `400 8px ${FONT_STACK}`;
        ctx.textAlign = 'center';
        ctx.fillText(['0', '1', '2', '3', '4+'][i], cardX + 10 + i * (barW + 4) + barW / 2, baseY + 7);
        ctx.textAlign = 'left';
      });
      cy2 = baseY + 16;
    }

    if (infoCard.paragraph) {
      // 描述片段：底部渐隐（超出不硬截）
      ctx.save();
      ctx.beginPath();
      ctx.rect(cardX + 8, cy2 - 4, cardW - 16, cardH - (cy2 - cardY) - 4);
      ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.font = `400 9.5px ${FONT_STACK}`;
      wrapText(ctx, infoCard.paragraph, cardX + 10, cy2 + 2, cardW - 20, 13, cardH - (cy2 - cardY) - 8);
      ctx.restore();
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.82)';
      ctx.font = `400 9.5px ${FONT_STACK}`;
      for (const line of infoCard.lines.slice(0, 6)) {
        fillTextEllipsis(ctx, line, cardX + 10, cy2 + 4, cardW - 20);
        cy2 += 14;
      }
    }
    ctx.textAlign = 'center';
  }

  // 二维码（右下）+ 提示 + 站点链接
  if (qrImg) {
    const boxSize = 122;
    const boxY = SHARE_H - 12 - boxSize - 6 - 24 - 6;
    ctx.fillStyle = '#FFFFFF';
    roundRectPath(ctx, cx - boxSize / 2, boxY, boxSize, boxSize, 8);
    ctx.fill();
    ctx.drawImage(qrImg, cx - 55, boxY + 6, 110, 110);
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.font = `400 9px ${FONT_STACK}`;
    ctx.fillText('长按二维码', cx, boxY + boxSize + 12);
    ctx.fillText('用同款阵容', cx, boxY + boxSize + 24);
  }

  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.font = `600 9px ${FONT_STACK}`;
  ctx.fillText(SITE_LINK_TEXT, cx, SHARE_H - 14);

  return canvas;
}

/** PNG 导出（canvas 被跨域污染时抛错，由调用方提示） */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('canvas toBlob failed'));
    }, 'image/png');
  });
}
