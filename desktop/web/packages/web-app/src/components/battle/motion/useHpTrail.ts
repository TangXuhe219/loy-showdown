/**
 * HP 条残影（ADR-336 · 2026-11-11 从 BattleStage.SideBar 收成共享）。
 *
 * 掉血时白段先停在旧值，下一个绘制帧起由 CSS transition 按 `hpTrailDuration`
 * 慢速收回（主条走 durationNormal，更快 ⇒ 天然形成「白段滞后」），读出
 * 「这一下掉了多少」。互搏页卡片（PetBattleCard）与三模式信息栏（SideBar）共用。
 *
 * - 纯函数 `hpTrailTarget` 可独立单测（残影分支测试）；
 * - 回血/换人/回放跳帧：残影直接对齐（不做「反向拉长」这种假动画）；
 * - reduced-motion：残影整体禁用（用户指定口径；主条仍按令牌过渡到新值）。
 */
import { useEffect, useRef, useState } from 'react';
import { usePrefersReducedMotion } from './usePrefersReducedMotion';

/** 残影目标宽度：掉血 = 停在旧值（等收回）；回血/不变 = 直接对齐新值。 */
export function hpTrailTarget(prevRatio: number, ratio: number): number {
  return ratio < prevRatio ? prevRatio : ratio;
}

/**
 * @param ratio 当前 HP 比值（0..1）
 * @param opts.enabled false = 组件层显式关闭（缺省开；reduced-motion 由本钩子自行处理）
 * @returns trail = 残影宽度；lagging = 是否处于滞后态（false 时渲染层不画残影）
 */
export function useHpTrail(ratio: number, opts?: { enabled?: boolean }): { trail: number; lagging: boolean } {
  const reducedMotion = usePrefersReducedMotion();
  const enabled = opts?.enabled ?? true;
  const active = enabled && !reducedMotion;

  const prevRatioRef = useRef(ratio);
  const [trail, setTrail] = useState(ratio);

  useEffect(() => {
    const prev = prevRatioRef.current;
    prevRatioRef.current = ratio;
    if (!active) {
      // 禁用态：残影贴住当前值（不滞后、不闪烁）。
      setTrail(ratio);
      return undefined;
    }
    if (ratio < prev) {
      setTrail(prev);
      // 用 rAF 而不是 setTimeout：不需要凭空发明一个延迟时长（令牌里没有这一档）；
      // 双帧确保浏览器先绘制「停在旧值」的一帧，再触发过渡收回。
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setTrail(ratio));
      });
      return () => cancelAnimationFrame(raf);
    }
    setTrail(hpTrailTarget(prev, ratio));
    return undefined;
  }, [ratio, active]);

  return { trail, lagging: trail > ratio };
}
