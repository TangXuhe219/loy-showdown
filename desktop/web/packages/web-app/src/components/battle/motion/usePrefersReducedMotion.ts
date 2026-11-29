/**
 * 系统「减少动态效果」偏好（ADR-336 共享钩子）。
 *
 * 原先 `useBattleMotion` 与 BattleStage 的降级提示各持一份相同实现（L2-011）；
 * HP 残影（useHpTrail）也要按它禁用 ⇒ 收成单点。SSR/测试环境无 matchMedia ⇒ false。
 */
import { useEffect, useState } from 'react';

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent): void => setReduced(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}
