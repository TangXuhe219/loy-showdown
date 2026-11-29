/**
 * 自施动作光环（ADR-373）：状态施法 / 防御格挡 / 共鸣 / 换人的淡色视觉提示。
 *
 * **不含任何应对特效**（用户 2026-11-20 口径：不要金环、不要应对标签；应对只靠
 * 「被应对动作先出 → 30% 应对动作插入 → 被应对慢放」的编排表达）。
 *
 * 光环颜色一律走主题语义色 + `tint`，不新造颜色令牌；动画时长来自
 * `animation.battle` 令牌，keyframes 见 `battleMotionCss.BATTLE_MOTION_CSS`。
 */
import type { ReactElement } from 'react';
import { animation, colors, tint } from '@loyshowdown/shared-ui';
import type { MotionAction } from './battleMotionPlan';

export interface BattleActionAuraProps {
  action?: MotionAction | null;
  /** 动作序号：同动作连播时作为 key 重挂光环，避免 CSS 动画不重启。 */
  token?: number;
  /** 动作基准时长（已按回放倍速缩放；缺省 = 令牌原值）。 */
  durationMs?: number;
}

interface RingSpec {
  color: string;
  keyframes: string;
  duration: string;
  /** 光环相对立绘容器的内缩（%）。 */
  inset?: string;
}

function ringOf(action: MotionAction): RingSpec | null {
  switch (action) {
    case 'status-cast':
      return {
        // 淡蓝柔光：证明「这一手是状态技能」，不抢伤害读数的注意力。
        color: tint(colors.primary, 40),
        keyframes: 'loyBattleStatusRing',
        duration: animation.battle.statusCastDuration,
      };
    case 'guard-brace':
      return {
        // 淡钢蓝护盾环：与状态柔光区分，朝向不敏感（盾是绕身的）。
        color: tint(colors.primary, 32),
        keyframes: 'loyBattleGuardRing',
        duration: animation.battle.guardDuration,
      };
    case 'resonance-cast':
      return {
        // 用户口径：共鸣固定单一颜色、淡一点（不做三色）。
        color: tint(colors.primary, 28),
        keyframes: 'loyBattleResonanceRing',
        duration: animation.battle.resonanceDuration,
        inset: '4%',
      };
    case 'swap-in':
      return {
        // 换人提示环：与滑入动作同拍，帮助一眼看出「这只刚上场」。
        color: tint(colors.primary, 30),
        keyframes: 'loyBattleSwapRing',
        duration: animation.battle.swapDuration,
        inset: '6%',
      };
    default:
      return null;
  }
}

export function BattleActionAura({ action, token, durationMs }: BattleActionAuraProps): ReactElement | null {
  if (!action) return null;
  const ring = ringOf(action);
  if (!ring) return null;
  const duration = durationMs != null ? `${durationMs}ms` : ring.duration;
  return (
    <span
      key={token ?? action}
      data-testid="battle_action_aura"
      data-action={action}
      style={{
        position: 'absolute',
        inset: ring.inset ?? '10%',
        borderRadius: '50%',
        border: `2px solid ${ring.color}`,
        boxShadow: `0 0 12px ${ring.color}`,
        pointerEvents: 'none',
        opacity: 0,
        animation: `${ring.keyframes} ${duration} ${animation.easing} forwards`,
      }}
    />
  );
}
