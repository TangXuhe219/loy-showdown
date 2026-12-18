// @theme-fixed: 分享卡固定视觉语言（离屏 Canvas 导出，var() 不可用；同 lineupShareCanvas 先例 ADR-274 §9.12）
/**
 * 对局概况分享卡 Canvas 渲染器（ADR-493 D4；2026-12-18 版式 v2）
 *
 * 数据口径（与 v1 一致，不变）：
 * - 事实字段（阵容/实际出场/回合/统计）全部来自 `battle_digest/v1`；
 * - 亮点优先用校验通过的 `review.share`（LLM 只做选择与压缩），无有效 review 时回退
 *   `buildDeterministicShare(digest)` 确定性文案；
 * - 来源在卡面上显式标注（「AI 生成·推断」/「确定性摘要」），不把推断伪装成实测；
 * - 卡面默认不展示玩家昵称（双方统称我方/对手），保护第三方信息。
 *
 * 版式 v2（逻辑 780×1080，导出 ×2 → 1560×2160，3:4 竖版适合手机分享）。
 * 相对 v1 的变化（用户 2026-12-18 反馈「丑到爆炸」后的重设计）：
 * - 修复 v1「本局亮点」小标题与 AI 大标题叠字（基线间距不足）；
 * - 阵容从「纯文字线框格」升级为真立绘小卡（图鉴 family_id/form_id → 立绘缩略图链，
 *   失败逐级回退头像 → 属性色首字，不猜图）；阵亡宠置灰并标「阵亡 R{n}」（仅
   faint_turn 有观测时标注，L1-019 不编造）；未上场半透明；
 * - 结果主题对齐官方历史战绩配色（2026-12-18 用户要求；色值取自官方截图采样）：
 *   胜 = 琥珀金条 #F1B95A→#F6C870 + 印章橙 #C55C22（徽章/印章水印/伤害条），
 *   败 = 暖灰 #66615C（徽章/条）+ 浅灰页脚；大字「胜/败」印章水印为官方签名元素；
 *   阵亡标注保留红（死亡语义，官方无对应）；
 * - 左缘结果色条 + 底部品牌渐变页脚带；二维码为固定模板（2026-12-18 用户要求：
 *   不分胜负/有无分享链接页脚常驻二维码，无链接兜底站点首页，提示语区分）；
 * - 数据区改为全宽暖深数据带（ADR-077「色块分区」）：伤害对比条 + 击杀，锚定卡底，
 *   消除 v1 中部大片留白。
 *
 * ✅ 符合 L1-003（渲染纯逻辑在此）、L1-019（缺失不编造）、L2-011（颜色/图片工具复用 lineupShareCanvas）
 */
import QRCode from 'qrcode';
import { getTypeColor } from '@loyshowdown/shared-ui';
import type { BattleDigest, BattleDigestTeamPet } from '../../core/battleDigest';
import { buildDeterministicShare, type BattleReview, type ShareSection } from '../../core/battleReview';
import {
  loadPetCatalog,
  familyByName,
  familyFormById,
  petAvatarUrlByPetName,
  petHeadUrl,
  petSpriteUrlChain,
  type PetFamily,
  type PetFormEntry,
} from '../../data/petCatalog';
import {
  hexToRgb,
  mixRgb,
  loadFirstAvailable,
  SPRITE_SLOT_BUDGET_MS,
} from './lineupShareCanvas';

export const BATTLE_SHARE_W = 780;
export const BATTLE_SHARE_H = 1080;
export const BATTLE_SHARE_SCALE = 2;

/** 分享图设计常量（离屏画布固定视觉语言；与 lineupShareCanvas 同色系 + ADR-077 分区色） */
const BG_CREAM = '#F5F0E6';
const CARD_BG = '#FAF6EE';
/** 面板内从属物底（ADR-077 暖浅 #F2ECE1）：精灵小卡 */
const TILE_BG = '#F2ECE1';
/** 全宽数据分区底（ADR-077 暖深 #E3DACA）：亮点数据带 */
const BAND_DEEP = '#E3DACA';
const TEXT_PRIMARY = '#3D3229';
const TEXT_SECONDARY = 'rgba(61,50,41,0.66)';
const TEXT_TERTIARY = 'rgba(61,50,41,0.45)';
const ACCENT_SOFT = '#F1E3D3';
const SITE_LINK_TEXT = 'www.loyshowdown.com';
/** 无公开分享链接时的二维码兜底内容：站点首页（二维码是固定模板的一部分；不编造战斗详情链接） */
const SITE_QR_FALLBACK_URL = 'https://www.loyshowdown.com';
const BRAND_TEXT = 'Loy Showdown';
const FONT_STACK = '"Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

// ── 结果主题（2026-12-18 用户要求对齐官方历史战绩配色；色值取自官方截图采样）──
// 官方语言：胜 = 琥珀金横条（#F1B95A→#F6C870）+ 印章橙「胜」（#C55C22）；
//           败 = 暖灰横条（#E8E0D3）+ 暖灰「败」（#66615C）；象牙面板 + 炭黑文字。
const RESULT_THEMES: Record<
  BattleDigest['result'],
  {
    /** 左缘条 */
    strip: string;
    /** 结果徽章底（白字，对比 ≥3:1 大字） */
    badge: string;
    /** 大字印章水印色（null = 未判定不画） */
    stamp: string | null;
    /** R 徽章文字/我方伤害条基色（画前按用途加深） */
    accentBase: string;
    footerTop: string;
    footerBottom: string;
    footerText: string;
  }
> = {
  win: {
    strip: '#F1B95A',
    badge: '#C55C22',
    stamp: '#C55C22',
    accentBase: '#C55C22',
    footerTop: '#F6C870',
    footerBottom: '#EDAE4F',
    footerText: 'rgba(39,39,39,0.85)',
  },
  loss: {
    strip: '#8F897D',
    badge: '#66615C',
    stamp: '#66615C',
    accentBase: '#66615C',
    footerTop: '#D8D0C0',
    footerBottom: '#C2B9A5',
    footerText: 'rgba(39,39,39,0.85)',
  },
  unknown: {
    strip: '#9A948A',
    badge: '#8A8A8A',
    stamp: null,
    accentBase: '#8A8A8A',
    footerTop: '#D8D3C8',
    footerBottom: '#C4BEAF',
    footerText: 'rgba(39,39,39,0.85)',
  },
};

// ── 几何常量 ──
const CARD_X = 24;
const CARD_Y = 24;
const CARD_W = BATTLE_SHARE_W - CARD_X * 2; // 732
const CARD_H = BATTLE_SHARE_H - CARD_Y * 2; // 1032
const CARD_R = 28;
/** 内容左右缘（卡内 40px） */
const PAD_X = CARD_X + 40; // 64
const CONTENT_R = BATTLE_SHARE_W - PAD_X; // 716
const CONTENT_W = CONTENT_R - PAD_X; // 652
/** 左缘结果色条宽 */
const STRIP_W = 5;
/** 底部页脚带高 */
const FOOTER_H = 92;
const FOOTER_Y = CARD_Y + CARD_H - FOOTER_H;
/** 数据带高（锚定页脚带上方；无数据时不画） */
const STATS_BAND_H = 150;
const STATS_BAND_Y = FOOTER_Y - STATS_BAND_H;

export interface BattleShareRenderInput {
  digest: BattleDigest;
  review?: BattleReview | null;
  /** 可选：公开分享页二维码内容（P4 接入后传入）；缺省时二维码兜底指向站点首页（固定模板）。 */
  qrUrl?: string | null;
}

export interface BattleShareHighlights {
  headline: string;
  bullets: ShareSection['bullets'];
  /** 来源：AI 生成（校验通过的 review.share）还是确定性回退。 */
  source: 'ai' | 'deterministic';
}

/** 选分享亮点：校验通过的 review.share 优先；无效/空回退确定性文案（只取 digest 事实）。 */
export function battleShareHighlightsOf(digest: BattleDigest, review?: BattleReview | null): BattleShareHighlights {
  const share = review?.share;
  if (review && share && share.headline && share.bullets.length > 0) {
    return { headline: share.headline, bullets: share.bullets, source: 'ai' };
  }
  const det = buildDeterministicShare(digest);
  return { headline: det.headline, bullets: det.bullets, source: 'deterministic' };
}

/** 分享图文件名（含时间戳）。 */
export function battleShareImageFileName(now = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `loyshowdown_battle_${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.png`;
}

// ── 文本 / 图形小工具 ──

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function clipText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  const chars = Array.from(text);
  if (ctx.measureText(text).width <= maxW) return text;
  let out = '';
  for (const ch of chars) {
    if (ctx.measureText(`${out}${ch}…`).width > maxW) break;
    out += ch;
  }
  return out ? `${out}…` : '…';
}

/** 按宽度换行（最多 maxLines 行；末行超出加省略号）。返回实际绘制的行。 */
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const chars = Array.from(text);
  const lines: string[] = [];
  let cur = '';
  for (const ch of chars) {
    if (ch === '\n') {
      lines.push(cur);
      cur = '';
      if (lines.length >= maxLines) break;
      continue;
    }
    if (ctx.measureText(`${cur}${ch}`).width > maxW && cur) {
      lines.push(cur);
      cur = ch;
      if (lines.length >= maxLines) break;
    } else {
      cur += ch;
    }
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length === maxLines && chars.join('').length > lines.join('').length) {
    const last = lines[maxLines - 1] ?? '';
    lines[maxLines - 1] = clipText(ctx, `${last}…`, maxW);
  }
  return lines;
}

/**
 * 去掉要点文本里与回合徽章重复的「R{n}」前缀（LLM/确定性文案常自带，画在徽章旁会读两遍；
 * 实机数据出现过「R15 R15椰浆布丁…」双前缀，故循环剥离）。
 * 只在能与徽章回合对上时剥离：`R15…` 须精确等于徽章回合；裸数字前缀须后随分隔符才剥。
 */
function stripTurnPrefix(text: string, turn: number | null | undefined): string {
  if (turn == null) return text;
  let out = text;
  for (;;) {
    const m = out.match(new RegExp(`^R${turn}(?![0-9])`));
    if (m) {
      out = out.slice(m[0].length).replace(/^[\s:：、，.。]+/, '');
      continue;
    }
    const b = out.match(new RegExp(`^${turn}(?=\\s|[：:、，.。])`));
    if (b) {
      out = out.slice(b[0].length).replace(/^[\s:：、，.。]+/, '');
      continue;
    }
    break;
  }
  return out;
}

// ── 立绘解析（图鉴 family_id/form_id → 立绘缩略图链 → 头像 → 属性色首字） ──

interface PetVisual {
  sprite: HTMLImageElement | null;
  /** 主/副属性键（用于首字占位底色；可为空） */
  types: string[];
}

function spriteCandidates(family: PetFamily | null, form: PetFormEntry | null, petName: string): string[] {
  const urls = family && form ? petSpriteUrlChain(family.name, form, true) : [];
  for (const head of [family && form ? petHeadUrl(family.name, form) : null, petAvatarUrlByPetName(petName)]) {
    if (head && !urls.includes(head)) urls.push(head);
  }
  return urls;
}

/** 并行解析一侧阵容的立绘（不猜图：全链失败留 null，绘制层回退属性色首字）。 */
async function loadPetVisuals(pets: BattleDigestTeamPet[], families: PetFamily[]): Promise<PetVisual[]> {
  return Promise.all(
    pets.map(async (pet) => {
      const family =
        (pet.family_id != null ? families.find((f) => f.id === pet.family_id) : undefined) ?? familyByName(pet.name);
      const form = family ? familyFormById(family, pet.form_id) : null;
      const loaded = await loadFirstAvailable(spriteCandidates(family, form, pet.name), SPRITE_SLOT_BUDGET_MS);
      const types =
        form
          ? [form.primaryType, form.secondaryType].filter((v): v is string => Boolean(v))
          : [];
      return { sprite: loaded?.img ?? null, types };
    }),
  );
}

// ── 区块绘制 ──

/** 阵亡标注红（死亡语义，官方历史战绩无对应色；区别于结果主题色） */
const KO_RED = '#C0574F';

function drawResultBadge(ctx: CanvasRenderingContext2D, result: BattleDigest['result']): void {
  const label = result === 'win' ? '胜利' : result === 'loss' ? '失败' : '未判定';
  ctx.font = `700 28px ${FONT_STACK}`;
  const w = Math.max(112, ctx.measureText(label).width + 48);
  roundRectPath(ctx, PAD_X, 62, w, 52, 26);
  ctx.fillStyle = RESULT_THEMES[result].badge;
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, PAD_X + w / 2, 62 + 27);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

/** 单只精灵小卡：立绘（阵亡置灰）+ 名字 + 状态角标（阵亡 R{n} / 未上场）。 */
function drawPetTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  pet: BattleDigestTeamPet,
  visual: PetVisual,
): void {
  const unplayed = pet.appeared === false;
  const ko = !unplayed && pet.faint_turn != null;
  ctx.save();
  if (unplayed) ctx.globalAlpha = 0.45;
  roundRectPath(ctx, x, y, w, h, 14);
  ctx.fillStyle = TILE_BG;
  ctx.fill();

  const cx = x + w / 2;
  const artBox = 80;
  const artY = y + 9;
  const sprite = visual.sprite;
  if (sprite) {
    // 阵亡置灰（WebView2/Chrome 支持 filter；不支持时仅由角标承载信息，可接受降级）
    if (ko) ctx.filter = 'grayscale(1)';
    const scale = Math.min(artBox / sprite.naturalWidth, artBox / sprite.naturalHeight);
    const dw = sprite.naturalWidth * scale;
    const dh = sprite.naturalHeight * scale;
    ctx.drawImage(sprite, cx - dw / 2, artY + (artBox - dh) / 2, dw, dh);
    ctx.filter = 'none';
  } else {
    // 属性色首字占位（同阵容分享卡回退样式；不猜图，L1-019）
    const tc = getTypeColor(visual.types[0] ?? 'normal');
    ctx.fillStyle = tc.background;
    roundRectPath(ctx, cx - 32, artY + 8, 64, 64, 13);
    ctx.fill();
    ctx.fillStyle = tc.color;
    ctx.font = `700 30px ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pet.name.charAt(0), cx, artY + 8 + 33);
  }

  // 名字
  ctx.fillStyle = ko ? TEXT_SECONDARY : TEXT_PRIMARY;
  ctx.font = `600 16px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(clipText(ctx, pet.name, w - 12), cx, artY + artBox + 15);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // 状态角标（只在有观测时标注：阵亡 = faint_turn 有值；未上场 = appeared === false）
  ctx.textAlign = 'center';
  if (ko) {
    ctx.fillStyle = KO_RED;
    ctx.font = `600 11px ${FONT_STACK}`;
    ctx.fillText(`阵亡 R${pet.faint_turn}`, cx, y + h - 10);
  } else if (unplayed) {
    ctx.fillStyle = TEXT_TERTIARY;
    ctx.font = `400 11px ${FONT_STACK}`;
    ctx.fillText('未上场', cx, y + h - 10);
  }
  ctx.textAlign = 'left';
  ctx.restore();
}

/** 一侧阵容：标签行（含实际出场顺序）+ 一排 6 格立绘小卡。返回区块底 y。 */
function drawTeamSection(
  ctx: CanvasRenderingContext2D,
  y: number,
  label: string,
  pets: BattleDigestTeamPet[],
  visuals: PetVisual[],
  appearanceOrder: string[],
  basis: BattleDigest['appearance_order']['basis'],
): number {
  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `700 21px ${FONT_STACK}`;
  ctx.fillText(label, PAD_X, y);
  ctx.fillStyle = TEXT_TERTIARY;
  ctx.font = `400 15px ${FONT_STACK}`;
  ctx.textAlign = 'right';
  const orderText =
    basis === 'none' || appearanceOrder.length === 0 ? '实际出场：未观测' : `实际出场：${appearanceOrder.join(' → ')}`;
  ctx.fillText(clipText(ctx, orderText, 460), CONTENT_R, y);
  ctx.textAlign = 'left';

  if (pets.length === 0) {
    ctx.fillStyle = TEXT_TERTIARY;
    ctx.font = `400 18px ${FONT_STACK}`;
    ctx.fillText('阵容未采集', PAD_X, y + 40);
    return y + 56;
  }
  const tilesY = y + 12;
  const gap = 10;
  const tileW = (CONTENT_W - gap * 5) / 6;
  const tileH = 140;
  pets.slice(0, 6).forEach((pet, i) => {
    drawPetTile(ctx, PAD_X + i * (tileW + gap), tilesY, tileW, tileH, pet, visuals[i] ?? { sprite: null, types: [] });
  });
  return tilesY + tileH;
}

/**
 * 本局亮点：小节标题 + 来源标注 → 大标题（≤2 行）→ 带 R 徽章要点（≤3 条）。
 * bottomCap = 内容允许的最低 y（数据带顶），放不下的要点整条跳过，保证不压带。
 */
function drawHighlights(
  ctx: CanvasRenderingContext2D,
  y: number,
  highlights: BattleShareHighlights,
  accent: string,
  bottomCap: number,
): number {
  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `700 21px ${FONT_STACK}`;
  ctx.fillText('本局亮点', PAD_X, y);
  ctx.fillStyle = TEXT_TERTIARY;
  ctx.font = `400 15px ${FONT_STACK}`;
  ctx.textAlign = 'right';
  ctx.fillText(highlights.source === 'ai' ? 'AI 生成 · 推断' : '确定性摘要', CONTENT_R, y);
  ctx.textAlign = 'left';

  // 大标题（修复 v1 叠字：首行基线与节标题拉开 46px）
  let curY = y + 46;
  const accentDeep = rgbCss(mixRgb(hexToRgb(accent), [0, 0, 0], 0.45));
  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `700 32px ${FONT_STACK}`;
  for (const line of wrapLines(ctx, highlights.headline, CONTENT_W, 2)) {
    ctx.fillText(line, PAD_X, curY);
    curY += 44;
  }
  curY += 8;

  ctx.font = `400 20px ${FONT_STACK}`;
  for (const b of highlights.bullets.slice(0, 3)) {
    const turn = b.evidence?.[0]?.turn ?? null;
    const text = stripTurnPrefix(b.text, turn);
    let textX = PAD_X;
    if (turn != null) {
      roundRectPath(ctx, PAD_X, curY - 17, 42, 24, 8);
      ctx.fillStyle = ACCENT_SOFT;
      ctx.fill();
      ctx.fillStyle = accentDeep;
      ctx.font = `700 14px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`R${turn}`, PAD_X + 21, curY - 4);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      textX = PAD_X + 54;
    }
    const lines = wrapLines(ctx, text, CONTENT_R - textX, 2);
    if (lines.length === 0 || curY + lines.length * 28 > bottomCap) break;
    ctx.fillStyle = TEXT_PRIMARY;
    ctx.font = `400 20px ${FONT_STACK}`;
    for (const line of lines) {
      ctx.fillText(line, textX, curY);
      curY += 28;
    }
    curY += 16;
  }
  return curY;
}

function rgbCss(rgb: [number, number, number]): string {
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

/**
 * 全宽数据带（ADR-077 暖深色块）：伤害对比条（我方主题色 / 对手中性）+ 击杀行。
 * 全部值缺观测时整带不画（返回 false）。
 */
function drawStatsBand(ctx: CanvasRenderingContext2D, digest: BattleDigest, accent: string): boolean {
  const dmgMy = digest.stats.damage_dealt.my;
  const dmgOpp = digest.stats.damage_dealt.opp;
  const koMy = digest.stats.kos.my;
  const koOpp = digest.stats.kos.opp;
  const hasDamage = dmgMy !== null || dmgOpp !== null;
  const hasKo = koMy !== null || koOpp !== null;
  if (!hasDamage && !hasKo) return false;

  ctx.fillStyle = BAND_DEEP;
  ctx.fillRect(CARD_X, STATS_BAND_Y, CARD_W, STATS_BAND_H);

  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `700 20px ${FONT_STACK}`;
  ctx.fillText('亮点数据', PAD_X, STATS_BAND_Y + 30);

  const barMaxW = CONTENT_W;
  const drawDamageRow = (label: string, value: number | null, baseY: number, color: string): void => {
    ctx.fillStyle = TEXT_SECONDARY;
    ctx.font = `400 15px ${FONT_STACK}`;
    ctx.fillText(label, PAD_X, baseY);
    ctx.fillStyle = TEXT_PRIMARY;
    ctx.font = `700 20px ${FONT_STACK}`;
    ctx.textAlign = 'right';
    ctx.fillText(value !== null ? String(value) : '—', CONTENT_R, baseY);
    ctx.textAlign = 'left';
    const max = Math.max(dmgMy ?? 0, dmgOpp ?? 0, 1);
    const w = value !== null ? Math.max(6, (value / max) * barMaxW) : barMaxW;
    ctx.fillStyle = value !== null ? color : 'rgba(61,50,41,0.15)';
    roundRectPath(ctx, PAD_X, baseY + 9, w, 12, 6);
    ctx.fill();
  };
  if (hasDamage) {
    drawDamageRow('我方总伤害', dmgMy, STATS_BAND_Y + 56, accent);
    // 行距 38：下一行标签文字顶（基线−14）不碰上一行伤害条底（+21）（2026-12-18 用户反馈重叠后全面复核）
    drawDamageRow('对手总伤害', dmgOpp, STATS_BAND_Y + 94, 'rgba(61,50,41,0.35)');
  }

  if (hasKo) {
    // 基线 = 带顶 +138：与对手伤害条底（+115）留 6px 净空，不压条
    const koBaseY = STATS_BAND_Y + 138;
    ctx.fillStyle = TEXT_SECONDARY;
    ctx.font = `400 15px ${FONT_STACK}`;
    ctx.fillText('击杀', PAD_X, koBaseY);
    let kx = PAD_X + ctx.measureText('击杀').width + 14;
    ctx.fillStyle = TEXT_PRIMARY;
    ctx.font = `700 19px ${FONT_STACK}`;
    const segMy = `我方 ${koMy ?? '—'}`;
    ctx.fillText(segMy, kx, koBaseY);
    kx += ctx.measureText(segMy).width + 10;
    ctx.fillStyle = TEXT_TERTIARY;
    ctx.font = `400 15px ${FONT_STACK}`;
    ctx.fillText('·', kx, koBaseY);
    kx += ctx.measureText('·').width + 10;
    ctx.fillStyle = TEXT_PRIMARY;
    ctx.font = `700 19px ${FONT_STACK}`;
    ctx.fillText(`对手 ${koOpp ?? '—'}`, kx, koBaseY);
  }
  return true;
}

async function loadQr(qrUrl: string): Promise<HTMLImageElement | null> {
  try {
    const dataUrl = await QRCode.toDataURL(qrUrl, {
      margin: 0,
      width: 180,
      color: { dark: '#1A1F36', light: '#FFFFFF' },
    });
    return await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  } catch {
    return null;
  }
}

/**
 * 大字「胜/败」印章水印（官方历史战绩的签名元素，2026-12-18 用户要求对齐）：
 * 圆角印框 + 单字，结果主题色低透明度，画在内容层之下（亮点区右侧留白带）。
 * 未判定局不画（没有对应的官方样式，不编造）。
 */
function drawResultStamp(ctx: CanvasRenderingContext2D, result: BattleDigest['result']): void {
  const color = RESULT_THEMES[result].stamp;
  if (!color) return;
  ctx.save();
  ctx.globalAlpha = 0.1;
  ctx.translate(560, 668);
  ctx.rotate((-9 * Math.PI) / 180);
  ctx.strokeStyle = color;
  ctx.lineWidth = 7;
  roundRectPath(ctx, -112, -112, 224, 224, 30);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = `700 150px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(result === 'win' ? '胜' : '败', 0, 10);
  ctx.restore();
}

/**
 * 底部品牌渐变页脚带（配色随结果主题，浅底深字同官方横条语言）。
 * 二维码是固定模板的一部分：有公开分享链接时指向本局详情（提示「扫码看本局详情」），
 * 没有时兜底指向站点首页（提示「扫码了解更多」）；二维码加载失败才回退「对局总结」文字。
 */
function drawFooterBand(
  ctx: CanvasRenderingContext2D,
  theme: (typeof RESULT_THEMES)[BattleDigest['result']],
  qrImg: HTMLImageElement | null,
  qrHint: string | null,
): void {
  const grad = ctx.createLinearGradient(0, FOOTER_Y, 0, FOOTER_Y + FOOTER_H);
  grad.addColorStop(0, theme.footerTop);
  grad.addColorStop(1, theme.footerBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(CARD_X, FOOTER_Y, CARD_W, FOOTER_H);

  ctx.fillStyle = theme.footerText;
  ctx.font = `600 17px ${FONT_STACK}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(SITE_LINK_TEXT, PAD_X, FOOTER_Y + FOOTER_H / 2);

  if (qrImg) {
    const box = 72;
    const boxX = CARD_X + CARD_W - 40 - box;
    const boxY = FOOTER_Y + (FOOTER_H - box) / 2;
    ctx.fillStyle = '#FFFFFF';
    roundRectPath(ctx, boxX, boxY, box, box, 10);
    ctx.fill();
    ctx.drawImage(qrImg, boxX + 5, boxY + 5, box - 10, box - 10);
    ctx.fillStyle = theme.footerText;
    ctx.font = `400 14px ${FONT_STACK}`;
    ctx.textAlign = 'right';
    ctx.fillText(qrHint ?? '扫码看本局详情', boxX - 14, FOOTER_Y + FOOTER_H / 2);
    ctx.textAlign = 'left';
  } else {
    ctx.font = `400 15px ${FONT_STACK}`;
    ctx.textAlign = 'right';
    ctx.fillText('对局总结', CONTENT_R, FOOTER_Y + FOOTER_H / 2);
    ctx.textAlign = 'left';
  }
  ctx.textBaseline = 'alphabetic';
}

/**
 * 渲染对局分享图（780×1080 逻辑，导出 ×2）。
 *
 * 内部图片全部同源/数据 URL 加载，保证 toBlob/toDataURL 不受跨域污染。
 */
export async function renderBattleShareCanvas(input: BattleShareRenderInput): Promise<HTMLCanvasElement> {
  const { digest } = input;
  const canvas = document.createElement('canvas');
  canvas.width = BATTLE_SHARE_W * BATTLE_SHARE_SCALE;
  canvas.height = BATTLE_SHARE_H * BATTLE_SHARE_SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  ctx.scale(BATTLE_SHARE_SCALE, BATTLE_SHARE_SCALE);

  // 图鉴 + 双方立绘（目录不可用时留空 → 属性色首字占位，不猜图）
  let families: PetFamily[] = [];
  try {
    families = await loadPetCatalog();
  } catch {
    families = [];
  }
  const [myVisuals, oppVisuals] = await Promise.all([
    loadPetVisuals(digest.teams.my, families),
    loadPetVisuals(digest.teams.opp, families),
  ]);
  // 结果主题（官方历史战绩配色，2026-12-18 用户要求对齐）：胜=琥珀金/印章橙，败=暖灰，未判定=中性灰
  const theme = RESULT_THEMES[digest.result];
  const accent = theme.accentBase;

  // 二维码固定模板（2026-12-18 用户要求：不分胜负/分享与否，卡面结构一致）：
  // 有公开分享链接 → 本局详情；无 → 站点首页兜底（不编造详情链接，L1-019）
  const qrImg = await loadQr(input.qrUrl ?? SITE_QR_FALLBACK_URL);
  const qrHint = input.qrUrl ? '扫码看本局详情' : '扫码了解更多';

  // 底图 + 卡体（裁剪到圆角内，左缘条/数据带/页脚带自动收进圆角）
  ctx.fillStyle = BG_CREAM;
  ctx.fillRect(0, 0, BATTLE_SHARE_W, BATTLE_SHARE_H);
  ctx.save();
  roundRectPath(ctx, CARD_X, CARD_Y, CARD_W, CARD_H, CARD_R);
  ctx.fillStyle = CARD_BG;
  ctx.fill();
  ctx.clip();

  // 左缘结果色条
  ctx.fillStyle = theme.strip;
  ctx.fillRect(CARD_X, CARD_Y, STRIP_W, CARD_H);

  // 大字「胜/败」印章水印（官方签名元素，画在内容层之下）
  drawResultStamp(ctx, digest.result);

  // 顶部：结果徽章 + 品牌 + 元信息
  drawResultBadge(ctx, digest.result);
  ctx.fillStyle = TEXT_SECONDARY;
  ctx.font = `700 24px ${FONT_STACK}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  ctx.fillText(BRAND_TEXT, CONTENT_R, 62 + 26);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const metaParts: string[] = [`共 ${digest.total_turns} 回合`];
  if (digest.duration_s !== null) metaParts.push(`${digest.duration_s} 秒`);
  if (digest.battle_ref.match_type) metaParts.push(digest.battle_ref.match_type);
  if (digest.battle_ref.ended_at) {
    const d = new Date(digest.battle_ref.ended_at);
    if (!Number.isNaN(d.getTime())) {
      metaParts.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
    }
  }
  ctx.fillStyle = TEXT_SECONDARY;
  ctx.font = `400 18px ${FONT_STACK}`;
  ctx.fillText(clipText(ctx, metaParts.join(' · '), 620), PAD_X, 152);

  // 双方阵容（真立绘小卡；两队间 24px，标签行文字顶不贴上一队卡底）
  let y = 192;
  y = drawTeamSection(ctx, y, '我方', digest.teams.my, myVisuals, digest.appearance_order.my, digest.appearance_order.basis);
  y = drawTeamSection(ctx, y + 24, '对手', digest.teams.opp, oppVisuals, digest.appearance_order.opp, digest.appearance_order.basis);

  // 本局亮点（底部不超过数据带顶 - 24）
  const highlights = battleShareHighlightsOf(digest, input.review);
  const statsDrawn = drawStatsVisible(digest);
  const cap = (statsDrawn ? STATS_BAND_Y : FOOTER_Y) - 24;
  drawHighlights(ctx, y + 26, highlights, accent, cap);

  // 数据带（有观测才画）+ 页脚带
  if (statsDrawn) drawStatsBand(ctx, digest, accent);
  drawFooterBand(ctx, theme, qrImg, qrHint);

  ctx.restore();
  return canvas;
}

/** 数据带是否可见（与 drawStatsBand 的判定保持一致：伤害/击杀任一有观测）。 */
function drawStatsVisible(digest: BattleDigest): boolean {
  return (
    digest.stats.damage_dealt.my !== null ||
    digest.stats.damage_dealt.opp !== null ||
    digest.stats.kos.my !== null ||
    digest.stats.kos.opp !== null
  );
}
