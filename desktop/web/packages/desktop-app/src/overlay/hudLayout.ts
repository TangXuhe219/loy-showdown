// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * ADR-223 D1 三次修订（2026-10-30）· **战场 HUD 布局投影**（声明式，与同行
 * `battle_hud_layout.json` 同构：布局是数据、渲染器是薄的）。
 *
 * 职责边界：
 * - 本文件把 `BattleStateView` 投影成 §图元数组（panel / text / bar），文本**已本地化**、
 *   颜色取设计令牌对应值（`tokens.json` 语义色，硬编码仅限此处单点，页面不重复）；
 * - Rust `hud_native` 只按图元绘制，不读业务数据（双端可共用同一份布局描述）。
 *
 * 设计空间：`1920x1080`（渲染器按「窗口尺寸 / 设计尺寸」等比缩放，换分辨率不用改布局）。
 *
 * 信息块（对齐同类工具分区，但只放我们**有真值**的字段，不造假）：
 * - 左上·我方：出战名 / HP 绝对值 + 血条 / 速度 / 性格·个体 / buff·印记 chips
 * - 右上·敌方：出战名 / HP% + 血条 / 速度区间（E8，理论值带 `?`）/ 配置推断 / chips
 * - 底部·局势：回合 / 生命格 / 天气（中性事实，不猜身份）
 *
 * ✅ L1-003（UI 不算业务）/ L1-019（不确定值带 ?）/ L2-018（复用既有数据面，零新通道）
 */

import type { BattleStateView } from './OverlayRoot';
import { skillRegionsFor } from './hudSkillRegions.generated';
// ADR-351 P3 Batch C（2026-11-17）：B2 速度行 / B3 伤害折算 / B5 HP 拼串改消费
// PanelSnapshot/v2（Rust 单源直出；displayText.ts 本地副本已整文件删除）。
import { activeHpLine } from './panelSnapshot';

/** 单个绘制图元（与 Rust `hud_native::render` 一一对应）。 */
export type HudElement =
  | { kind: 'panel'; x: number; y: number; w: number; h: number; radius?: number; bg?: string; border?: string }
  | { kind: 'text'; x: number; y: number; w: number; h: number; text: string; color?: string; size?: number; bold?: boolean; align?: 'left' | 'center' }
  | { kind: 'bar'; x: number; y: number; w: number; h: number; radius?: number; pct: number; bg?: string; fg?: string };

export interface HudSnapshot {
  w: number;
  h: number;
  elements: HudElement[];
}

const DESIGN_W = 1920;
const DESIGN_H = 1080;

/** 语义色（与 tokens.json 的 surface/on-surface/success/outline 对齐；渲染侧不做语义映射）。 */
const C = {
  panelBg: '#0c1410e0',
  panelBorder: '#78c88c59',
  title: '#d8e8dc',
  body: '#cfe3d6',
  muted: '#9fb5a7',
  hpTrack: '#00000066',
  hpFill: '#6fcf83',
  hpWarn: '#e0b355',
  hpDanger: '#d96b6b',
} as const;

function hpColor(pct: number): string {
  if (pct <= 25) return C.hpDanger;
  if (pct <= 50) return C.hpWarn;
  return C.hpFill;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 我方块（左上，24px 边距，宽 336）。 */
function allyBlock(s: BattleStateView, t: (k: string) => string): HudElement[] {
  const my = s.my;
  const spectate = s.viewMode === 'spectate' || s.viewMode === 'unknown';
  const name = my.activeName || my.roster?.[0]?.name || '';
  const hpPct = my.hpMax > 0 ? clamp01(my.hp / my.hpMax) : clamp01(my.hpPct / 100);
  // ADR-351 B5：HP 全行改读快照 hpLine（Rust 单源成文）；缺席 ⇒ `—`。血条 pct 仍读
  // 数值 DTO（条形需要数值，快照 hpLine 是显示串——非拼串面，不在收敛范围）。
  const hpText = activeHpLine(s.protocol?.panel, 'my') ?? '—';
  const cur = my.roster?.find((r) => r.name && r.name === my.activeName) ?? my.roster?.[0];
  const speed = my.engineStats?.speed;
  const allyXY = boundXY('ally_panel', { x: 24, y: 24 });
  const els: HudElement[] = [
    { kind: 'panel', x: allyXY.x, y: allyXY.y, w: 336, h: 104, radius: 12, bg: C.panelBg, border: C.panelBorder },
    { kind: 'text', x: allyXY.x + 12, y: allyXY.y + 8, w: 230, h: 26, text: name || (spectate ? '—' : t('win_hud_side_mine')), color: C.title, size: 20, bold: true },
    { kind: 'text', x: allyXY.x + 244, y: allyXY.y + 10, w: 84, h: 22, text: hpText, color: C.title, size: 16, align: 'left' },
    { kind: 'bar', x: allyXY.x + 12, y: allyXY.y + 38, w: 312, h: 8, radius: 4, pct: hpPct, bg: C.hpTrack, fg: hpColor(hpPct * 100) },
    { kind: 'text', x: allyXY.x + 12, y: allyXY.y + 52, w: 160, h: 22, text: `${t('win_hud_speed')} ${speed && speed > 0 ? Math.round(speed) : '—'}`, color: C.body, size: 15 },
  ];
  if (!spectate && cur && (cur.natureName || cur.ivText)) {
    els.push({ kind: 'text', x: allyXY.x + 176, y: allyXY.y + 52, w: 148, h: 22, text: `${cur.natureName ?? ''} ${cur.ivText ?? ''}`.trim(), color: C.muted, size: 14 });
  }
  const chips = chipsText(s, 0);
  if (chips) els.push({ kind: 'text', x: allyXY.x + 12, y: allyXY.y + 76, w: 312, h: 20, text: chips, color: C.body, size: 14 });
  return els;
}

/** 敌方块（右上，宽 336）。 */
function enemyBlock(s: BattleStateView, t: (k: string) => string): HudElement[] {
  const en = s.enemy;
  const spectate = s.viewMode === 'spectate' || s.viewMode === 'unknown';
  const name = en.activeName || en.roster?.[0]?.name || '';
  const hpPct = clamp01(en.hpPct / 100);
  // ADR-351 B5：敌方 HP 全行改读快照 hpLine（百分比形态 + 冻结前缀，Rust 单源）。
  const hpText = activeHpLine(s.protocol?.panel, 'enemy') ?? '—';
  const enXY = boundXY('enemy_panel', { x: DESIGN_W - 360, y: 24 });
  const ex = enXY.x - (DESIGN_W - 360), ey = enXY.y - 24; // 相对缺省的平移量（子元素统一加）
  const els: HudElement[] = [
    { kind: 'panel', x: DESIGN_W - 360 + ex, y: 24 + ey, w: 336, h: 104, radius: 12, bg: C.panelBg, border: C.panelBorder },
    { kind: 'text', x: DESIGN_W - 348 + ex, y: 32 + ey, w: 220, h: 26, text: name || (spectate ? '—' : t('win_hud_side_enemy')), color: C.title, size: 20, bold: true },
    { kind: 'text', x: DESIGN_W - 120 + ex, y: 34 + ey, w: 84, h: 22, text: hpText, color: C.title, size: 16 },
    { kind: 'bar', x: DESIGN_W - 348 + ex, y: 62 + ey, w: 312, h: 8, radius: 4, pct: hpPct, bg: C.hpTrack, fg: hpColor(en.hpPct) },
    // ADR-351 B2：敌方速度区间全行改读快照 speedLine（含「速 」前缀，Rust 单源）；
    // 缺席 ⇒ unknown 渲染 `速度 —`。
    { kind: 'text', x: DESIGN_W - 348 + ex, y: 76 + ey, w: 190, h: 22, text: s.protocol?.panel?.enemySpeedLine ?? `${t('win_hud_speed')} —`, color: C.body, size: 15 },
  ];
  const infer = inferText(s, t);
  if (!spectate && infer) {
    els.push({ kind: 'text', x: DESIGN_W - 150 + ex, y: 76 + ey, w: 118, h: 22, text: infer, color: C.muted, size: 14 });
  }
  const chips = chipsText(s, 1);
  if (chips) els.push({ kind: 'text', x: DESIGN_W - 348 + ex, y: 100 + ey, w: 312, h: 20, text: chips, color: C.body, size: 14 });
  return els;
}

/** 底部局势条（中性事实）。 */
function bottomBar(s: BattleStateView, t: (k: string) => string): HudElement[] {
  const parts = [
    `${t('win_hud_turn')} ${s.turn ?? '—'}`,
    `${t('win_hud_lives')} ${s.my.aliveCount ?? '—'} : ${s.enemy.aliveCount ?? '—'}`,
  ];
  const weather = s.weather && s.weather !== 'none' ? String(t(`weather_${s.weather}`)) : '';
  if (weather && !weather.startsWith('weather_')) parts.push(weather);
  const text = parts.join('   |   ');
  const w = Math.max(240, text.length * 9 + 48);
  const bb = boundXY('bottom_bar', { x: (DESIGN_W - w) / 2, y: DESIGN_H - 72 });
  return [
    { kind: 'panel', x: bb.x, y: bb.y, w, h: 40, radius: 10, bg: C.panelBg, border: C.panelBorder },
    { kind: 'text', x: bb.x, y: bb.y + 10, w, h: 22, text, color: C.title, size: 16, align: 'center' },
  ];
}

/** 配置推断摘要（性格候选 + 个体区间；缺数据如实 `—`，不编）。
 * ★ ADR-351 B4 **待决**（P3 Batch C 登记）：本面 = 引擎信念包络（多解集），与快照
 * configRow（单配置五槽）语义不同——随 Android B4 待用户拍板后统一切换，勿在此消费。 */
function inferText(s: BattleStateView, t: (k: string) => string): string {
  const b = s.enemy?.belief;
  if (!b?.hasBelief) return '';
  const parts: string[] = [];
  const natures = b.configs?.natures ?? [];
  const seen = new Set<string>();
  for (const n of natures.slice(0, 2)) {
    const label = [n.increased, n.decreased].filter((x): x is string => !!x).join('/');
    if (label && !seen.has(label)) {
      seen.add(label);
      parts.push(label);
    }
  }
  if (parts.length === 0) return '';
  return `${t('win_hud_infer')}:${parts.join(' ')}`;
}

/** 场面 chips（引擎 buffChips + 状态异常 + 侧印记三源合并，与 BattleHud 同口径）。 */
function chipsText(s: BattleStateView, sideIdx: 0 | 1): string {
  type FieldPet = {
    name?: string;
    freeze?: number;
    buffs?: string[];
    buffChips?: Array<{ text?: string; stacks?: number }>;
  };
  type FieldSide = { pets?: FieldPet[]; pos_mark?: string; neg_mark?: string };
  const sides =
    ((s.supervision as { fieldState?: { sides?: FieldSide[] } } | undefined)?.fieldState?.sides) ?? [];
  const side = sides[sideIdx];
  const pets: FieldPet[] = side?.pets ?? [];
  const active = sideIdx === 0 ? s.my.activeName : s.enemy.activeName;
  const pet = pets.find((p) => p.name === active) ?? pets[0];
  if (!pet) return '';
  const out: string[] = [];
  for (const c of pet.buffChips ?? []) {
    if (!c.text) continue;
    out.push((c.stacks ?? 1) > 1 ? `${c.text}×${c.stacks}` : c.text);
  }
  for (const b of pet.buffs ?? []) out.push(b);
  if ((pet.freeze ?? 0) > 0) out.push(`冻结×${pet.freeze}`);
  const mark = sideIdx === 0 ? side?.pos_mark : side?.neg_mark;
  if (mark) out.push(String(mark));
  return out.join('  ');
}

/** 伤害区间 chips（**盖在游戏技能 UI 原本显示伤害的位置**，用户 2026-10-30 口径）。
 *
 * 位置 = 已标定 `skill_N_damage` 比例 × 设计空间（`hudSkillRegions.generated.ts`）。
 * ★ ADR-351 B3②（P3 Batch C）：数值口径改读快照 `damageHpMaxLines`（敌方 hpMax 折算
 * /hpMax 未知退百分比带 `%`/未收窄尾缀 `?`——全部 Rust 单源）；行序与镜像装配的
 * `my.skills` 序 1:1。快照缺席 / 行 `text = null` ⇒ 该 chip 不渲染（unknown 渲染，
 * 不回落本地折算副本——L1-016 禁第三副本）。
 */
function damageChips(s: BattleStateView): HudElement[] {
  const skills = s.my.skills ?? [];
  if (skills.length === 0) return [];
  const lines = s.protocol?.panel?.damageHpMaxLines ?? null;
  if (!lines) return [];
  const regions = skillRegionsFor(skills.length);
  const out: HudElement[] = [];
  for (let i = 0; i < Math.min(skills.length, regions.length, lines.length); i += 1) {
    const rg = regions[i];
    const text = lines[i]?.text ?? null;
    if (text == null) continue;
    const chip = boundXY(`damage_chip_${i + 1}`, {
      x: (rg.left + rg.width / 2) * DESIGN_W,
      y: (rg.top + rg.height / 2) * DESIGN_H,
    });
    const cx = chip.x;
    const cy = chip.y;
    const w = 104;
    const h = 26;
    out.push({ kind: 'panel', x: cx - w / 2, y: cy - h / 2, w, h, radius: 6, bg: '#0c1410e6', border: '#78c88c4d' });
    out.push({ kind: 'text', x: cx - w / 2, y: cy - h / 2 + 2, w, h: h - 2, text, color: C.title, size: 17, bold: true, align: 'center' });
  }
  return out;
}

/** 投影入口：`BattleStateView` → 渲染快照。 */
/** 布局绑定（hud_bindings.json，校准器产出；元素 → 游戏框比例 + 偏移）。
 *  存在绑定的元素用绑定定位，否则用代码缺省位——校准器改绑定即生效，无需改码。 */
interface HudBinding { region: string; rect: { l: number; t: number; w: number; h: number }; align: 'center' | 'topleft'; dx: number; dy: number }
let bindingsCache: Record<string, HudBinding> | null | undefined;
export async function loadHudBindings(): Promise<Record<string, HudBinding> | null> {
  if (bindingsCache !== undefined) return bindingsCache;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const dir = await invoke<string>('default_assets_config_dir');
    const text = await invoke<string>('load_region_config', { rootDir: dir, fileName: 'hud_bindings.json' });
    bindingsCache = (JSON.parse(text) as { bindings?: Record<string, HudBinding> }).bindings ?? null;
  } catch {
    bindingsCache = null; // 非 Tauri / 无文件：代码缺省位
  }
  return bindingsCache;
}
/** 同步取已加载绑定（未加载返回 null；OverlayRoot 挂载时先 loadHudBindings 一次）。 */
export function hudBindings(): Record<string, HudBinding> | null {
  return bindingsCache ?? null;
}
/** 绑定 → 设计空间坐标（元素中心或左上贴框，加偏移）。 */
function boundXY(key: string, fallback: { x: number; y: number }): { x: number; y: number } {
  const b = bindingsCache?.[key];
  if (!b) return fallback;
  const cx = b.align === 'center' ? (b.rect.l + b.rect.w / 2) * DESIGN_W : b.rect.l * DESIGN_W;
  const cy = b.align === 'center' ? (b.rect.t + b.rect.h / 2) * DESIGN_H : b.rect.t * DESIGN_H;
  return { x: cx + b.dx, y: cy + b.dy };
}

export function buildHudSnapshot(s: BattleStateView | null, t: (k: string) => string): HudSnapshot {
  if (!s) return { w: DESIGN_W, h: DESIGN_H, elements: [] };
  const elements: HudElement[] = [...allyBlock(s, t), ...enemyBlock(s, t), ...bottomBar(s, t), ...damageChips(s)];
  return { w: DESIGN_W, h: DESIGN_H, elements };
}
