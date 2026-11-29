/**
 * 「队伍成员卡片组 展开/收起」偏好 Hook（2026-11-24）。
 *
 * 状态单源 = `core/slotCardsPreference`（账号级持久化 + 同会话订阅广播）：
 * 编辑队伍页与阵容广场详情共用本 hook，一处切换另一处即时跟随。
 */
import { useEffect, useState } from 'react';
import {
  getSlotCardsExpanded,
  setSlotCardsExpanded,
  subscribeSlotCardsExpanded,
} from '../core/slotCardsPreference';

export function useSlotCardsExpanded(): [boolean, (expanded: boolean) => void] {
  const [expanded, setExpanded] = useState<boolean>(getSlotCardsExpanded);
  useEffect(() => subscribeSlotCardsExpanded(setExpanded), []);
  return [expanded, setSlotCardsExpanded];
}
