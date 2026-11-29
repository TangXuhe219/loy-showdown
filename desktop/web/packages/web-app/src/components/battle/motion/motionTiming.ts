/**
 * 动效计划的时间参数（ADR-373）——把设计令牌翻译成 `MotionTiming`。
 *
 * 生成产物 `tokens.generated.ts` 的 `animation.battle` 是 CSS 变量字符串
 * （`var(--loy-dur-battle-lunge-duration, 260ms)`），调度器/计划层需要数值。
 * 这里读取字符串里的 fallback（= tokens.json 登记值），**不另写一份数值**；
 * battle 令牌不随主题覆盖，fallback 即真相。
 *
 * 平台差异：
 * - Web 横幅第 0 行在 `step` 后出现（`firstRowAtMs = step`）；
 * - Android 第 0 行立即出现（`firstRowAtMs = 0`）——Android 在自己的 timing 里传 0。
 */
import { animation } from '@loyshowdown/shared-ui';
import { ATTACK_IMPACT_PROGRESS, type MotionTiming } from './battleMotionPlan';

/** 从 CSS 时长字符串（`var(--x, 260ms)` / `260ms`）解析毫秒。 */
export function msOf(cssDuration: string): number {
  const matched = cssDuration.match(/([\d.]+)\s*ms/);
  return matched ? Number(matched[1]) : 0;
}

/**
 * 构造 Web 侧时间参数。
 *
 * @param stepMs 横幅步进（回放已按速度除过；这里不再缩放）
 * @param timeScale 回放倍速（2x ⇒ 动作/浮字/闪白/震屏时长全部除 2；0.5x ⇒ 翻倍）
 *
 * 用户 2026-11-20 口径：**2x 也要压缩动作时长**，不只是横幅步进。
 * 渲染层按 plan 的单位 `durationMs` 设 CSS animation-duration，调度器按同一
 * timing 计算到期时间——两处同一份缩放，不各写一套。
 */
export function motionTimingOf(stepMs: number, timeScale = 1): MotionTiming {
  const scale = Number.isFinite(timeScale) && timeScale > 0 ? timeScale : 1;
  const scaled = (ms: number): number => Math.max(1, Math.round(ms / scale));
  const lunge = msOf(animation.battle.lungeDuration);
  return {
    stepMs,
    firstRowAtMs: stepMs,
    impactDelayMs: scaled(lunge * ATTACK_IMPACT_PROGRESS),
    actionDurationMs: {
      idle: 0,
      'attack-lunge': scaled(lunge),
      'status-cast': scaled(msOf(animation.battle.statusCastDuration)),
      'guard-brace': scaled(msOf(animation.battle.guardDuration)),
      'resonance-cast': scaled(msOf(animation.battle.resonanceDuration)),
      'hit-shake': scaled(msOf(animation.battle.shakeDuration)),
      'faint-collapse': scaled(msOf(animation.battle.faintCollapseDuration)),
      'revive-rise': scaled(msOf(animation.battle.faintDuration)),
      'swap-in': scaled(msOf(animation.battle.swapDuration)),
    },
    floatDurationMs: scaled(msOf(animation.battle.floatDuration)),
    shakeDurationMs: scaled(msOf(animation.battle.shakeDuration)),
    flashDurationMs: scaled(msOf(animation.battle.flashDuration)),
  };
}
