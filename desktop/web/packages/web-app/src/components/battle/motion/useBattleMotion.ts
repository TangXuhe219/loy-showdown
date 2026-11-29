/**
 * 对战动效调度器（ADR-336 / ADR-373）。
 *
 * ## 职责
 *
 * 把 `buildMotionPlan` 的**拍（beat）**按计划自带的 `atMs` 播放，并把「当前正在演
 * 哪一拍」暴露给渲染层。它不产生任何新的判断（判断全在纯函数里），只做时序。
 *
 * ## 与战报横幅同刻
 *
 * 指标：横幅第 k 行出现在 `firstRowAtMs + k×step`，计划层的 `beat.atMs` 用同一公式
 * （Web `firstRowAtMs=step` / Android 0）。旧实现按 `(row+1)*step` 自建序列，已由
 * 计划层统一。
 *
 * ## 按侧生命周期（ADR-373）
 *
 * 旧实现「每拍整体替换 frame」会在下一拍/延迟动作到达时打断上一动作（反击场景
 * 被应对方先演、应对动作 30% 才插入，整体替换必然截断）。现在：
 * - 每个单位动作只更新自己那一侧，到期按 `order` 清除，不误清同侧新动作；
 * - 延迟项（命中点 / 应对插入点）在该时刻才激活；
 * - 慢放动作由渲染层调 playbackRate，调度器按 `effectiveDurationMs` 保活。
 *
 * ## 降级
 *
 * - `prefers-reduced-motion: reduce` ⇒ 建计划时丢掉位移/震屏/闪白，**浮字仍在**；
 * - 空计划 ⇒ 立即清空，只保留 `durationMs/rowCount`（回放仍按横幅行数驻留）；
 * - 新计划到达 ⇒ 取消旧计划（后一手覆盖前一手，与引擎结算顺序一致）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildMotionPlan,
  type EventLike,
  type FlashSpec,
  type FloatSpec,
  type ShakeSpec,
  type UnitMotion,
} from './battleMotionPlan';
import { motionTimingOf } from './motionTiming';
import { usePrefersReducedMotion } from './usePrefersReducedMotion';
import { EVENT_DISPLAY_SPEED_MILLIS, useBattleSettingsStore } from '../../../stores/battleSettingsStore';

export interface BattleMotionState {
  /** 当前每个侧别正在演的动作（同侧收敛为最后一个：新动作覆盖旧动作）。 */
  activeUnits: UnitMotion[];
  /** 当前拍正在显示的浮字（浮字层按引用变化入列）。 */
  activeFloats: FloatSpec[];
  /** 当前震屏（null = 不震）。 */
  activeShake: ShakeSpec | null;
  /** 当前闪白单位。 */
  activeFlashes: FlashSpec[];
  /** 本回合计划演完时刻（含浮字）；回放据此决定下一回合。 */
  durationMs: number;
  /** 本回合横幅行数（过滤 phase_start；无动效时也用于回放驻留）。 */
  rowCount: number;
  /** 浮字驻留时长（已按回放倍速缩放；浮字层/渲染层共用）。 */
  floatDurationMs: number;
  /** 震屏/闪白时长（已按回放倍速缩放）。 */
  shakeDurationMs: number;
  flashDurationMs: number;
}

interface MotionPlayState {
  activeUnits: UnitMotion[];
  activeFloats: FloatSpec[];
  activeShake: ShakeSpec | null;
  activeFlashes: FlashSpec[];
}

const EMPTY_FLOATS: FloatSpec[] = [];

const IDLE: MotionPlayState = {
  activeUnits: [],
  activeFloats: EMPTY_FLOATS,
  activeShake: null,
  activeFlashes: [],
};

export interface UseBattleMotionOptions {
  /**
   * 覆盖横幅步进（回放按 ReplayBar 速度换算：baseStep / speed）。
   * 缺省 = 用户设置的事件展示速度（在线/本地实战）。
   */
  stepMs?: number;
  /**
   * 回放倍速（2x ⇒ 动作/浮字/闪白/震屏时长全部压缩一半；0.5x ⇒ 翻倍）。
   * 缺省 = 1（在线/本地实战）。
   */
  timeScale?: number;
}

/**
 * 按事件流驱动动效。
 *
 * @param events 本回合事件（与战报横幅同一份数据源）
 * @param sideOfPet （精灵 id, 玩家 id?）→ 侧别（页面提供；返回 null 表示判不出，该条不出动作）
 * @param active 是否启用（页面不可见/对局未开始时可关，避免后台起定时器）
 * @param options.stepMs 覆盖横幅步进（回放用）
 */
export function useBattleMotion(
  events: EventLike[] | null,
  sideOfPet: ((petId: string, playerId?: string) => 'my' | 'opp' | null) | undefined,
  active = true,
  options?: UseBattleMotionOptions,
): BattleMotionState {
  const reducedMotion = usePrefersReducedMotion();
  const speed = useBattleSettingsStore((s) => s.eventDisplaySpeed);
  const stepMs = options?.stepMs ?? EVENT_DISPLAY_SPEED_MILLIS[speed];
  const timeScale = options?.timeScale ?? 1;
  const timing = useMemo(() => motionTimingOf(stepMs, timeScale), [stepMs, timeScale]);
  const [state, setState] = useState<MotionPlayState>(IDLE);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const generationRef = useRef(0);

  const plan = useMemo(() => {
    if (!events || events.length === 0 || !sideOfPet) return null;
    return buildMotionPlan({
      events,
      sideOfPet,
      reducedMotion,
      timing,
    });
  }, [events, sideOfPet, reducedMotion, timing]);

  useEffect(() => {
    const clearTimers = (): void => {
      for (const t of timersRef.current) clearTimeout(t);
      timersRef.current = [];
    };
    clearTimers();
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    const alive = (): boolean => generationRef.current === generation;

    if (!active || !plan) {
      setState(IDLE);
      return clearTimers;
    }
    if (plan.empty) {
      setState(IDLE);
      return clearTimers;
    }

    const schedule = (delayMs: number, fn: () => void): void => {
      const timer = setTimeout(() => {
        if (alive()) fn();
      }, Math.max(0, delayMs));
      timersRef.current.push(timer);
    };

    for (const beat of plan.beats) {
      // ── 单位动作：按侧覆盖 + 按 order 到期清除 ─────────────────────
      for (const unit of beat.units) {
        const at = beat.atMs + (unit.delayMs ?? 0);
        schedule(at, () => {
          setState((prev) => {
            const others = prev.activeUnits.filter((u) => u.side !== unit.side);
            return { ...prev, activeUnits: [...others, unit] };
          });
        });
        const duration = unit.effectiveDurationMs ?? timing.actionDurationMs[unit.action] ?? 0;
        schedule(at + duration, () => {
          setState((prev) => ({
            ...prev,
            activeUnits: prev.activeUnits.filter(
              (u) => !(u.side === unit.side && u.order === unit.order),
            ),
          }));
        });
      }

      // ── 浮字：同一激活时刻的批量入列（浮字层按引用变化追加） ─────────
      const floatsByAt = new Map<number, FloatSpec[]>();
      for (const float of beat.floats) {
        const at = beat.atMs + (float.delayMs ?? 0);
        const group = floatsByAt.get(at) ?? [];
        group.push(float);
        floatsByAt.set(at, group);
      }
      for (const [at, group] of floatsByAt) {
        schedule(at, () => setState((prev) => ({ ...prev, activeFloats: group })));
      }

      // ── 闪白：同侧覆盖 + order 到期清除 ────────────────────────────
      for (const flash of beat.flashes) {
        const at = beat.atMs + (flash.delayMs ?? 0);
        schedule(at, () => {
          setState((prev) => ({
            ...prev,
            activeFlashes: [
              ...prev.activeFlashes.filter((f) => f.side !== flash.side),
              flash,
            ],
          }));
        });
        schedule(at + timing.flashDurationMs, () => {
          setState((prev) => ({
            ...prev,
            activeFlashes: prev.activeFlashes.filter(
              (f) => !(f.side === flash.side && f.order === flash.order),
            ),
          }));
        });
      }

      // ── 震屏：全场一次性；旧震屏的到期不误清新震屏 ──────────────────
      for (const shake of beat.shakes) {
        const at = beat.atMs + (shake.delayMs ?? 0);
        schedule(at, () => setState((prev) => ({ ...prev, activeShake: shake })));
        schedule(at + timing.shakeDurationMs, () => {
          setState((prev) => (prev.activeShake === shake ? { ...prev, activeShake: null } : prev));
        });
      }
    }

    // 收尾：计划演完后统一清场（浮字层自管生命周期）。
    schedule(plan.endMs + 50, () => setState(IDLE));

    return clearTimers;
  }, [plan, timing, active]);

  return {
    ...state,
    durationMs: plan?.endMs ?? 0,
    rowCount: plan?.rowCount ?? 0,
    floatDurationMs: timing.floatDurationMs,
    shakeDurationMs: timing.shakeDurationMs,
    flashDurationMs: timing.flashDurationMs,
  };
}
