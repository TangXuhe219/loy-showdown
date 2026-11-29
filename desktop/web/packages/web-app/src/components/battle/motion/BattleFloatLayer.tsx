/**
 * 计划驱动伤害浮字层（ADR-336 · 2026-11-11）。
 *
 * ## 为什么浮字由 plan 驱动
 *
 * 在线对战页原先在 WS 回调里把本回合全部伤害一次性塞进 state（「横幅还在念第一条、
 * 屏上已飘完三下伤害」的错位）；本地 AI/回放/互搏页干脆没有浮字。四页统一改为消费
 * `motionState.activeFloats`（当前拍的浮字，与横幅同刻）——本组件负责「当前拍 → 屏上
 * 驻留列表」的生命周期：入列后按 `animation.battle.floatDuration` 驻留并自动移除，
 * 页面零逻辑（此前批量提取 + id 发号 + onDone 回收三件套全部退役）。
 *
 * 定位对齐 battle_field.dart _DamageNumberLayer：我方左下（立绘上方）、敌方右上，
 * 同侧多条按 plan 的 index 横向错峰。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { DamageNumber } from '../DamageNumber';
import type { BattleSide } from './battleSideOfPet';
import type { FloatSpec } from './battleMotionPlan';

interface LiveFloat extends FloatSpec {
  key: number;
}

/**
 * 读取浮字令牌的实际毫秒数（生成产物是 CSS 变量字符串，定时器需要数值）；
 * 读取失败回落 900ms（= 令牌登记值，与 tokens.json 单源一致）。
 */
function floatDurationMs(): number {
  if (typeof window === 'undefined') return 900;
  try {
    const raw = window.getComputedStyle(document.documentElement).getPropertyValue('--loy-dur-battle-float-duration').trim();
    const n = Number.parseFloat(raw);
    if (Number.isFinite(n) && n > 0) return n;
  } catch {
    // 环境不支持 computedStyle（测试/SSR）⇒ 回落登记值。
  }
  return 900;
}

/**
 * @param active 当前拍浮字（来自 `useBattleMotion(...).activeFloats`；空数组=无拍）
 * @param only   只显示某一侧（互搏页单卡片场景按侧过滤；整场层不传）
 * @param durationMs 浮字驻留时长（回放倍速缩放后的值；缺省读令牌）
 */
export function BattleFloatLayer({
  active,
  only,
  durationMs,
}: {
  active: FloatSpec[];
  only?: BattleSide;
  durationMs?: number;
}) {
  const [live, setLive] = useState<LiveFloat[]>([]);
  const seqRef = useRef(0);
  const prevActiveRef = useRef<FloatSpec[] | null>(null);
  const fallbackDurationMs = useMemo(floatDurationMs, []);
  const holdMs = durationMs ?? fallbackDurationMs;

  useEffect(() => {
    // 同一拍的引用不重复入列（IDLE 共享同一空数组引用）。
    if (prevActiveRef.current === active) return;
    prevActiveRef.current = active;
    const items = only ? active.filter((f) => f.side === only) : active;
    if (items.length === 0) return;
    const stamped = items.map((f) => ({ ...f, key: ++seqRef.current }));
    setLive((prev) => [...prev, ...stamped]);
    // 移除缓冲 +50ms 与 DamageNumber 既有口径一致（DOM 清理余量，非视觉时长）。
    const timers = stamped.map((item) =>
      setTimeout(() => setLive((prev) => prev.filter((x) => x.key !== item.key)), holdMs + 50),
    );
    return () => timers.forEach(clearTimeout);
  }, [active, only, holdMs]);

  if (live.length === 0) return null;
  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'visible', zIndex: 6 }}>
      {live.map((item) => (
        <div
          key={item.key}
          data-testid={`battle_plan_float_${item.side}`}
          style={{
            position: 'absolute',
            ...(item.side === 'my'
              ? { left: 28 + item.index * 22, bottom: 34 }
              : { right: 28 + item.index * 22, top: 30 }),
          }}
        >
          <DamageNumber text={item.text} kind={item.kind} durationMs={holdMs} />
        </div>
      ))}
    </div>
  );
}
