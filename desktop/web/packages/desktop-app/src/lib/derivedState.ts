/**
 * ADR-452 S4 · 引擎派生通道（E 层）契约。
 *
 * ## 实际实现效果
 * - **E 层只读派生值**（伤害/速度/性格/个体/建议…）统一挂 `DerivedFieldMeta`：
 *   `source`（engine/belief/rules/dex/prior/manual，禁止 protocol）+ `range`（点值也写区间）
 *   + `basedOnEpoch/basedOnTurn/inputHash` + `computedAt` + `stale`（+ 可选 `reason`）。
 * - **stale 判定单点**：P 层 epoch 变化、回合推进、inputHash 变化 ⇒ 旧派生一律 `stale=true`；
 *   UI 不得把 stale 值当当前值显示（ADR-452 §S4-3 / G-Stale）。
 * - **不可用 = 显式 `range:null` + `reason`**（`engine_unavailable` / `no_snapshot` 等），
 *   UI 显示 `—`，禁止回落 0/默认值/上一次会话值（L1-019）。
 * - 本模块只做**元数据**，不计算任何数值（数值仍由 Rust Core / 引擎产出，L1-003）。
 */

/** E 层值来源。`protocol` 刻意不在联合内——派生值不得冒充协议真值（L1-020 / ADR-452 §4）。 */
export type DerivedSource = 'engine' | 'belief' | 'rules' | 'dex' | 'prior' | 'manual';

/** 单字段派生元信息。 */
export interface DerivedFieldMeta {
  /** 值来源；`protocol` 不可表达（见 {@link DerivedSource}）。 */
  source: DerivedSource;
  /** 区间 `[low, high]`；点值写相等上下界；`null` = 不可用/未知（UI 显示 —）。 */
  range: [number, number] | null;
  /** 派生所依据的 P 层 epoch（null = 无快照）。 */
  basedOnEpoch: number | null;
  /** 派生所依据的 P 层回合（null = 未知）。 */
  basedOnTurn: number | null;
  /** 派生所依据的 P 层输入哈希（`''` = 无快照）。 */
  inputHash: string;
  /** 计算时刻（ms epoch）。 */
  computedAt: number;
  /** 相对当前 P 层是否过期（true ⇒ 不得当当前值显示）。 */
  stale: boolean;
  /** 不可用/降级原因（`range:null` 时必填；显示层据此出文案/日志）。 */
  reason?: string;
}

/** 一次派生计算的聚合块（同一 basedOn 下的一组字段）。 */
export interface DerivedState {
  basedOnEpoch: number | null;
  basedOnTurn: number | null;
  inputHash: string;
  computedAt: number;
  fields: Record<string, DerivedFieldMeta>;
}

/** P 层快照身份（protocolTruthFeed.getTruthSnapshotIdentity 的结构子集）。 */
export interface DerivedTruthIdentity {
  epoch: number;
  turn: number | null;
  inputHash: string;
}

/** 当前 P 层身份下的字段是否过期（epoch/回合/输入哈希任一变化即 stale）。 */
export function derivedIsStale(
  meta: Pick<DerivedFieldMeta, 'basedOnEpoch' | 'basedOnTurn' | 'inputHash'>,
  identity: DerivedTruthIdentity,
): boolean {
  if (meta.basedOnEpoch !== identity.epoch) return true;
  if (meta.inputHash !== identity.inputHash) return true;
  if (identity.turn !== null && meta.basedOnTurn !== null && meta.basedOnTurn < identity.turn) return true;
  return false;
}

/** 构造字段元信息；过期按当前身份自动判定（`stale` 可显式覆盖）。 */
export function makeDerivedField(args: {
  source: DerivedSource;
  range: [number, number] | null;
  basedOnEpoch: number | null;
  basedOnTurn: number | null;
  inputHash: string;
  computedAt: number;
  identity: DerivedTruthIdentity;
  stale?: boolean;
  reason?: string;
}): DerivedFieldMeta {
  const stale = args.stale ?? derivedIsStale(args, args.identity);
  return {
    source: args.source,
    range: args.range,
    basedOnEpoch: args.basedOnEpoch,
    basedOnTurn: args.basedOnTurn,
    inputHash: args.inputHash,
    computedAt: args.computedAt,
    stale,
    ...(args.reason ? { reason: args.reason } : {}),
  };
}

/** 不可用字段（显式降级；`range:null` + reason，禁止假 0）。 */
export function unavailableField(args: {
  source: DerivedSource;
  reason: string;
  computedAt: number;
  basedOnEpoch?: number | null;
  basedOnTurn?: number | null;
  inputHash?: string;
}): DerivedFieldMeta {
  return {
    source: args.source,
    range: null,
    basedOnEpoch: args.basedOnEpoch ?? null,
    basedOnTurn: args.basedOnTurn ?? null,
    inputHash: args.inputHash ?? '',
    computedAt: args.computedAt,
    stale: false,
    reason: args.reason,
  };
}

/** 聚合派生块（fields 的 basedOn 必须与块一致；调用方负责逐字段构造）。 */
export function buildDerivedState(args: {
  identity: DerivedTruthIdentity;
  computedAt: number;
  fields: Record<string, DerivedFieldMeta>;
}): DerivedState {
  return {
    basedOnEpoch: args.identity.epoch,
    basedOnTurn: args.identity.turn,
    inputHash: args.identity.inputHash,
    computedAt: args.computedAt,
    fields: args.fields,
  };
}
