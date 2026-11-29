// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * ADR-351 P3 Batch C（2026-11-17）· PanelSnapshot/v2 浮窗消费视图（纯函数、零 React）。
 *
 * 契约真相源 = `core/protocol-wire/src/panel_truth.rs`（serde camelCase）。本模块只做
 * 两件事（L1-003 收紧到「呈现层无语义推导」）：
 * 1. **容错解析**：主窗 mirror 装配的快照 JSON → 强类型视图（缺席/坏载荷/`{"error":…}`
 *    ⇒ `null`，消费端按 unknown 渲染、不崩、不回落本地推导副本——L1-016 禁第三副本）；
 * 2. **取数访问器**：HUD/技能池/回合面按「当前出战槽」取 hpLine 等字段的单一入口。
 *
 * 本模块**禁止**出现任何显示串拼装 / 折算 / 回退推导——句式与数值全部由 Rust 快照直出
 * （拍板1）。node --test 直接加载（tests/panelSnapshotView.test.ts），故不 import React。
 */

/** 单字段三态（`value = null` ⇒ unknown，`reason` 为机读短码）。 */
export interface PanelSourcedView<T> {
  value: T | null;
  source: string;
  reason: string | null;
}

/** B3：单条伤害折算显示行（`text = null` = 该行不显示——调用方跳过）。 */
export interface PanelDamageLineView {
  name: string | null;
  text: string | null;
}

/** B6：单张回合卡（逐行中文显示串，Rust 单源成文）。 */
export interface PanelRoundCardView {
  round: number;
  current: boolean;
  lines: string[];
}

/** B6：回合动态视图。 */
export interface PanelRoundsView {
  roundNo: number;
  cards: PanelRoundCardView[];
}

/** B10：面板焦点（钉选/跟随场上；阵亡回落规则已在 Rust `resolve_focus` 单点裁决）。 */
export type PanelFocusView =
  | { kind: 'followActive' }
  | { kind: 'pinned'; side: 'my' | 'enemy'; slot: number };

/** 单槽呈现（Batch C 只消费 hpLine；其余字段留待后续批次按需扩）。 */
export interface PanelSlotView {
  slot: number;
  /** B5：HP 全行（我方 `2层冻结/85/333` / 敌方 `4层冻结/15%/100%`；缺证 = `—`）。 */
  hpLine: string | null;
}

/** 单侧呈现（消费面子集）。 */
export interface PanelSideView {
  slots: PanelSlotView[];
  /** 出场槽 1..6（协议确证；null = 未判定）。 */
  activeSlot: number | null;
  /** B1：出战位显示下标（0 基；-1 = 死者占位；null = 未判定且无引擎下标）。 */
  displayCurrent: number | null;
}

/** PanelSnapshot/v2 浮窗消费视图（字段子集；缺字段按 null 容错）。 */
export interface PanelSnapshotView {
  schema: string;
  my: PanelSideView;
  enemy: PanelSideView;
  /** B2：敌方速度区间全行（含「速 」前缀；缺证 = `速 —`）。 */
  enemySpeedLine: string | null;
  /** B3①：per=most/hpPct 口径（技能池窗；行序 = 装配方 skills 序，1:1）。 */
  damageRatioLines: PanelDamageLineView[] | null;
  /** B3②：敌方 hpMax 口径（HUD 伤害 chips；行序 = 装配方 skills 序，1:1）。 */
  damageHpMaxLines: PanelDamageLineView[] | null;
  /** B6：回合动态卡。 */
  rounds: PanelRoundsView | null;
  /** B10：面板焦点。 */
  focus: PanelFocusView | null;
}

/** 主窗随快照捎带的「本拍所发钉选」回执（Android `focusSent*` 同款守卫输入）。 */
export interface PanelFocusSentView {
  my: number | null;
  enemy: number | null;
}

// ── 容错取值工具（坏载荷一律 null，不猜）────────────────────────────────────

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asStr(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function asInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

function asBool(v: unknown): boolean {
  return v === true;
}

function sourcedStr(v: unknown): string | null {
  const o = asObj(v);
  return o ? asStr(o.value) : null;
}

function damageLines(v: unknown): PanelDamageLineView[] | null {
  const o = asObj(v);
  const rows = o ? o.value : null;
  if (!Array.isArray(rows)) return null;
  return rows
    .map((r): PanelDamageLineView | null => {
      const row = asObj(r);
      if (!row) return null;
      return {
        name: asStr(row.name),
        // text 显式 null = 该行不显示；缺席按 null（调用方跳过）。
        text: row.text == null ? null : asStr(row.text),
      };
    })
    .filter((r): r is PanelDamageLineView => r !== null);
}

function sideView(v: unknown): PanelSideView {
  const empty: PanelSideView = { slots: [], activeSlot: null, displayCurrent: null };
  const o = asObj(v);
  if (!o) return empty;
  const slots = Array.isArray(o.slots)
    ? o.slots
        .map((s): PanelSlotView | null => {
          const row = asObj(s);
          if (!row) return null;
          return { slot: asInt(row.slot) ?? 0, hpLine: sourcedStr(row.hpLine) };
        })
        .filter((s): s is PanelSlotView => s !== null)
    : [];
  return {
    slots,
    activeSlot: asObj(o.activeSlot) ? asInt((asObj(o.activeSlot) as Record<string, unknown>).value) : null,
    displayCurrent: asObj(o.displayCurrent)
      ? asInt((asObj(o.displayCurrent) as Record<string, unknown>).value)
      : null,
  };
}

function roundsView(v: unknown): PanelRoundsView | null {
  const o = asObj(v);
  const value = o ? o.value : null;
  const rv = asObj(value);
  if (!rv) return null;
  const cards = Array.isArray(rv.cards)
    ? rv.cards
        .map((c): PanelRoundCardView | null => {
          const card = asObj(c);
          if (!card) return null;
          const lines = Array.isArray(card.lines)
            ? card.lines.filter((l): l is string => typeof l === 'string')
            : [];
          return { round: asInt(card.round) ?? 0, current: asBool(card.current), lines };
        })
        .filter((c): c is PanelRoundCardView => c !== null)
    : [];
  return { roundNo: asInt(rv.roundNo) ?? 0, cards };
}

function focusView(v: unknown): PanelFocusView | null {
  const o = asObj(v);
  if (!o) return null;
  if (o.kind === 'followActive') return { kind: 'followActive' };
  if (o.kind === 'pinned') {
    const side = o.side === 'my' || o.side === 'enemy' ? o.side : null;
    const slot = asInt(o.slot);
    if (side && slot != null && slot >= 1 && slot <= 6) return { kind: 'pinned', side, slot };
    return null;
  }
  return null;
}

/**
 * 快照 JSON → 浮窗消费视图。
 *
 * 缺席容错口径（调用端统一按「快照缺席 ⇒ unknown 渲染，不崩」处理）：
 * - `null`/非对象/无 `schema` ⇒ `null`（DTO 无 `protocol.panel` 键的旧载荷同此）；
 * - `{"error":…}`（wasm 解析失败惯例）⇒ `null`——**禁止**回落本地推导副本（L1-016）。
 */
export function panelFromJson(raw: unknown): PanelSnapshotView | null {
  const o = asObj(raw);
  if (!o) return null;
  if ('error' in o) return null;
  const schema = asStr(o.schema);
  if (!schema || !schema.startsWith('panel_snapshot/')) return null;
  const enemy = asObj(o.enemy);
  return {
    schema,
    my: sideView(o.my),
    enemy: sideView(o.enemy),
    // 敌方侧独有键；我方侧恒不出现（panel_truth 契约）。
    enemySpeedLine: enemy ? sourcedStr(enemy.speedLine) : null,
    damageRatioLines: damageLines(o.damageRatioLines),
    damageHpMaxLines: damageLines(o.damageHpMaxLines),
    rounds: roundsView(o.rounds),
    focus: focusView(o.focus),
  };
}

/**
 * B5：按「当前出战槽」取 hpLine（HUD 消费单一取数口）。
 *
 * 槽位选择 = B1 `displayCurrent`（0 基；**有值即权威**——`-1` = 死者占位 ⇒ 待换人
 * 空态，不再回落 activeSlot）；`displayCurrent = null`（未判定且无引擎下标）⇒ 回落
 * `activeSlot`（1 基）。越界 / 快照缺席 ⇒ `null`（渲染层显 `—`，不猜）。
 */
export function activeHpLine(
  panel: PanelSnapshotView | null | undefined,
  side: 'my' | 'enemy',
): string | null {
  if (!panel) return null;
  const s = side === 'my' ? panel.my : panel.enemy;
  const idx =
    s.displayCurrent != null
      ? s.displayCurrent
      : s.activeSlot != null
        ? s.activeSlot - 1
        : null;
  if (idx == null || idx < 0) return null;
  const slot = s.slots[idx];
  return slot ? slot.hpLine : null;
}
