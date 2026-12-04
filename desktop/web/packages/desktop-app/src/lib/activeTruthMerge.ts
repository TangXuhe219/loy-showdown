/**
 * 出战名真值新鲜度合并（2026-12-01 ADR-441 / C2 剩余）。
 *
 * 背景（本局日志 12:17:50–12:17:57）：TS 侧 `dead_info` 观察**即时**更新出战名，而显示优先读
 * Rust 真相快照（`getTruthActive`，轮询拉取）⇒ 活宠换人在面板上滞后 3–7 秒。两者不是
 * 「真值 vs 推断」的关系——TS 的观察就是 Rust reducer 的同一批输入，只是先到。
 *
 * 规则：**协议观察时间戳晚于最近一次 Rust 快照读取 ⇒ 以 TS 为准**；否则沿用 Rust。
 * - 只有协议观察（dead_info / 换人行）打时间戳；视觉补写/身份纠正**不打**（L1-020 零权级，
 *   不能让视觉借这条通道压过协议）。
 * - 名字若已判死（调用方传入判定）⇒ 返回空串（诚实空态），绝不把尸体当出战。
 *
 * ✅ 符合 L1-016（单点）、L1-019（死者不上屏、未知不猜）、L1-020（视觉零权级）
 */

export interface ActiveNameMergeInput {
  /** Rust 真相快照的出战名（'' = 未判定）。 */
  rustName: string;
  /** TS 协议真值快照的出战名（'' = 未判定）。 */
  tsName: string;
  /** TS 协议观察时间戳（ms；0 = 无协议级观察）。 */
  tsObservedAt: number;
  /** 最近一次 Rust 快照读取时间戳（ms；0 = 尚未读取）。 */
  rustSnapshotAt: number;
  /**
   * ADR-444 D1.3：Rust 侧**证据时刻**（ms；0 = 无证据）。有值时优先与它比新旧——
   * 「快照读取时刻」只代表拉取行为，读取晚于观察但内容仍可能是旧名。
   */
  rustObservedAt?: number;
  /** 该名是否已判死（调用方用死亡登记/HP 判定）。 */
  isDead: (name: string) => boolean;
}

export function chooseActiveName(input: ActiveNameMergeInput): string {
  const { rustName, tsName, tsObservedAt, rustSnapshotAt, isDead } = input;
  const preferTs =
    !!tsName &&
    (input.rustObservedAt && input.rustObservedAt > 0
      ? tsObservedAt > input.rustObservedAt
      : tsObservedAt > rustSnapshotAt);
  const chosen = preferTs ? tsName : (rustName || tsName);
  return chosen && !isDead(chosen) ? chosen : '';
}
