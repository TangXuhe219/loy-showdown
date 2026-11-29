/**
 * 对战页 / 首发确认页的朝向模式（ADR-053 AD-4 / AD-5）
 *
 * 参考端口径：`LayoutMode.auto | landscape | portrait`，`auto` 时按
 * **宽高比 ≥ 1.2** 判横屏（`BattleTheme.landscapeAspectThreshold`）；
 * 底栏「切换竖屏 / 切换横屏」按钮循环 auto → landscape → portrait → auto，
 * 选择跨会话保留（参考端存 provider 层，Web 存本地偏好）。
 *
 * 供「首发确认页」与「对战页」共用（同一套断点与切换入口，不各自推断）。
 * ✅ 符合 L1-016（收敛不变量）、L2-018（无视觉硬编码）、ADR-053
 */
import { useCallback, useEffect, useState } from 'react';
import { safeGetItem, safeSetItem } from '../utils/safeStorage';

/** 朝向模式（auto = 跟随窗口宽高比） */
export type BattleLayoutMode = 'auto' | 'landscape' | 'portrait';

/** 横屏判定阈值（对齐参考端 landscapeAspectThreshold = 1.2） */
export const LANDSCAPE_ASPECT_THRESHOLD = 1.2;

/** 本地偏好键（跨会话保留用户的手动朝向选择） */
const STORAGE_KEY = 'loy.battle.layoutMode';

/** 读本地偏好（非法值回落 auto） */
function readStoredMode(): BattleLayoutMode {
  const raw = safeGetItem(STORAGE_KEY);
  return raw === 'landscape' || raw === 'portrait' ? raw : 'auto';
}

/**
 * 朝向模式 hook。
 * @returns mode 已解析的当前模式（auto / landscape / portrait）、isLandscape 生效朝向、toggle 循环切换
 */
export function useBattleLayoutMode(): {
  mode: BattleLayoutMode;
  isLandscape: boolean;
  toggle: () => void;
} {
  const [mode, setMode] = useState<BattleLayoutMode>(readStoredMode);
  const [aspect, setAspect] = useState<number>(() =>
    typeof window === 'undefined' || window.innerHeight === 0 ? 1 : window.innerWidth / window.innerHeight,
  );

  // 窗口尺寸变化 → 重算宽高比（auto 模式据此判横屏）
  useEffect(() => {
    const onResize = () => {
      if (window.innerHeight > 0) setAspect(window.innerWidth / window.innerHeight);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const toggle = useCallback(() => {
    setMode((prev) => {
      const next: BattleLayoutMode = prev === 'auto' ? 'landscape' : prev === 'landscape' ? 'portrait' : 'auto';
      safeSetItem(STORAGE_KEY, next);
      return next;
    });
  }, []);

  const isLandscape = mode === 'auto' ? aspect >= LANDSCAPE_ASPECT_THRESHOLD : mode === 'landscape';
  return { mode, isLandscape, toggle };
}
