/**
 * 引擎回合错位「真值重注入」策略（A2 · 2026-11-04；ADR-459 P0-1 收口）。
 *
 * **降级判定单点在 Rust** `battle_core::desync_guard`：每个协议收束点由
 * `battle_desync_observe` 返回 `degraded`（可恢复，连续 2 次回容忍带即解除）。
 * 本模块不再自己维护 attempts/degraded——旧实现是第二套判定源，且 degrade 后
 * 恒返回 `none`（纯协议模式无视觉 field ⇒ 无解除路径 ⇒ 一次降级整局沉默）。
 *
 * 本模块只回答一个问题：当前 gap 是否值得触发**既有**真值重注入通道
 * （`flushEngineTruthNow`）——重锚执行点留在平台侧，不新增恢复路径（ADR-459 D3）。
 */

/** 与 `assistantSessionTrace` 的 `state_turn_desync` 同阈值（>2）。 */
export const DESYNC_GAP_THRESHOLD = 2;

/** 重注入最小间隔：2s tick 上避免每拍 flush 引擎真值（幂等但无谓）。 */
export const DESYNC_REINJECT_MIN_INTERVAL_MS = 3_000;

/** 引擎领先协议超阈 ⇒ 需要一次真值重注入（不改变降级态，降级由 Rust 守卫决定）。 */
export function needsTruthReinject(gap: number | null): boolean {
  return gap != null && Number.isFinite(gap) && gap > DESYNC_GAP_THRESHOLD;
}

/** 带上节流：距上次重注入不足间隔 ⇒ 本拍不动。 */
export function shouldReinjectNow(
  gap: number | null,
  lastAtMs: number,
  nowMs: number,
): boolean {
  return needsTruthReinject(gap) && nowMs - lastAtMs >= DESYNC_REINJECT_MIN_INTERVAL_MS;
}

/**
 * 合成「引擎错位」派生标志（ADR-459 P0-1）：视觉探针 ∪ Rust 失同步，任一成立即停。
 * 纯函数，供单测覆盖「Rust 恢复后组合态必须回落」。
 */
export function combineEngineMisaligned(visual: boolean, rust: boolean): boolean {
  return visual || rust;
}

/**
 * Rust 收束点结论 → 下一拍 `rustDesyncDegraded`（ADR-459 P0-1）。
 *
 * `verdict` 缺失（未对账/无会话）⇒ 保持原值（不猜恢复）；`degraded=false`（连续回容忍带）
 * ⇒ 清除；`degraded=true` ⇒ 置位。纯函数，供单测覆盖降级/恢复迁移。
 */
export function nextRustDesyncDegraded(
  prev: boolean,
  verdict: { degraded: boolean } | null | undefined,
): boolean {
  if (!verdict) return prev;
  return verdict.degraded === true;
}
