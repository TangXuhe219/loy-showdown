/**
 * 「队伍成员卡片组 展开/收起全部配置」偏好（2026-11-24 用户口径）。
 *
 * 语义：
 * - `true` = 展开全部配置（**默认**，11-24 拍板：进行中的信息不该被藏）；
 * - `false` = 收起（只留立绘 / 名字 / 属性血脉 / 4 技能图标；技能名与定位标签不显示）。
 * - **账号级持久化**：服务端 `/settings/ui-hints` 扁平布尔 blob（键 `slot_cards_expanded`）
 *   + localStorage 镜像；换设备 / 重装后由 boot 拉取恢复。
 * - **编辑页 ↔ 阵容广场互通**：同一模块内订阅广播——一处切换，另一处（同会话已挂载时）即时跟随，
 *   跨会话由账号级偏好保证「展开就都展开，收起就都收起」。
 *
 * 读口径：镜像优先（首帧同步判定，无闪烁）；boot 时服务端拉取覆盖镜像；
 * 未登录 / 请求失败 = 保持镜像（降级不回退，L1-019）。写入：本地立即生效 + merge 补丁推送（失败静默）。
 */
import { settingsApi } from '../api/settings';
import { safeGetItem, safeSetItem } from '../utils/safeStorage';

/** 服务端扁平布尔键（新增偏好只加键，无需服务端迁移）。 */
export const SLOT_CARDS_EXPANDED_KEY = 'slot_cards_expanded';
/** localStorage 镜像键。 */
const LOCAL_KEY = 'loy.team.slotCardsExpanded.v1';

type Listener = (expanded: boolean) => void;
const listeners = new Set<Listener>();

/** 读当前偏好（镜像优先；无镜像 = 默认展开）。 */
export function getSlotCardsExpanded(): boolean {
  return safeGetItem(LOCAL_KEY) !== '0';
}

function notify(expanded: boolean): void {
  for (const fn of listeners) fn(expanded);
}

/** 写偏好：本地镜像立即生效 + 广播 + 账号级 merge 推送（未登录/失败静默）。 */
export function setSlotCardsExpanded(expanded: boolean): void {
  safeSetItem(LOCAL_KEY, expanded ? '1' : '0');
  notify(expanded);
  void settingsApi.putUiHints({ [SLOT_CARDS_EXPANDED_KEY]: expanded }).catch(() => {
    // 未登录 / 离线：本地已生效；下次 boot 拉取以服务端为准
  });
}

/** 订阅（返回退订函数）：同会话内两页即时互通。 */
export function subscribeSlotCardsExpanded(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** boot 同步：服务端扁平 blob → 覆盖本地镜像（键缺席 = 保持现状）。 */
export async function syncSlotCardsExpandedOnBoot(): Promise<void> {
  try {
    const remote = await settingsApi.getUiHints();
    if (typeof remote?.[SLOT_CARDS_EXPANDED_KEY] === 'boolean') {
      const expanded = remote[SLOT_CARDS_EXPANDED_KEY];
      safeSetItem(LOCAL_KEY, expanded ? '1' : '0');
      notify(expanded);
    }
  } catch {
    // 未登录 / 请求失败：保持镜像（降级不回退）
  }
}
