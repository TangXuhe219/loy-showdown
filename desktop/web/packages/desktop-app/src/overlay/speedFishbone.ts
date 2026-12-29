/**
 * ADR-436 D5 / CORR-UI-039：浮窗速度线「12 宠混排交错鱼骨图」纯计算内核（对齐 Web SpeedLineChart.tsx 第八版定稿）。
 *
 * 零运行时依赖叶子模块，可脱离 DOM/Tauri 独立单测。
 *
 * 输入：`SpeedRow[]`（主窗 DTO 按槽位 0..5 配对下发，每槽含我方与敌方各自的速度信息）。
 * 输出：我方（≤6）+ 已揭示敌方（≤6）混排的一维行列表，一行只放 1 只精灵，按真实速度穿插：
 * - 我方：确定速度 `speed`；
 * - 敌方：当前区间上限 `topV = enemyObsMax ?? enemyTheoryMax`（`0/0` 哨兵 = 未揭示，过滤不入图）；
 * - 常规：速度降序（快者在上）；霞光梦境（`dreamland=true`）：反转升序（慢者在上）；
 * - 阵亡（2026-12-23 小修批）：置灰沉底（不参与速度序与区间配对）。
 */
import type { SpeedRow } from './pageModel';

export interface FishboneMyRow {
  kind: 'my';
  key: string;
  slot: number;
  name: string;
  speed: number | null;
  /** ★ ADR-441/E2：含特性有效速度（排序用；无特性 = 与 speed 同值）。 */
  speedEffective?: number | null;
  traitName?: string;
  /** 特性带来的速度增量（正数 = 更快）。 */
  bonus?: number;
  /** 2026-12-23 小修批：已阵亡（置灰沉底，不参与区间配对）。 */
  fainted?: boolean;
  /** RM-UI-030：协议形态名（头像精确形态用；缺省 = 未知，回落名字链）。 */
  form?: string;
  sortKey: number;
}

export interface FishboneEnemyRow {
  kind: 'enemy';
  key: string;
  slot: number;
  name: string;
  theoryMin: number;
  theoryMax: number;
  lowV: number;
  topV: number;
  observed: boolean;
  rangeText: string;
  obsBasis?: string;
  /** ★ ADR-441/E2：特性名与加成文案（区间已按有效值算）。 */
  traitName?: string;
  traitBonusText?: string;
  /** 2026-12-23 小修批：已阵亡（置灰沉底，不参与区间配对）。 */
  fainted?: boolean;
  /** RM-UI-030：协议形态名（头像精确形态用；缺省 = 未知，回落名字链）。 */
  form?: string;
  sortKey: number;
}

export type FishboneRow = FishboneMyRow | FishboneEnemyRow;

/** 从槽位配对 DTO 展开并去重出 12 宠混排鱼骨行（一行只放 1 只精灵）。 */
export function buildFishboneRows(rows: SpeedRow[], dreamland: boolean): FishboneRow[] {
  const myMap = new Map<number, FishboneMyRow>();
  const enMap = new Map<number, FishboneEnemyRow>();

  for (const r of rows) {
    if (r.myName && r.myName.trim() !== '' && !myMap.has(r.myIdx)) {
      const spd = typeof r.mySpeed === 'number' && Number.isFinite(r.mySpeed) && r.mySpeed > 0 ? r.mySpeed : null;
      // ★ ADR-441/E2：排序/展示用「含特性有效值」；主值仍保留（显示两段）。
      const eff = typeof r.mySpeedEffective === 'number' && r.mySpeedEffective > 0
        ? r.mySpeedEffective
        : spd;
      myMap.set(r.myIdx, {
        kind: 'my',
        key: `my-${r.myIdx}`,
        slot: r.myIdx,
        name: r.myName.trim(),
        speed: spd,
        ...(r.mySpeedEffective != null ? { speedEffective: eff } : {}),
        ...(r.myTraitName ? { traitName: r.myTraitName } : {}),
        ...(typeof r.mySpeedBonus === 'number' && r.mySpeedBonus !== 0 ? { bonus: r.mySpeedBonus } : {}),
        ...(r.myFainted ? { fainted: true } : {}),
        ...(r.myForm ? { form: r.myForm } : {}),
        sortKey: eff ?? -1,
      });
    }
    // 有效区间：观测（含特性）> 观测 > 理论（含特性）> 理论。
    const lowV = r.enemyObsMinEffective ?? r.enemyObsMin ?? r.enemyTheoryMinEffective ?? r.enemyTheoryMin;
    const topV = r.enemyObsMaxEffective ?? r.enemyObsMax ?? r.enemyTheoryMaxEffective ?? r.enemyTheoryMax;
    const revealed = r.enemyName && r.enemyName.trim() !== '' && topV > 0;
    if (revealed && !enMap.has(r.enemyIdx)) {
      const observed = r.enemyObsMin != null || r.enemyObsMax != null;
      const safeLo = lowV > 0 ? Math.min(lowV, topV) : topV;
      enMap.set(r.enemyIdx, {
        kind: 'enemy',
        key: `en-${r.enemyIdx}`,
        slot: r.enemyIdx,
        name: r.enemyName.trim(),
        theoryMin: r.enemyTheoryMin,
        theoryMax: r.enemyTheoryMax,
        lowV: safeLo,
        topV,
        observed,
        rangeText: safeLo === topV ? `${topV}` : `${safeLo}~${topV}`,
        obsBasis: r.obsBasis,
        ...(r.enemyTraitName ? { traitName: r.enemyTraitName } : {}),
        ...(r.enemyTraitBonusText ? { traitBonusText: r.enemyTraitBonusText } : {}),
        ...(r.enemyFainted ? { fainted: true } : {}),
        ...(r.enemyForm ? { form: r.enemyForm } : {}),
        sortKey: topV,
      });
    }
  }

  const all: FishboneRow[] = [...myMap.values(), ...enMap.values()];
  // 排序分层（2026-12-23 小修批）：活着的已知速 > 活着的未知速 > **阵亡**（沉底置灰，
  // 不再混入真实速度序——阵亡宠无法出手，参与先后手排序只会误导）。
  all.sort((a, b) => {
    if (!!a.fainted !== !!b.fainted) return a.fainted ? 1 : -1;
    const aKnown = a.sortKey > 0;
    const bKnown = b.sortKey > 0;
    if (aKnown !== bKnown) return aKnown ? -1 : 1;
    if (!aKnown && !bKnown) return a.slot - b.slot;
    const diff = dreamland ? a.sortKey - b.sortKey : b.sortKey - a.sortKey;
    if (diff !== 0) return diff;
    // 同速时我方靠前一点，保证排序稳定
    if (a.kind !== b.kind) return a.kind === 'my' ? -1 : 1;
    return a.slot - b.slot;
  });
  return all;
}

/**
 * 计算选中敌方行在中线旁的纵向速度范围段几何（对齐 Web `SpeedLineChart.tsx:161-177`）：
 * - 上端（起点）= 选中行纵坐标（按 `topV` 定位）；
 * - 下端（终点）= `lowV` 近似落点：
 *   - 与任一行代表速度（`sortKey`）精确重合 → 延伸到该行交点；
 *   - 否则落在相邻两行挂点之间 → 画到两行挂点的中点（半长）；
 *   - 霞光梦境升序时方向自动反转（`lowV` 更慢 ⇒ 更靠上）。
 */
export function computeEnemyRangeSpan(
  rows: FishboneRow[],
  selectedIdx: number,
  dreamland: boolean,
  rowHeight: number,
  padTop: number,
): { top: number; height: number; centerY: number } | null {
  const row = rows[selectedIdx];
  if (!row || row.kind !== 'enemy' || row.topV <= 0) return null;

  const rowY = (idx: number) => padTop + idx * rowHeight + rowHeight / 2;
  const yStart = rowY(selectedIdx);
  const lowV = row.lowV;
  const knownRows = rows
    .map((r, idx) => ({ idx, v: r.sortKey }))
    .filter((x) => x.v > 0);
  if (knownRows.length === 0) return null;

  const exact = knownRows.find((x) => x.v === lowV);
  let yEnd: number;
  if (exact) {
    yEnd = rowY(exact.idx);
  } else if (!dreamland) {
    // 降序：找到第一个代表速度严格小于 lowV 的行
    const pos = knownRows.findIndex((x) => x.v < lowV);
    if (pos === -1) {
      yEnd = rowY(knownRows[knownRows.length - 1].idx) + rowHeight * 0.4;
    } else if (pos === 0) {
      yEnd = padTop + 6;
    } else {
      yEnd = (rowY(knownRows[pos - 1].idx) + rowY(knownRows[pos].idx)) / 2;
    }
  } else {
    // 霞光梦境升序：lowV 更慢 ⇒ 往上方延伸，找到第一个代表速度严格大于 lowV 的行
    const pos = knownRows.findIndex((x) => x.v > lowV);
    if (pos <= 0) {
      yEnd = padTop + 6;
    } else {
      yEnd = (rowY(knownRows[pos - 1].idx) + rowY(knownRows[pos].idx)) / 2;
    }
  }

  const top = Math.min(yStart, yEnd);
  const height = Math.max(12, Math.abs(yEnd - yStart));
  return { top, height, centerY: top + height / 2 };
}

/**
 * 找出速度落在该敌方区间 `[lowV, topV]` 内的我方精灵（按速度降序，供右侧小头像括号提示）。
 * 对齐 Web `SpeedLineChart.tsx:279-281`。
 */
export function findIntervalMyPets(rows: FishboneRow[], lowV: number, topV: number): FishboneMyRow[] {
  if (topV <= 0) return [];
  // 阵亡我方不进「区间内可测速」提示（无法出手，测不了速）。
  return rows
    .filter((r): r is FishboneMyRow => r.kind === 'my' && !r.fainted && r.speed != null && r.speed >= lowV && r.speed <= topV)
    .sort((a, b) => (b.speed ?? 0) - (a.speed ?? 0));
}
