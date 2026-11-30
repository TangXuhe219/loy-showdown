/**
 * 「玩家榜 精灵小头像显示」偏好（ADR-435，2026-11-30 用户口径）。
 *
 * 语义：
 * - `true` = 玩家榜每行第二行展示上榜精灵小头像条；
 * - `false` = **默认**，关闭即原本 UI（单行，无第二行）；
 * - **账号级持久化**：服务端 `/settings/ui-hints` 扁平布尔 blob（键 `game_rank_spirits_shown`）
 *   + localStorage 镜像；换设备 / 重装后由 boot 拉取恢复。
 *
 * 读口径：镜像优先（首帧同步判定，无闪烁）；boot 时服务端拉取覆盖镜像；
 * 未登录 / 请求失败 = 保持镜像（降级不回退，L1-019）。写入：本地立即生效 + merge 补丁推送（失败静默）。
 * 模式照抄 `slotCardsPreference.ts`（该通道为合并补丁语义，新增键零迁移）。
 */
import { settingsApi } from '../api/settings';
import { safeGetItem, safeSetItem } from '../utils/safeStorage';

/** 服务端扁平布尔键（新增偏好只加键，无需服务端迁移）。 */
export const GAME_RANK_SPIRITS_SHOWN_KEY = 'game_rank_spirits_shown';
/** localStorage 镜像键。 */
const LOCAL_KEY = 'loy.gameRank.spiritsShown.v1';

type Listener = (shown: boolean) => void;
const listeners = new Set<Listener>();

/** 读当前偏好（镜像优先；无镜像 = 默认关闭 = 原本 UI）。 */
export function getGameRankSpiritsShown(): boolean {
  return safeGetItem(LOCAL_KEY) === '1';
}

function notify(shown: boolean): void {
  for (const fn of listeners) fn(shown);
}

/** 写偏好：本地镜像立即生效 + 广播 + 账号级 merge 推送（未登录/失败静默）。 */
export function setGameRankSpiritsShown(shown: boolean): void {
  safeSetItem(LOCAL_KEY, shown ? '1' : '0');
  notify(shown);
  void settingsApi.putUiHints({ [GAME_RANK_SPIRITS_SHOWN_KEY]: shown }).catch(() => {
    // 未登录 / 离线：本地已生效；下次 boot 拉取以服务端为准
  });
}

/** 订阅（返回退订函数）：同会话内切换即时生效。 */
export function subscribeGameRankSpiritsShown(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** boot 同步：服务端扁平 blob → 覆盖本地镜像（键缺席 = 保持现状）。 */
export async function syncGameRankSpiritsShownOnBoot(): Promise<void> {
  try {
    const remote = await settingsApi.getUiHints();
    if (typeof remote?.[GAME_RANK_SPIRITS_SHOWN_KEY] === 'boolean') {
      const shown = remote[GAME_RANK_SPIRITS_SHOWN_KEY];
      safeSetItem(LOCAL_KEY, shown ? '1' : '0');
      notify(shown);
    }
  } catch {
    // 未登录 / 请求失败：保持镜像（降级不回退）
  }
}
