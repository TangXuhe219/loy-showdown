/**
 * 协议 f47 血脉 → 引擎血脉标识（纯函数；ADR-313 D8 我方协议优先 / D5 敌方禁注入）。
 *
 * 用途：桌面助手播种/修正回注引擎时，把我方 creature `bloodElement`
 * （Rust `lineup_code::tables::blood_id_to_element` 单一真相源投影）转成
 * `toWasmPetForm` / SnapPet 的 bloodline 规格（`'leader'` / `'type:<element>'`）。
 * 敌方不消费协议 f47（D5 红线：不注入引擎，防间接影响建议）。
 *
 * 另收敛 ADR-364 的「同侧 creature 列表 → 按槽位取块」纯函数（cluster 段地板自证定槽），
 * 供 protocolTruthFeed 与本模块共用，禁止各写一份。
 */

/** 同侧 creature 的最小结构（ProtocolBattleCreature 结构兼容）。 */
export interface ClusterCreatureLike {
  clusterId?: number | null;
}

/** 协议 f47 血脉字段的最小结构。 */
export interface ProtocolCreatureBloodLike extends ClusterCreatureLike {
  bloodElement?: string | null;
}

/**
 * ★ ADR-364（2026-11-19 局25 实机「敌方其他精灵都变成罗隐 / 加油蟹重复」定因）：
 * creature 列表 → **按槽位**取块。敌方 creature 面板是**揭示序稀疏数组**
 * （局25 truth-diff 实证：显示「罗隐/加油蟹/加油蟹///」 vs 真值「罗隐//加油蟹///」
 * ——旧实现按数组下标 `creatures[i]` 填槽 i，把第 N 只**揭示**的精灵错填进第 N **槽**，
 * 名字串位/重复成族）。战斗帧 creature 顺序 ≠ 名单槽序（报错 64 实锤）。
 *
 * 现口径：**clusterId（state.f1）段地板自证定槽**（1..9 ⇒ 槽 0..8；401..409 ⇒ 槽 0..8；
 * 供给簇 7-9/407-409 落槽 6..8，名单槽 0..5 永不取到）；同槽后者覆盖（帧内最新块）。
 *
 * 无 clusterId 的旧壳（契约未导出前）：整列表回退数组序——保持既有行为；
 * **混合**（部分块缺簇）缺簇块不入图（错位比缺显更糟，L1-019 不猜）。
 */
export function creatureSlotLookup<T extends ClusterCreatureLike>(
  creatures: readonly T[] | null | undefined,
): { at: (slot: number) => T | undefined } {
  const list = creatures ?? [];
  const hasCluster = list.some((c) => typeof c.clusterId === 'number' && (c.clusterId as number) > 0);
  if (!hasCluster) return { at: (slot: number) => list[slot] };
  const bySlot = new Map<number, T>();
  for (const c of list) {
    const cid = typeof c.clusterId === 'number' ? c.clusterId : 0;
    if (!(cid > 0)) continue;
    const slot = cid - (cid < 400 ? 1 : 401);
    if (slot >= 0) bySlot.set(slot, c);
  }
  return { at: (slot: number) => bySlot.get(slot) };
}

/** 协议 `bloodElement`（如 `'fire'` / `'leader'` / `'strange'`）→ 引擎血脉规格；空/未知 → null。 */
export function bloodlineFromElement(el: string | null | undefined): string | null {
  if (typeof el !== 'string' || !el) return null;
  return el === 'leader' ? 'leader' : `type:${el}`;
}

/** 引擎快照血脉字段（`bloodline_type` / `bloodline_element`）→ 引擎血脉规格；缺失/非法 → null。 */
export function bloodlineFromSpecFields(type: unknown, element: unknown): string | null {
  if (type === 'leader') return 'leader';
  if (type === 'type' && typeof element === 'string' && element) return `type:${element}`;
  return null;
}

/** 同侧 creatures 的槽位 f47 血脉 → 引擎血脉规格；未达/缺字段 → null（不猜）。 */
export function bloodlineAtSlot<T extends ProtocolCreatureBloodLike>(
  creatures: readonly T[] | null | undefined,
  slot: number,
): string | null {
  if (!(slot >= 0 && slot <= 5)) return null;
  return bloodlineFromElement(creatureSlotLookup(creatures).at(slot)?.bloodElement);
}
