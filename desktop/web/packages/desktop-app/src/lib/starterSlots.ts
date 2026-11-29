/**
 * 首发名单按**槽位**归一（ADR-361）——纯函数，可单测。
 *
 * 为什么需要（局22 实机「敌方第一只出现在两个格子里」）：
 * 大师以下敌白名单只有 1 个名字（`0x3bc` seed = `["古卷执政官"]`），它只是**位置序**
 * 而不是槽序；而 `0x1316` enter_lineup 行里带 `petId=3`（= 第 3 槽）——真身应落 2 号槽。
 * 旧实现把这 1 个名字放进 starter[0] ⇒ 槽 0 先被写成年名，creature 揭示再把它写进
 * 槽 2 ⇒ 同一只精灵在两个格子。
 *
 * 规则（不猜）：
 * 1. `starter` 恰好 6 个 ⇒ 视为完整槽序名单，直接用；
 * 2. 否则只用 enter_lineup 的 `petId` 做槽提示（<400 ⇒ petId-1；>=400 ⇒ petId-401；
 *    越界丢弃）；没有任何提示的槽留空（= 未揭示，不填假名）。
 */
export function starterNamesBySlot(
  starter: readonly string[],
  enterRows: ReadonlyArray<{ petId?: number | null; name?: string | null }>,
): string[] {
  const out = new Array<string>(6).fill('');
  if (starter.length === 6) {
    for (let i = 0; i < 6; i += 1) out[i] = (starter[i] ?? '').trim();
    return out;
  }
  for (const r of enterRows) {
    const pid = typeof r.petId === 'number' && r.petId > 0 ? r.petId : 0;
    if (!pid) continue;
    const slot = pid < 400 ? pid - 1 : pid - 401;
    if (slot < 0 || slot > 5) continue;
    const nm = typeof r.name === 'string' ? r.name.trim() : '';
    if (!nm || out[slot]) continue;
    out[slot] = nm;
  }
  return out;
}
