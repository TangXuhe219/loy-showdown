/**
 * ADR-404 C（用户拍板 2026-11-24「首发面板：第 6 只后到时自动补上」）：
 * 首发分析的「敌方名单后到」判定——零依赖纯函数，可单测。
 *
 * 背景（实机 UTC 2026-11-24 13:04–13:05）：大师以下 0x3bc 首发帧只给敌方 5 只，第 6 只随
 * creature 揭示后到。首发分析在确认时以「敌方 5/6」算一次就存档，不补 ⇒ 一直停在 5/6 的结论。
 *
 * 口径：
 * - **补全不是覆盖**：已确认的槽名保留（含用户手改），只把新揭示的名字填进空位；
 * - 只有「已知名**增加**」才算后到——名字被改写但数量不变不走这里（那属于修正链）。
 */

/** 首发名单槽数（双方各 6）。 */
export const STARTER_SLOT_COUNT = 6;

/**
 * 载荷里的名单值 → 定长 6 槽名数组（非字符串 / 空白 ⇒ null；越界补 null）。
 * 非数组 ⇒ 全 null（诚实：没有名单就是没有，不猜）。
 */
export function slotNamesOf(value: unknown): Array<string | null> {
  return Array.from({ length: STARTER_SLOT_COUNT }, (_, i) => {
    const n = Array.isArray(value) ? value[i] : undefined;
    return typeof n === 'string' && n.trim() ? n.trim() : null;
  });
}

/** 已知名的个数。 */
export function knownCount(list: ReadonlyArray<string | null>): number {
  return list.reduce((acc, n) => (n ? acc + 1 : acc), 0);
}

/**
 * 敌方名单后到 ⇒ 补全后的名单；**不构成后到 ⇒ null**（调用方不重算）。
 *
 * 「后到」的判定是**协议名单自己前后比**：新名字 = 当前协议名单里、不在「分析当时的协议名单」
 * 里的名字。不拿协议名去比「已用名」——已用名可能含用户手改（协议给昵称、用户改成真名），
 * 那样会把协议原始昵称当成新揭示的精灵凭空补一只。
 *
 * 补全按名字填空位，不按槽位对齐：实机第 6 只揭示后协议名单的槽序会变（「黑猫巫师」排到
 * 槽 0、其余顺移），按位置合并会把已有名字重复填进空位、漏掉真正新增的那只。
 * 规则：新名字（按协议槽序）依次填进已用名单的空位；已确认的槽名原位保留。
 * 仅当补全后已知名增加才返回——**没有空位就不补**（例如空槽当时被视觉猜测名占着），
 * 此时不猜该替换哪一格。
 *
 * @param used 分析所用的敌方名单（已确认槽名）
 * @param protocolBefore 分析当时的协议敌方名单（旧载荷无此字段 ⇒ undefined，视作空）
 * @param protocolNow 当前协议敌方名单
 */
export function mergeLateEnemyNames(
  used: ReadonlyArray<string | null>,
  protocolBefore: unknown,
  protocolNow: unknown,
): Array<string | null> | null {
  const before = new Set(slotNamesOf(protocolBefore).filter((n): n is string => !!n));
  // 已在已用名单里的名字不算新（旧载荷 protocolBefore 缺席时全部协议名都是「新」的——
  // 若槽序不同会把已知名字重复填进空位）。
  const usedNames = new Set(used.filter((n): n is string => !!n));
  const fresh: string[] = [];
  for (const n of slotNamesOf(protocolNow)) {
    if (n && !before.has(n) && !usedNames.has(n) && !fresh.includes(n)) fresh.push(n);
  }
  if (fresh.length === 0) return null;
  let next = 0;
  const merged = used.map((n) => n ?? (next < fresh.length ? fresh[next++] : null));
  return knownCount(merged) > knownCount(used) ? merged : null;
}

/** 补全时新增的名字（日志用；顺序 = 填入顺序）。 */
export function newlyRevealedNames(
  used: ReadonlyArray<string | null>,
  merged: ReadonlyArray<string | null>,
): string[] {
  const usedNames = new Set(used.filter((n): n is string => !!n));
  const out: string[] = [];
  for (const n of merged) {
    if (n && !usedNames.has(n) && !out.includes(n)) out.push(n);
  }
  return out;
}
