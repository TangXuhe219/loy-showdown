/**
 * 引擎回合错位自愈策略（A2，2026-11-04）。
 *
 * 背景：`assistantSessionTrace` 早已把 `|engineTurn − protocolTurn| > 2` 标成
 * `state_turn_desync`，但只留痕、不处置；引擎一旦整局跑到协议前面，军师/伤害预估
 * 会基于错误回合冻结。本模块只做**纯策略**（可单测），执行（真值重注入/降级）留在
 * `assistantAutoPoller`。
 *
 * 口径：
 * - 只处理「引擎领先协议」；引擎落后由既有协议漏帧保底追赶（ADR-132 P1）。
 * - 连续 2 次重注入仍错位 ⇒ 降级（停引擎推进，面板回落协议真值展示）。
 * - `gap <= 2` 视为容忍带（与 trace 阈值同口径），并清零连击。
 * - 已降级后不再动作；回升走既有 `probeFieldMisalignment` 的 P0-5 通道。
 */

/** 与 `assistantSessionTrace` 的 `state_turn_desync` 同阈值（>2）。 */
export const DESYNC_GAP_THRESHOLD = 2;

/** 最多重注入次数；用尽仍错位 ⇒ 降级。 */
export const DESYNC_MAX_REINJECT = 2;

export interface DesyncGuardState {
  /** 已执行的重注入次数（0..DESYNC_MAX_REINJECT）。 */
  attempts: number;
  /** 已降级（终态，直到新局/会话重建复位）。 */
  degraded: boolean;
}

export type DesyncAction = 'none' | 'reinject' | 'degrade';

export function initialDesyncState(): DesyncGuardState {
  return { attempts: 0, degraded: false };
}

/**
 * 单拍判定。`gap = engineTurn - protocolTurn`；null/非有限/≤阈值 = 无错位。
 *
 * 纯函数：不读时间、不写全局，调用方负责执行与复位。
 */
export function nextDesyncProbe(
  state: DesyncGuardState,
  gap: number | null,
): { state: DesyncGuardState; action: DesyncAction } {
  if (state.degraded) return { state, action: 'none' };
  if (gap == null || !Number.isFinite(gap) || gap <= DESYNC_GAP_THRESHOLD) {
    return {
      state: state.attempts === 0 ? state : { attempts: 0, degraded: false },
      action: 'none',
    };
  }
  if (state.attempts < DESYNC_MAX_REINJECT) {
    return {
      state: { attempts: state.attempts + 1, degraded: false },
      action: 'reinject',
    };
  }
  return { state: { attempts: state.attempts, degraded: true }, action: 'degrade' };
}
