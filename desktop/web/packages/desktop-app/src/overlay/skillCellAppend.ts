/**
 * 技能格「候选补位」追加（ADR-377 G27-1，2026-11-21 用户裁定）——纯函数，可单测。
 *
 * ## 为什么需要
 *
 * 2026-11-13 局7 P1-1 起，推断页技能格「有号位板就只渲染板行」（板 = 引擎携带面，
 * 与号位/传动同源）。但 `composeSkillSlots` 的候选格（使用率/威胁/随机）**没有渲染出口**
 * ⇒ 用户实机「敌方技能揭示了之后其他的参考的都消失了」（G27-1）：板行只覆盖携带面，
 * 余格本来是候选的职责，却被整段丢掉。
 *
 * 本函数把拼装面（`model.enemySkills` / `mySkills`，已按 ADR-377 G27-1 分配）里
 * **非板行职责**的候选格追加到板行之后，凑满 7 格：
 * - **追加**：随机候选（↻）、使用率/引擎推演参考（？）、威胁候选（!）——顺序沿用拼装面
 *   （ADR-404 G+H：愿力 → 随机 → 使用率 → 威胁）；
 * - **跳过**：已观测/已携带格（板行负责）、愿力格（由 `appendWishStrikeCell` 单点追加）、
 *   折叠格（「＋N 更多」不进板路径）、与已有格同名的格；
 * - **格数**：上限 `total`（缺省 7）。
 *
 * ★ ADR-404 G+H（用户 2026-11-25）：愿力格改排**紧随板行之后**（单列滚动区里「最后」= 看不到），
 * 调用顺序 = 先 `appendWishStrikeCell` 再本函数 ⇒ 本函数不再为愿力预留末格（旧顺序下候选会把
 * 愿力挤出可视区的问题随顺序调整消失）。
 *
 * 纪律：本函数只做「搬运+去重」，不造数据、不改来源/证据标注（L1-019）；拼装面缺席
 * （旧载荷）⇒ 原样返回板行。
 */
import type { SkillCell } from './pageModel';

/** 板行之后可追加的候选格判据：拼装面里非「已观测/愿力/折叠」的格。 */
function isAppendableCandidate(cell: SkillCell): boolean {
  if (cell.collapsed === true) return false;
  if (cell.isWishStrike === true || cell.marker === 'extra') return false;
  if (cell.marker === 'confirmed' || cell.evidence === 'observed') return false;
  return !!cell.name;
}

/**
 * 把拼装面的候选格追加到板行之后（凑满可视格数）。
 *
 * @param cells    板行渲染出的格（顺序 = 号位序）
 * @param fallback 拼装面（composeSkillSlots 产物；含愿力格标记）
 * @param total    技能格上限（缺省 7）
 * @returns 新数组（不修改入参）；无候选/旧载荷 ⇒ 与 `cells` 等值
 */
export function appendComposedCandidateCells(
  cells: readonly SkillCell[],
  fallback: readonly SkillCell[],
  total = 7,
): SkillCell[] {
  const out = cells.slice();
  if (out.length >= total) return out;
  const cap = total;
  if (out.length >= cap) return out;
  const names = new Set(out.map((c) => c.name));
  for (const cell of fallback) {
    if (out.length >= cap) break;
    if (!isAppendableCandidate(cell)) continue;
    if (names.has(cell.name)) continue;
    names.add(cell.name);
    out.push(cell);
  }
  return out;
}
