/**
 * 动效状态 → 舞台动效下发（ADR-336 / ADR-373）。
 *
 * 在线/本地 AI/回放/互搏四页的映射代码逐字相同（L2-011），收成单点；互搏页走自己的
 * 卡片形态（PetBattleCard），不经此映射，但用同一个 `BattleMotionState`。
 *
 * ADR-373 新增 `slowAtMs/slowFactor`（应对编排的被应对方慢放）与动作/闪白 order
 * （渲染层重启动画、调度器按 order 保活）。
 */
import type { StageMotion } from '../BattleStage';
import type { BattleMotionState } from './useBattleMotion';

export function toStageMotion(state: BattleMotionState): StageMotion {
  const my = state.activeUnits.find((u) => u.side === 'my');
  const opp = state.activeUnits.find((u) => u.side === 'opp');
  const myFlash = state.activeFlashes.find((f) => f.side === 'my');
  const oppFlash = state.activeFlashes.find((f) => f.side === 'opp');
  return {
    myAction: my?.action,
    oppAction: opp?.action,
    myActionOrder: my?.order,
    oppActionOrder: opp?.order,
    myActionDurationMs: my?.durationMs,
    oppActionDurationMs: opp?.durationMs,
    mySlowAtMs: my?.slowAtMs,
    oppSlowAtMs: opp?.slowAtMs,
    mySlowFactor: my?.slowFactor,
    oppSlowFactor: opp?.slowFactor,
    myFlash: myFlash?.tier,
    oppFlash: oppFlash?.tier,
    myFlashOrder: myFlash?.order,
    oppFlashOrder: oppFlash?.order,
    flashDurationMs: state.flashDurationMs,
    // 震屏是全场效果（不区分哪一侧），力度分级本身承载「这一下有多重」。
    shake: state.activeShake?.power,
    shakeDurationMs: state.shakeDurationMs,
  };
}
