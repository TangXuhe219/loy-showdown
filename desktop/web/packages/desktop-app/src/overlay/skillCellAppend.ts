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

/**
 * ADR-544 D3：板行 + 协议面**已确认但板行缺失**的技能格并入（纯函数）。
 *
 * 背景（2026-12-25 13:14 实机）：引擎号位板（= 引擎携带面）与协议已确认面（4890
 * 技能栏 / 快照投影）可能不一致——会话重建后引擎只剩观测回写的 2 技（泥浆铠甲/地刺），
 * 协议面却有完整 4 技（撞鬼/月蚀/泥浆铠甲/地刺）。旧实现有板就只渲染板行，而
 * `appendComposedCandidateCells` 又把拼装面里的 `observed/confirmed` 格当「板行职责」
 * 跳过 ⇒ 协议已确认的 撞鬼/月蚀 被静默丢弃，屏幕只剩 2 格；同时 `composeSkillSlots`
 * 按协议面 4 技判「面已完整」把使用率候选也压掉 ⇒ 用户看到「只剩俩技且无使用率补充」。
 *
 * 本函数把拼装面里 `evidence === 'observed'`（含 marker `confirmed`）的格按原相对序并入
 * 板行之后（愿力/随机/威胁/折叠格不在此列，由既有单点函数处理）：
 * - 按名字去重（板行已有同名不并入；同名只留板行那一格，保住号位/伤害预估）；
 * - 保序：板行在前，并入项按 fallback 原序排在板行之后；
 * - 不超 `total` 上限（缺省 7）。
 *
 * 纪律：只搬运不造数据、不改来源标注（L1-019）；无缺失/旧载荷 ⇒ 原样返回。
 */
export function mergeObservedCellsIntoBoard(
  cells: readonly SkillCell[],
  fallback: readonly SkillCell[],
  total = 7,
): SkillCell[] {
  const out = cells.slice();
  if (out.length >= total) return out;
  const names = new Set(out.map((c) => c.name));
  for (const cell of fallback) {
    if (out.length >= total) break;
    if (cell.collapsed === true) continue;
    if (cell.isWishStrike === true || cell.marker === 'extra') continue;
    if (cell.evidence !== 'observed') continue;
    if (!cell.name || names.has(cell.name)) continue;
    names.add(cell.name);
    out.push(cell);
  }
  return out;
}

/**
 * 拼装面（`model.mySkills` / `enemySkills`，按**本侧当前出战**组装）→ 当前选中槽可用的候选格。
 *
 * ★ 2026-12-15（实机「花衣蝶最后看起来像合并了铠甲虫的技能」）：拼装面按出战那只组装，
 * 只有**选中槽就是出战槽**时才整面可信。出战槽未知（`activeSlot < 0`：阵亡换人窗口 /
 * 出战未确认）时不能假定拼装面属于选中槽——引擎当前宠可能已切到另一只（花衣蝶 阵亡后引擎
 * 已切到 铠甲虫 ⇒ 拼装面是 铠甲虫 的 4 技「引擎面（未校准）」）⇒ 旧实现 `activeSlot < 0`
 * 直接返回整面，经 `appendComposedCandidateCells` 追加到选中宠（花衣蝶）板行之后，看起来
 * 像「花衣蝶合并了铠甲虫的技能」。
 *
 * 规则（与场下选中同口径）：
 * - 出战槽命中（`slot === activeSlot`）：整面可用（回显不一致时过滤随机格 / 敌方愿力威胁格）；
 * - 否则：只保留「跟随选中精灵」的格（随机格；敌方愿力威胁格），且回显须一致（`echoMatches`）。
 *
 * 纯函数（零运行时依赖），可单测（L2-004）。
 */
export function scopeFallbackCells(
  side: 'my' | 'enemy',
  slot: number,
  activeSlot: number,
  echoMatches: boolean,
  defenderOk: boolean,
  fallback: readonly SkillCell[],
): SkillCell[] {
  const followsSelected = (c: SkillCell): boolean =>
    c.marker === 'random' || (defenderOk && side === 'enemy' && c.key === 'wish|threat');
  if (activeSlot >= 0 && slot === activeSlot) {
    if (echoMatches && defenderOk) return fallback.slice();
    // 出战那只，但主窗回显还停在「按别的精灵算」：随机格 / 威胁格先不显示，其余照用。
    return fallback.filter(
      (c) => (echoMatches || c.marker !== 'random') && (defenderOk || c.key !== 'wish|threat'),
    );
  }
  // 非出战槽 / 出战槽未知：拼装面不能当选中宠的可用格（只保留跟随选中精灵的格）。
  if (!echoMatches) return [];
  return fallback.filter(followsSelected);
}
