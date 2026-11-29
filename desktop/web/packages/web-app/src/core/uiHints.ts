/**
 * 编辑提示弹窗「不再提示」偏好（2026-11-21 · RM-UI-011）
 *
 * 语义（用户 2026-11-21 定稿，取代改造前的「点一次即永久关闭」）：
 * - 弹窗勾选框**默认一律不勾**；用户必须主动勾选；
 * - **勾选 + 确认** → 落账号级标记（服务端 `/settings/ui-hints`，换设备/重装不回来）
 *   + localStorage 镜像 → 此后任何设备不再显示；
 * - **未勾选 + 确认** → 什么都不落，只在**当前会话**（模块级内存）抑制，
 *   刷新页面/下次启动仍会弹（不写任何持久化标记）。
 *
 * 读口径：localStorage 镜像优先（首帧同步判定，无闪烁）；boot 时服务端拉取覆盖镜像
 * （换设备后已读标记回来）；未登录 / 请求失败 = 保持镜像（降级不回退，映射 L1-019）。
 *
 * 本文件只做 IO 装配；状态机与语义在 `uiHintsState.ts`（纯逻辑，可单测）。
 * Windows 桌面经 `@web/*` 复用本模块自动覆盖。
 */
import { settingsApi } from '../api/settings';
import { safeGetItem, safeSetItem } from '../utils/safeStorage';
import { createUiHints } from './uiHintsState';

/** 提示键（= 服务端扁平布尔对象的键；新增提示只加键，无需服务端迁移）。 */
export const IV_TIP_KEY = 'iv_tip_dismissed';
export const MODE_GUIDE_KEY = 'mode_guide_dismissed';

/**
 * localStorage 镜像键：**沿用改造前的 v1 键**——老用户历史「已读」不因本批改版而回归弹窗。
 */
const LOCAL_KEYS: Record<string, string> = {
  [IV_TIP_KEY]: 'loy.team_edit.ivTipSeen.v1',
  [MODE_GUIDE_KEY]: 'loy.team_edit.modeGuideDismissed.v1',
};

const hints = createUiHints(
  {
    readLocal: (key) => safeGetItem(key),
    writeLocal: (key, value) => safeSetItem(key, value),
    pushRemote: (patch) => settingsApi.putUiHints(patch),
  },
  LOCAL_KEYS,
);

/** 该提示是否已抑制（会话内已确认 或 已落永久标记）。 */
export const isHintDismissed = hints.isDismissed;

/** 未勾选确认：只在当前会话内抑制（不写任何持久化标记）。 */
export const ackHintForSession = hints.ackForSession;

/** 勾选「不再提示」后确认：本地镜像 + 服务端账号级双写（推送失败静默）。 */
export const dismissHintForever = hints.dismissForever;

/**
 * boot 拉取账号级标记 → 覆盖 localStorage 镜像（App 登录态恢复后调用；未登录静默跳过）。
 */
export async function syncUiHintsOnBoot(): Promise<void> {
  let remote: Record<string, boolean>;
  try {
    remote = await settingsApi.getUiHints();
  } catch {
    return; // 未登录 / 离线 / 服务端不可达
  }
  hints.applyRemote(remote);
}
