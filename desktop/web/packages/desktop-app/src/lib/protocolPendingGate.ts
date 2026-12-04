/**
 * ADR-444 D3.2：协议阵亡换人 pending 的「等待真实换入观测」判定（单点）。
 *
 * 为什么存在：协议真值注入把出战位判为阵亡后，引擎会得到 `source=protocol_truth`
 * 的换人 pending。此时驱动层**不得**自动选 `alive[0]`——猜错会让错宠的入场特性
 * 先结算、真宠漏结算（T3/T4 焦点错位的下游根因之一）。等待态由浮窗/军师显式呈现，
 * 真实换入观测到达后由 Rust 侧 `apply_protocol_switch` 显式应用。
 *
 * 判定口径：
 * - 只有 `type === 'switch'` 且 `source === 'protocol_truth'` 才受限；
 * - `waiting` 缺省（旧载荷）按 `true` 处理（保守：不猜）；显式 `false` 才允许自动解。
 */
export interface ProtocolPendingView {
  type: string;
  source?: string;
  waiting?: boolean;
}

export function isProtocolWaitingPending(pending: ProtocolPendingView | null | undefined): boolean {
  if (!pending || pending.type !== 'switch') return false;
  return pending.source === 'protocol_truth' && pending.waiting !== false;
}
