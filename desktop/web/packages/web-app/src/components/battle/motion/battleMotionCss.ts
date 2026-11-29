/**
 * 战斗动效 keyframes 与「动作 → CSS 动画」映射（ADR-336 / ADR-373）——**纯模块，无 JSX**。
 *
 * `spriteAnimationOf` 为立绘（BattleStage Sprite）与卡片（PetBattleCard）共用单点；
 * 时长/位移/缓动全部来自 `animation.battle` 令牌（L1-007/L1-008），禁止裸值。
 *
 * ADR-373 用户口径：
 * - 共鸣魔法固定单一淡色光环，不做三色；
 * - 阵亡不旋转：不急的左右抖动 → 缩小 → 淡出；
 * - 换人保留两段 swap-in（旧画面淡出 → 新宠滑入回弹）。
 */
import { animation } from '@loyshowdown/shared-ui';
import type { MotionAction } from './battleMotionPlan';

/** 全部战斗动效 keyframes（消费方挂一次即可，见 BattleMotionStyle）。 */
export const BATTLE_MOTION_CSS = `
  @keyframes loyBattleShakeLight {
    0%, 100% { transform: translateX(0); }
    25% { transform: translateX(calc(${animation.battle.shakeDistance} * -0.5)); }
    75% { transform: translateX(calc(${animation.battle.shakeDistance} * 0.5)); }
  }
  @keyframes loyBattleShakeHeavy {
    0%, 100% { transform: translateX(0); }
    20% { transform: translateX(calc(${animation.battle.shakeDistance} * -1)); }
    50% { transform: translateX(${animation.battle.shakeDistance}); }
    80% { transform: translateX(calc(${animation.battle.shakeDistance} * -0.5)); }
  }
  @keyframes loyBattleLungeLeft {
    0%, 100% { transform: translateX(0); }
    45% { transform: translateX(${animation.battle.lungeDistance}); }
  }
  @keyframes loyBattleLungeRight {
    0%, 100% { transform: translateX(0); }
    45% { transform: translateX(calc(${animation.battle.lungeDistance} * -1)); }
  }
  @keyframes loyBattleHitShake {
    0%, 100% { transform: translateX(0); }
    30% { transform: translateX(calc(${animation.battle.shakeDistance} * -1)); }
    70% { transform: translateX(${animation.battle.shakeDistance}); }
  }
  @keyframes loyBattleStatusCast {
    0%, 100% { transform: translateY(0) scale(1); }
    45% { transform: translateY(calc(${animation.battle.statusCastRise} * -1)) scale(1.03); }
  }
  @keyframes loyBattleGuardBraceLeft {
    0%, 100% { transform: translateX(0) scale(1); }
    40%, 70% { transform: translateX(calc(${animation.battle.guardDistance} * -1)) scale(0.94); }
  }
  @keyframes loyBattleGuardBraceRight {
    0%, 100% { transform: translateX(0) scale(1); }
    40%, 70% { transform: translateX(${animation.battle.guardDistance}) scale(0.94); }
  }
  @keyframes loyBattleResonanceCast {
    0%, 100% { transform: translateY(0) scale(1); }
    45% { transform: translateY(calc(${animation.battle.resonanceRise} * -1)) scale(1.04); }
  }
  @keyframes loyBattleFaintCollapse {
    0% { transform: translateX(0) scale(1); opacity: 1; }
    9% { transform: translateX(calc(${animation.battle.faintShakeDistance} * -1)) scale(1); opacity: 1; }
    18% { transform: translateX(${animation.battle.faintShakeDistance}) scale(1); opacity: 1; }
    27% { transform: translateX(calc(${animation.battle.faintShakeDistance} * -0.8)) scale(1); opacity: 1; }
    36% { transform: translateX(calc(${animation.battle.faintShakeDistance} * 0.8)) scale(1); opacity: 1; }
    45% { transform: translateX(calc(${animation.battle.faintShakeDistance} * -0.5)) scale(1); opacity: 1; }
    54% { transform: translateX(0) scale(1); opacity: 1; }
    100% { transform: translateX(0) scale(${animation.battle.faintEndScale}); opacity: ${animation.battle.faintEndOpacity}; }
  }
  @keyframes loyBattleReviveRise {
    from { transform: translateY(${animation.battle.faintShakeDistance}) scale(${animation.battle.faintEndScale}); opacity: ${animation.battle.faintEndOpacity}; }
    to { transform: translateY(0) scale(1); opacity: 1; }
  }
  @keyframes loyBattleSwapInLeft {
    0% { transform: translateX(0) scale(1); opacity: 1; }
    12% { transform: translateX(0) scale(0.85); opacity: 0; }
    42% { transform: translateX(calc(${animation.battle.swapDistance} * -1)) scale(0.9); opacity: 0; }
    85% { transform: translateX(calc(${animation.battle.swapDistance} * 0.08)) scale(1.02); opacity: 1; }
    100% { transform: translateX(0) scale(1); opacity: 1; }
  }
  @keyframes loyBattleSwapInRight {
    0% { transform: translateX(0) scale(1); opacity: 1; }
    12% { transform: translateX(0) scale(0.85); opacity: 0; }
    42% { transform: translateX(${animation.battle.swapDistance}) scale(0.9); opacity: 0; }
    85% { transform: translateX(calc(${animation.battle.swapDistance} * -0.08)) scale(1.02); opacity: 1; }
    100% { transform: translateX(0) scale(1); opacity: 1; }
  }
  @keyframes loyBattleFlash {
    from { opacity: 0; }
    35% { opacity: 1; }
    to { opacity: 0; }
  }
  @keyframes loyBattleStatusRing {
    from { transform: scale(0.6); opacity: 0.5; }
    to { transform: scale(1.3); opacity: 0; }
  }
  @keyframes loyBattleGuardRing {
    from { transform: scale(0.95); opacity: 0.6; }
    to { transform: scale(1.15); opacity: 0; }
  }
  @keyframes loyBattleResonanceRing {
    from { transform: scale(0.5); opacity: 0.45; }
    to { transform: scale(1.6); opacity: 0; }
  }
  @keyframes loyBattleSwapRing {
    from { transform: scale(0.8); opacity: 0.5; }
    to { transform: scale(1.25); opacity: 0; }
  }
`;

/** 「动作 → CSS 动画」解析结果（name = keyframes 名；duration = 令牌时长）。 */
export interface SpriteAnimation {
  name: string;
  duration: string;
}

/**
 * 动作 → CSS 动画（立绘与卡片共用；facing = 单位站在场地哪一侧：
 * left = 我方（朝右冲/朝左退），right = 敌方（朝左冲/朝右退））。
 *
 * 9 动作全部可渲染；`idle`/未知值 ⇒ 静止（null）。
 * 应对的「慢放」不在这里表达：渲染层按 plan 的 slowAtMs/slowFactor 在动画中途
 * 调 playbackRate（Web），因此 CSS 时长仍是令牌原值。
 */
export function spriteAnimationOf(
  action: MotionAction | undefined | null,
  facing: 'left' | 'right',
): SpriteAnimation | null {
  switch (action) {
    case 'attack-lunge':
      return {
        name: facing === 'left' ? 'loyBattleLungeLeft' : 'loyBattleLungeRight',
        duration: animation.battle.lungeDuration,
      };
    case 'status-cast':
      return { name: 'loyBattleStatusCast', duration: animation.battle.statusCastDuration };
    case 'guard-brace':
      return {
        name: facing === 'left' ? 'loyBattleGuardBraceLeft' : 'loyBattleGuardBraceRight',
        duration: animation.battle.guardDuration,
      };
    case 'resonance-cast':
      return { name: 'loyBattleResonanceCast', duration: animation.battle.resonanceDuration };
    case 'hit-shake':
      return { name: 'loyBattleHitShake', duration: animation.battle.shakeDuration };
    case 'faint-collapse':
      return { name: 'loyBattleFaintCollapse', duration: animation.battle.faintCollapseDuration };
    case 'revive-rise':
      return { name: 'loyBattleReviveRise', duration: animation.battle.faintDuration };
    case 'swap-in':
      return {
        name: facing === 'left' ? 'loyBattleSwapInLeft' : 'loyBattleSwapInRight',
        duration: animation.battle.swapDuration,
      };
    default:
      return null;
  }
}
