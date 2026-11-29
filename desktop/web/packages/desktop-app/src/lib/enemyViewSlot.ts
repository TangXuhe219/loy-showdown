/**
 * ADR-118 §2.1 敌方槽位视角解析（纯函数，可脱 UI 单测 / node 直跑冒烟）。
 *
 * 口径（用户 2026-10-15 拍板）：
 * - 单一来源 = OverlayMain 的 `pinnedEnemySlot`；两入口共用（存活面板 chips + ② 面板头行名）。
 * - `null` = 跟随场上；越界/非法（名单未就绪）⇒ **回落跟随**（不渲染错位数据）。
 * - **空态如实**（用户点名）：命中槽但无观测 ⇒ `belief=null` 原样透传，UI 渲染
 *   「无推断（尚无观测）」——禁以场上/其它槽信念冒充，禁猜。
 * - 不跨局（D3）：重置由消费方在 `loy:protocol:new-game` 广播处执行（本模块无状态）。
 *
 * 本模块刻意不 import overlay 组件（结构类型对齐 `SideView` 子集）——保持 node 直跑可测。
 */

/** 名称比对归一：去零宽字符（U+200B..U+200D / U+FEFF）与首尾空白（面板内比对统一口径）。 */
export function normViewName(name: string | undefined | null): string {
  return (name ?? '').replace(/[\u200b-\u200d\ufeff]/g, '').trim();
}

/**
 * 敌方槽位推算条目（结构对齐 `SideView.beliefsBySlot[slot]` 与 `SideView.belief` 两种来源，
 * 因此除 `solutions` 外均为可选；`null` = 该槽无观测）。
 */
export interface EnemySlotBelief {
  name?: string;
  /** 2026-10-18：空态也带观测对账（面板不再整块消失，能看出「为什么还没推出来」）。 */
  petName?: string;
  hasBelief?: boolean;
  applied?: number;
  contradictions?: number;
  rejected?: number;
  lastReason?: string;
  solutions: number;
  extremes?: { min: Record<string, number>; max: Record<string, number> } | null;
  configs?: {
    natures: Array<{ increased: string | null; decreased: string | null }>;
    iv_ranges: Record<string, [number, number]>;
  } | null;
}

/** 敌方侧最小结构（结构对齐 `SideView` 子集——纯函数不依赖 overlay 模块）。 */
export interface EnemySlotView {
  roster: Array<{ name: string; fainted: boolean; form?: string }>;
  beliefsBySlot?: Array<EnemySlotBelief | null>;
}

/** 视角覆盖（钉选态）。 */
export interface EnemyViewOverride {
  slot: number;
  name: string;
  form: string;
  /** 该槽推算；`null` = 无观测 ⇒ UI 必须渲染「无推断（尚无观测）」空态（如实，禁冒充）。 */
  belief: EnemySlotBelief | null;
}

/**
 * 解析钉选 → 视角覆盖：
 * - `enemy` 缺失 / `pinnedSlot == null` ⇒ `null`（跟随场上）；
 * - 非整数 / 越界（名单未就绪、索引超界）⇒ `null`（**回落跟随**，不渲染错位数据）；
 * - 命中槽 ⇒ 覆盖对象（`belief` 原样透传，含 `null`——空态由 UI 如实呈现）。
 */
export function resolveEnemyViewOverride(
  enemy: EnemySlotView | null | undefined,
  pinnedSlot: number | null | undefined,
): EnemyViewOverride | null {
  if (!enemy || pinnedSlot == null) return null;
  if (!Number.isInteger(pinnedSlot) || pinnedSlot < 0 || pinnedSlot >= enemy.roster.length) {
    return null;
  }
  const pet = enemy.roster[pinnedSlot];
  const belief = enemy.beliefsBySlot?.[pinnedSlot] ?? null;
  return {
    slot: pinnedSlot,
    name: pet.name || (belief?.name ?? ''),
    form: pet.form ?? '',
    belief,
  };
}

/**
 * 被查看对象是否 ≠ 实际场上（名称归一比对）。
 *
 * 用途：技能集合仅按**当前场上**口径存在（无槽位级数据）——钉选其它槽时技能行须如实隐藏，
 * 被查看恰为场上精灵时照常显示（ADR-118 §2.1 技能行口径）。
 */
export function isViewingOffField(
  viewOverride: EnemyViewOverride | null | undefined,
  activeName: string | undefined | null,
): boolean {
  return !!viewOverride && normViewName(viewOverride.name) !== normViewName(activeName);
}
