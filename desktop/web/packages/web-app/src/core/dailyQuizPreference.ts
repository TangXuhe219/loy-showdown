/**
 * 账号级「不再弹出每日特性评价」偏好（2026-11-26 用户口径）
 *
 * 语义：
 * - `false`（默认）= 每日特性快评照常弹（服务端有题且未答时）；
 * - `true` = 不弹、也不请求 `GET /social/trait-quiz/today`；工具页「特性评级」仍可主动进入评价；
 * - **账号级持久化**：服务端 `/settings/ui-hints` 扁平布尔 blob（键 `daily_quiz_opt_out`）
 *   + localStorage 镜像；换设备 / 重装后由 boot 拉取恢复（与 `slotCardsPreference` 同范式）。
 *
 * 读口径：镜像优先（首帧同步判定，无闪烁）；boot 时服务端拉取覆盖镜像；
 * 未登录 / 请求失败 = 保持镜像（降级不回退，L1-019）。写入：本地立即生效 + merge 补丁推送（失败静默）。
 *
 * 注：2026-11-26 起每日窗口只含特性题（技能公式分校准题已撤出每日通道），
 * 因此本开关等价于关掉整个每日弹窗。
 */
import { settingsApi } from '../api/settings';
import { safeGetItem, safeSetItem } from '../utils/safeStorage';

/** 服务端扁平布尔键（新增偏好只加键，无需服务端迁移）。 */
export const DAILY_QUIZ_OPT_OUT_KEY = 'daily_quiz_opt_out';
/** localStorage 镜像键。 */
const LOCAL_KEY = 'loy.dailyQuiz.optOut.v1';

/** 读当前偏好（镜像优先；无镜像 = 默认不关闭）。 */
export function getDailyQuizOptOut(): boolean {
  return safeGetItem(LOCAL_KEY) === '1';
}

/** 写偏好：本地镜像立即生效 + 账号级 merge 推送（未登录/失败静默）。 */
export function setDailyQuizOptOut(optOut: boolean): void {
  safeSetItem(LOCAL_KEY, optOut ? '1' : '0');
  void settingsApi.putUiHints({ [DAILY_QUIZ_OPT_OUT_KEY]: optOut }).catch(() => {
    // 未登录 / 离线：本地已生效；下次 boot 拉取以服务端为准
  });
}

/** boot 同步：服务端扁平 blob → 覆盖本地镜像（键缺席 = 保持现状）。 */
export async function syncDailyQuizOptOutOnBoot(): Promise<void> {
  try {
    const remote = await settingsApi.getUiHints();
    if (typeof remote?.[DAILY_QUIZ_OPT_OUT_KEY] === 'boolean') {
      safeSetItem(LOCAL_KEY, remote[DAILY_QUIZ_OPT_OUT_KEY] ? '1' : '0');
    }
  } catch {
    // 未登录 / 请求失败：保持镜像（降级不回退）
  }
}
