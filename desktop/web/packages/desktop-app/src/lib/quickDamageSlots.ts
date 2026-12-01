/**
 * 薄预估（Rust `battle_quick_damage`）键空间换算：引擎宠下标 → 协议名单槽。
 *
 * ★ 2026-12-01（本局实机定因）：`buildQuickDamage` 以**引擎下标**为键（`stripFocusOf`
 * 返回的就是引擎下标），而浮窗先询页按**名单槽**读（`InferencePage` `quickDamage[String(slot)]`）。
 * 播种带首发旋转（本局 `敌[3,4,1,5,2,0]` / `我[1,2,3,4,5,0]`）⇒ 槽 ≠ 引擎下标，
 * 每张卡读到的是另一只宠的估算（含已阵亡那只）。DTO 是浮窗唯一契约 ⇒ 在 DTO 出口
 * 单点换算成名单槽键，浮窗不再做映射。
 *
 * ✅ 符合 L1-016（键空间换算单点）、L1-019（槽表缺失/非法值按恒等口径，不猜）
 */

export interface QuickDamageBySide<T> {
  my: Record<string, T>;
  enemy: Record<string, T>;
}

/**
 * @param byEngineIdx 引擎下标键的结果（`{my:{'3':…},enemy:{…}}`；null = 无可换算）
 * @param slotMap     名单槽 → 引擎下标（`getEngineSlotMap()`；null = 未播种）
 * @returns 名单槽键的结果；两侧都空 ⇒ null（调用方不带键）
 */
export function remapQuickDamageBySlot<T>(
  byEngineIdx: QuickDamageBySide<T> | null,
  slotMap: { my: ArrayLike<number> | null; enemy: ArrayLike<number> | null },
): QuickDamageBySide<T> | null {
  if (!byEngineIdx) return null;
  const out: QuickDamageBySide<T> = { my: {}, enemy: {} };
  for (const side of ['my', 'enemy'] as const) {
    const map = slotMap[side];
    const src = byEngineIdx[side] ?? {};
    for (let slot = 0; slot < 6; slot += 1) {
      const raw = map && slot < map.length ? Number(map[slot]) : slot;
      const engineIdx = Number.isInteger(raw) && raw >= 0 ? raw : slot;
      const entry = src[String(engineIdx)];
      if (entry !== undefined) out[side][String(slot)] = entry;
    }
  }
  return Object.keys(out.my).length + Object.keys(out.enemy).length > 0 ? out : null;
}
