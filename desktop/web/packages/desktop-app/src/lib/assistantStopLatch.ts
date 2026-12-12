/**
 * ADR-468 D4 v3：停局闩清除判据（纯函数单测面；三审修复）。
 *
 * 闩语义 =「用户主动停止 ⇒ 本局不再自动开局」。清除只发生在**本局真正结束**时：
 * - `protocol_settle`：协议结算帧（本局权威结束）⇒ 清；
 * - `new_game_boundary`：下一局边界收掉上一局（本局已消失）⇒ 清；
 * - `silent_leave`：静默离开检测（本局已消失）⇒ 清；
 * - `manual_stop`：用户点「结束」的对局中兜底收尾（ADR-252：胜负未判定的写历史收尾，
 *   **不是真实结算**）⇒ **不清**——用户「本局不再自动开」的意图仍然有效，闩保持到
 *   真结算 / 新局边界 / 静默离开 / 显式开局。三审实锤：此前 settleBattle 无条件清闩，
 *   停止调用链内部的 manual_stop 收尾在同链把闩自清，语境②局中重边界可穿透等值辅判
 *   自动重开（「刚关又开」主链复活）。
 *
 * 同型守卫泛化提醒：`settleBattle` 是四路共用收尾入口，任何「真实结算」语义守卫
 * 都必须按 endReason 参数区分，不得挂在函数体内的无条件路径上。
 */
export type BattleEndReason = 'protocol_settle' | 'manual_stop' | 'new_game_boundary' | 'silent_leave';

export function stopLatchShouldClear(endReason: BattleEndReason): boolean {
  return endReason !== 'manual_stop';
}
