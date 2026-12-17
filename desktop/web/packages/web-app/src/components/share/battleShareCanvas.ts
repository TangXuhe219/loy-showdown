// @theme-fixed: 分享卡固定视觉语言（离屏 Canvas 导出，var() 不可用；同 lineupShareCanvas 先例 ADR-274 §9.12）
/**
 * 对局概况分享卡 Canvas 渲染器（ADR-493 D4）
 *
 * 数据口径：
 * - 事实字段（阵容/实际出场/回合/统计）全部来自 `battle_digest/v1`；
 * - 亮点优先用校验通过的 `review.share`（LLM 只做选择与压缩），无有效 review 时回退
 *   `buildDeterministicShare(digest)` 确定性文案；
 * - 来源在卡面上显式标注（「AI 生成·推断」/「确定性摘要」），不把推断伪装成实测；
 * - 卡面默认不展示玩家昵称（双方统称我方/对手），保护第三方信息。
 *
 * 版式（逻辑 780×1080，导出 ×2 → 1560×2160，3:4 竖版适合手机分享）：
 *   顶部品牌条 + 结果徽章/模式/回合数/日期
 *   → 双方阵容（上场高亮/未上场灰显）+ 实际出场顺序
 *   → 本局亮点（标题 + 1~3 条带 R 回合锚点的要点）
 *   → 亮点数据（有观测才显示：伤害合计/击杀/在场回合）
 *   → 底部品牌 + 站点链接（可选二维码；P4 分享链接接入后启用）
 *
 * ✅ 符合 L1-003（渲染纯逻辑在此）、L1-019（缺失不编造）、L2-018（复用品牌视觉/令牌先例）
 */
import QRCode from 'qrcode';
import type { BattleDigest, BattleDigestTeamPet } from '../../core/battleDigest';
import { buildDeterministicShare, type BattleReview, type ShareSection } from '../../core/battleReview';

export const BATTLE_SHARE_W = 780;
export const BATTLE_SHARE_H = 1080;
export const BATTLE_SHARE_SCALE = 2;

/** 分享图设计常量（离屏画布固定视觉语言；与 lineupShareCanvas 同色系） */
const BG_CREAM = '#F5F0E6';
const CARD_BG = '#FAF6EE';
const CARD_BORDER = '#E8DCC8';
const TEXT_PRIMARY = '#3D3229';
const TEXT_SECONDARY = 'rgba(61,50,41,0.66)';
const TEXT_TERTIARY = 'rgba(61,50,41,0.45)';
const ACCENT = '#C67B47';
const ACCENT_SOFT = '#F1E3D3';
const RESULT_WIN = '#4E8D7C';
const RESULT_LOSS = '#C0574F';
const RESULT_UNKNOWN = '#8A8A8A';
const SITE_LINK_TEXT = 'www.loyshowdown.com';
const BRAND_TEXT = 'Loy Showdown';
const FONT_STACK = '"Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

export interface BattleShareRenderInput {
  digest: BattleDigest;
  review?: BattleReview | null;
  /** 可选：公开分享页二维码内容（P4 接入后传入；缺省不画二维码）。 */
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

function drawResultBadge(ctx: CanvasRenderingContext2D, result: BattleDigest['result']): void {
  const label = result === 'win' ? '胜利' : result === 'loss' ? '失败' : '未判定';
  const color = result === 'win' ? RESULT_WIN : result === 'loss' ? RESULT_LOSS : RESULT_UNKNOWN;
  ctx.font = `700 30px ${FONT_STACK}`;
  const w = Math.max(104, ctx.measureText(label).width + 44);
  roundRectPath(ctx, 56, 58, w, 52, 26);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 56 + w / 2, 84);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

function drawTeamRow(
  ctx: CanvasRenderingContext2D,
  y: number,
  label: string,
  team: BattleDigestTeamPet[],
  appearanceOrder: string[],
  basis: BattleDigest['appearance_order']['basis'],
): number {
  ctx.fillStyle = TEXT_SECONDARY;
  ctx.font = `600 22px ${FONT_STACK}`;
  ctx.fillText(label, 56, y);
  ctx.fillStyle = TEXT_TERTIARY;
  ctx.font = `400 18px ${FONT_STACK}`;
  const orderText =
    basis === 'none'
      ? '实际出场：未观测'
      : appearanceOrder.length > 0
        ? `实际出场：${appearanceOrder.join(' → ')}`
        : '实际出场：未观测';
  ctx.fillText(clipText(ctx, orderText, 620), 130, y);

  const startY = y + 18;
  if (team.length === 0) {
    ctx.fillStyle = TEXT_TERTIARY;
    ctx.font = `400 20px ${FONT_STACK}`;
    ctx.fillText('阵容未采集', 56, startY + 32);
    return startY + 54;
  }
  const gap = 10;
  const perRow = 3;
  const chipW = (668 - gap * (perRow - 1)) / perRow;
  const chipH = 52;
  team.forEach((pet, i) => {
    const col = i % perRow;
    const row = Math.floor(i / perRow);
    const x = 56 + col * (chipW + gap);
    const yy = startY + row * (chipH + gap);
    const unplayed = pet.appeared === false;
    roundRectPath(ctx, x, yy, chipW, chipH, 14);
    ctx.fillStyle = unplayed ? 'rgba(61,50,41,0.05)' : CARD_BG;
    ctx.fill();
    ctx.strokeStyle = unplayed ? CARD_BORDER : ACCENT_SOFT;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = unplayed ? TEXT_TERTIARY : TEXT_PRIMARY;
    ctx.font = `600 20px ${FONT_STACK}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(clipText(ctx, pet.name, chipW - 28 - (unplayed ? 42 : 0)), x + 14, yy + chipH / 2);
    if (unplayed) {
      ctx.fillStyle = TEXT_TERTIARY;
      ctx.font = `400 13px ${FONT_STACK}`;
      ctx.textAlign = 'right';
      ctx.fillText('未上场', x + chipW - 12, yy + chipH / 2);
      ctx.textAlign = 'left';
    }
    ctx.textBaseline = 'alphabetic';
  });
  const rows = Math.ceil(team.length / perRow);
  return startY + rows * (chipH + gap) + 8;
}

function drawHighlights(
  ctx: CanvasRenderingContext2D,
  y: number,
  highlights: BattleShareHighlights,
): number {
  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `700 24px ${FONT_STACK}`;
  ctx.fillText('本局亮点', 56, y);
  ctx.fillStyle = TEXT_TERTIARY;
  ctx.font = `400 16px ${FONT_STACK}`;
  ctx.textAlign = 'right';
  ctx.fillText(highlights.source === 'ai' ? 'AI 生成·推断' : '确定性摘要', 724, y);
  ctx.textAlign = 'left';

  let curY = y + 22;
  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `600 28px ${FONT_STACK}`;
  ctx.fillText(clipText(ctx, highlights.headline, 660), 56, curY);
  curY += 34;
  ctx.font = `400 21px ${FONT_STACK}`;
  highlights.bullets.slice(0, 3).forEach((b) => {
    const turn = b.evidence?.[0]?.turn;
    let textX = 56;
    if (turn != null) {
      roundRectPath(ctx, 56, curY - 20, 42, 26, 8);
      ctx.fillStyle = ACCENT_SOFT;
      ctx.fill();
      ctx.fillStyle = ACCENT;
      ctx.font = `700 15px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.fillText(`R${turn}`, 77, curY - 2);
      ctx.textAlign = 'left';
      textX = 108;
    }
    ctx.fillStyle = TEXT_PRIMARY;
    ctx.font = `400 21px ${FONT_STACK}`;
    const lines = wrapLines(ctx, b.text, 724 - textX, 2);
    lines.forEach((line, i) => {
      if (i > 0) curY += 27;
      ctx.fillText(line, textX, curY);
    });
    curY += 34;
  });
  return curY;
}

function drawStats(ctx: CanvasRenderingContext2D, y: number, digest: BattleDigest): number {
  const items: Array<{ label: string; value: string }> = [];
  if (digest.stats.damage_dealt.my !== null) items.push({ label: '我方总伤害', value: String(digest.stats.damage_dealt.my) });
  if (digest.stats.damage_dealt.opp !== null) items.push({ label: '对手总伤害', value: String(digest.stats.damage_dealt.opp) });
  if (digest.stats.kos.my !== null) items.push({ label: '我方击杀', value: String(digest.stats.kos.my) });
  if (digest.stats.kos.opp !== null) items.push({ label: '对手击杀', value: String(digest.stats.kos.opp) });
  if (items.length === 0) return y;
  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `700 24px ${FONT_STACK}`;
  ctx.fillText('亮点数据', 56, y);
  let curY = y + 16;
  const cols = Math.min(4, items.length);
  const colW = 668 / cols;
  items.slice(0, 4).forEach((it, i) => {
    const x = 56 + i * colW;
    ctx.fillStyle = TEXT_TERTIARY;
    ctx.font = `400 16px ${FONT_STACK}`;
    ctx.fillText(it.label, x, curY + 22);
    ctx.fillStyle = TEXT_PRIMARY;
    ctx.font = `700 30px ${FONT_STACK}`;
    ctx.fillText(it.value, x, curY + 58);
  });
  return curY + 78;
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

export async function renderBattleShareCanvas(input: BattleShareRenderInput): Promise<HTMLCanvasElement> {
  const { digest } = input;
  const canvas = document.createElement('canvas');
  canvas.width = BATTLE_SHARE_W * BATTLE_SHARE_SCALE;
  canvas.height = BATTLE_SHARE_H * BATTLE_SHARE_SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  ctx.scale(BATTLE_SHARE_SCALE, BATTLE_SHARE_SCALE);

  ctx.fillStyle = BG_CREAM;
  ctx.fillRect(0, 0, BATTLE_SHARE_W, BATTLE_SHARE_H);

  // 主卡片
  roundRectPath(ctx, 32, 32, BATTLE_SHARE_W - 64, BATTLE_SHARE_H - 64, 28);
  ctx.fillStyle = CARD_BG;
  ctx.fill();
  ctx.strokeStyle = CARD_BORDER;
  ctx.lineWidth = 2;
  ctx.stroke();

  // 顶部：结果徽章 + 品牌/元信息
  drawResultBadge(ctx, digest.result);
  ctx.fillStyle = TEXT_PRIMARY;
  ctx.font = `700 26px ${FONT_STACK}`;
  ctx.fillText(BRAND_TEXT, 726 - ctx.measureText(BRAND_TEXT).width, 84);
  const metaParts: string[] = [];
  metaParts.push(`共 ${digest.total_turns} 回合`);
  if (digest.duration_s !== null) metaParts.push(`${digest.duration_s} 秒`);
  if (digest.battle_ref.match_type) metaParts.push(digest.battle_ref.match_type);
  if (digest.battle_ref.ended_at) {
    const d = new Date(digest.battle_ref.ended_at);
    if (!Number.isNaN(d.getTime())) {
      metaParts.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
    }
  }
  ctx.fillStyle = TEXT_SECONDARY;
  ctx.font = `400 19px ${FONT_STACK}`;
  ctx.fillText(clipText(ctx, metaParts.join(' · '), 520), 56, 136);

  let y = 178;
  y = drawTeamRow(ctx, y, '我方', digest.teams.my, digest.appearance_order.my, digest.appearance_order.basis);
  y = drawTeamRow(ctx, y, '对手', digest.teams.opp, digest.appearance_order.opp, digest.appearance_order.basis);
  y += 8;
  ctx.strokeStyle = CARD_BORDER;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(56, y);
  ctx.lineTo(724, y);
  ctx.stroke();
  y += 34;

  const highlights = battleShareHighlightsOf(digest, input.review);
  y = drawHighlights(ctx, y, highlights);
  if (y < 880) {
    y = drawStats(ctx, Math.min(y + 8, 880), digest);
  }

  // 底部品牌/链接 + 可选二维码
  const qrImg = input.qrUrl ? await loadQr(input.qrUrl) : null;
  const footerY = BATTLE_SHARE_H - 78;
  ctx.fillStyle = TEXT_TERTIARY;
  ctx.font = `400 17px ${FONT_STACK}`;
  ctx.fillText(SITE_LINK_TEXT, 56, footerY + 22);
  if (qrImg) {
    ctx.textAlign = 'right';
    ctx.fillStyle = TEXT_SECONDARY;
    ctx.font = `600 17px ${FONT_STACK}`;
    ctx.fillText('长按二维码看本局详情', 724 - 124, footerY + 22);
    ctx.textAlign = 'left';
    roundRectPath(ctx, 724 - 104, footerY - 30, 104, 104, 12);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.drawImage(qrImg, 724 - 96, footerY - 22, 88, 88);
  } else {
    ctx.textAlign = 'right';
    ctx.fillStyle = TEXT_TERTIARY;
    ctx.font = `400 17px ${FONT_STACK}`;
    ctx.fillText('对局总结', 724, footerY + 22);
    ctx.textAlign = 'left';
  }

  return canvas;
}
