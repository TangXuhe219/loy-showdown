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

/**
 * 把接缝白名单按**真实槽位**补进名单快照（只填空槽）。
 *
 * 为什么不能按数组下标补（2026-12-25 实机「春岚鸟开局识别错 ⇒ 后续全乱」）：
 * 敌方名单只拿到部分名字（本局白名单仅 1 名[岚鸟]；用户确认**并非隐藏局**）时，它只是
 * **位置序**而不是槽位序——真实槽位由 0x1316 enter_lineup 的 `petId` 给出（本局岚鸟在
 * 槽 5）。旧 `getProtocolLineupNames` 在白名单兜底里用 `fromSeam[i]` 按 index 0 填 ⇒
 * 槽 0 与槽 5 各一只岚鸟；引擎播种后出现两只同名岚鸟（技能面跳过/速度线重复/阵亡换人
 * 换成幽灵岚鸟）。
 *
 * 规则：
 * - 完整 6 名白名单 = 槽序名单，直接按槽合并；
 * - 部分白名单 = 仅按 enter 行 petId 落槽；无槽位证据的留空（不猜，L1-019）；
 * - 只补空槽；**不按名字去重**（CORR-RECOG-003：同侧同名不同形态 = 合法独立个体，
 *   4×卡瓦重 / 4×化蝶 类队伍按 `pet_name` 折叠会把第 2~4 只整槽丢掉）。
 *   ADR-545「防同名复制」由结构保证：petId 落槽恒一对一（同 petId 同槽，第二次写被
 *   `out[slot]` 挡掉），不同 petId 同名 = 真多形态，必须放行；「同一只被复制进两槽」
 *   的根因是旧按 index 填（已在 `starterNamesBySlot` 修掉），不是缺名字去重。
 */
export function mergeSeamNamesBySlot(
  out: readonly string[],
  seam: readonly string[],
  enterRows: ReadonlyArray<{ petId?: number | null; name?: string | null }>,
): string[] {
  const res = Array.from({ length: 6 }, (_, i) => (out[i] ?? '').trim());
  const mapped = starterNamesBySlot(seam, enterRows);
  for (let i = 0; i < 6; i += 1) {
    if (res[i]) continue;
    const nm = mapped[i] ?? '';
    if (!nm) continue;
    res[i] = nm;
  }
  return res;
}
