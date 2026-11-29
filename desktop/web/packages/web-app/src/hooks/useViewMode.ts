/**
 * 列表视图模式偏好（跨会话保留用户的呈现选择）。
 *
 * 场景：精灵图鉴 / 技能图鉴等列表页的「卡片 ↔ 紧凑列表 ↔ 图标网格」切换——
 * 用户选过一次就不该每次回页面都重置，否则密度调节形同虚设。
 *
 * 存取口径与 useBattleLayoutMode 一致（localStorage + key 前缀 `loy.`），
 * 非法值/存储不可用一律回落默认，不阻断首屏（L2 容错）。白名单校验避免脏值
 * 把页面渲染成不存在的分支。
 *
 * ✅ 符合 L1-016（视图偏好口径单点收敛）、L1-013（IO 经 utils 层）
 */
import { useCallback, useState } from 'react';
import { safeGetItem, safeSetItem } from '../utils/safeStorage';

/**
 * @param storageKey localStorage 键（建议 `loy.views.<page>`）
 * @param defaultValue 缺省模式（也是脏值回落值）
 * @param allowed 合法模式白名单
 */
export function useViewMode<T extends string>(
  storageKey: string,
  defaultValue: T,
  allowed: readonly T[],
): { mode: T; setMode: (next: T) => void } {
  const [mode, setModeState] = useState<T>(() => {
    const raw = safeGetItem(storageKey);
    return raw != null && (allowed as readonly string[]).includes(raw) ? (raw as T) : defaultValue;
  });

  const setMode = useCallback(
    (next: T) => {
      setModeState(next);
      safeSetItem(storageKey, next);
    },
    [storageKey],
  );

  return { mode, setMode };
}
