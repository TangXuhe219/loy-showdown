/**
 * ADR-370 · 敌方面观测锚定（纯函数单点）——2026-11-20 立，2026-11-21 ADR-379 增补。
 *
 * 为什么单列：锚定规则是**证据判定**（观测 = 协议真值行，面 = 携带表/先验面），
 * 判定一旦写进 `protocolTruthFeed.build()` 的闭包就只能靠整帧回放验；抽成纯函数后
 * 可用 node --test 直接锁死（与 `skillSlotComposition` 同口径，L2-004）。
 *
 * 两个入口：
 * - `selectObservedIds`：**观测从哪来**。旧实现只认「面簇」（`skillsFaceCluster > 0`），
 *   而敌方 0x131a 池结构上不下发（CORR-RECOG-061 / ADR-369）⇒ 敌 creature 未绑簇时
 *   面簇恒 0 ⇒ 锚定**整局不触发**（ADR-377 G27-3/G27-8）。现补两条降级证据：
 *   ①按「当前出战名」的施放账本；②名字也未知时的「本侧最近施放簇」。
 * - `anchorEnemyFace`：**面怎么改**（ADR-370 原规则，逐字保留）：
 *   ①观测量 > 0 ⇒ 观测技优先进入面，超出上限从尾裁；
 *   ②面与观测**零交集** ⇒ 整面拒收，只留观测（f12 混合面不得整面上屏）。
 *
 * ✅ 符合 L1-019（证据赢猜测：施放观测 > f12 混合面）、L2-004（纯函数可脱离平台单测）、
 * L2-011（判定单点，调用方只做取数与留痕）
 */

/** 观测来源（留痕用；调用方不据此改判定）。 */
export type ObservedSource = 'face-cluster' | 'pet-name' | 'last-caster' | 'none';

export interface ObservedSelectionInput {
  /** 面簇（`skillsFaceCluster`；0 = 解不出，ADR-377 的根因场景）。 */
  faceCluster: number;
  /** 面簇的施放观测集（`faceCluster <= 0` 时调用方传 null = 不采信）。 */
  clusterCasts: readonly number[] | null;
  /** 当前出战名是否已知（协议链判出的出战名，非空即 true）。 */
  activeNameKnown: boolean;
  /** 按「出战名」索引的施放观测集（名字未知时调用方传 null）。 */
  nameCasts: readonly number[] | null;
  /** 名字与簇双缺席时的最后兜底：本侧**最近施放簇**的观测集。 */
  lastCasterCasts: readonly number[] | null;
  /** 观测面上限（游戏携带上限 4）。 */
  max?: number;
}

export interface ObservedSelection {
  ids: number[];
  source: ObservedSource;
}

/**
 * 选观测集：**簇 > 宠名 > 最近施放簇**，取到即停（不并集——名字账本可能含同名重复宠，
 * 并集会把它俩的施放混成一只的面）。
 */
export function selectObservedIds(input: ObservedSelectionInput): ObservedSelection {
  const max = input.max ?? 4;
  const take = (ids: readonly number[] | null | undefined): number[] => {
    const out: number[] = [];
    for (const id of ids ?? []) {
      if (!Number.isFinite(id) || id <= 0 || out.includes(id)) continue;
      out.push(id);
      if (out.length >= max) break;
    }
    return out;
  };
  if (input.faceCluster > 0) {
    const ids = take(input.clusterCasts);
    if (ids.length > 0) return { ids, source: 'face-cluster' };
  }
  if (input.activeNameKnown) {
    const ids = take(input.nameCasts);
    if (ids.length > 0) return { ids, source: 'pet-name' };
  }
  if (!input.activeNameKnown) {
    const ids = take(input.lastCasterCasts);
    if (ids.length > 0) return { ids, source: 'last-caster' };
  }
  return { ids: [], source: 'none' };
}

/** 锚定动作（留痕用）：unchanged = 面不动；merged = 观测并入；rejected = 零交集整面拒收。 */
export type FaceAnchorAction = 'unchanged' | 'merged' | 'rejected';

export interface EnemyFaceAnchorInput {
  /** 面源给出的携带面（f12 携带表 / 动态技能栏 / 池面残缺面）。 */
  faceIds: readonly number[];
  /** 当前出战敌方宠的施放观测 id（经 `selectObservedIds` 归到这一只）。 */
  observedIds: readonly number[];
  /** id → 展示名（调用方注入：协议权威表 > 图鉴表；空串 = 未收录）。 */
  nameOf(id: number): string;
  /** 名归一（去「应对！」前缀/零宽/形态后缀）——同一技能的两种形态必须归一。 */
  normalize(name: string): string;
  /** 面上限（游戏携带上限 4）。 */
  max?: number;
}

export interface EnemyFaceAnchorResult {
  ids: number[];
  action: FaceAnchorAction;
  /** 并入/拒收时被点名的新观测技（按观测序；留痕与测试用）。 */
  missingObserved: number[];
  /** 面里保留下来的条数（拒收时 = 0）。 */
  keptFromFace: number;
}

export function anchorEnemyFace(input: EnemyFaceAnchorInput): EnemyFaceAnchorResult {
  const max = input.max ?? 4;
  const face = [...input.faceIds].slice(0, max);
  const obs = [...input.observedIds].slice(0, max);
  if (obs.length === 0) {
    return { ids: face, action: 'unchanged', missingObserved: [], keptFromFace: face.length };
  }
  const norm = (id: number): string => {
    const raw = input.nameOf(id) ?? '';
    return raw ? input.normalize(raw) : '';
  };
  const faceNorm = new Set(face.map(norm).filter((n) => n !== ''));
  const missingObserved = obs.filter((id) => {
    const n = norm(id);
    // 名解不出（未收录 id）⇒ 不能与面对上，按「新观测」并入（不静默丢真观测）。
    return n === '' || !faceNorm.has(n);
  });
  // 「零交集」只由**名可解**的观测判决：未收录 id 既不能证同也不能证异（L1-019 不猜）。
  const resolvedObs = obs.filter((id) => norm(id) !== '');
  const missingResolved = missingObserved.filter((id) => norm(id) !== '').length;
  const intersect = face.length === 0 || resolvedObs.length === 0 || resolvedObs.length > missingResolved;
  if (!intersect) {
    // ADR-370 ②：零交集 = 该面不是这一只的（f12 混合面 / 上一局残留）⇒ 整面拒收。
    return { ids: obs, action: 'rejected', missingObserved, keptFromFace: 0 };
  }
  // ADR-370 ①：观测优先、面补齐，超出上限从尾裁。
  const ids = [...missingObserved, ...face].slice(0, max);
  return {
    ids,
    action: missingObserved.length > 0 ? 'merged' : 'unchanged',
    missingObserved,
    keptFromFace: ids.length - Math.min(missingObserved.length, ids.length),
  };
}
