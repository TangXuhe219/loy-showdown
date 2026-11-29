/**
 * 消息设置 + 防骚扰设置 store（ADR-047 O-8 · Zustand 迁移）
 *
 * 当前实际实现效果：
 * - 持久化切片：messageSettings / interactionSettings（经 messagePersistence 以原 key
 *   `loy.messages.v1` 分片续读、变更后全量落盘）；
 * - 行为自原 data/messageStore.ts 原样平移（S9）：设置更新走「乐观更新 + 登录态 PUT
 *   全量回传 + 失败回滚」，sync 函数登录态服务端覆盖本地、失败保留本地；
 *   屏蔽词增删复用 updateMessageSettings 的同一条乐观回滚链路。
 *
 * ✅ 符合 L1-005（UI 经 store 取数）、L1-013（网络 IO 经 api 层）、L1-014（状态提升全局容器）
 */
import { create } from 'zustand';
import { getAccessToken } from './authStore';
import { pushMessageSettings, pushInteractionSettings, fetchMessageSettings, fetchInteractionSettings } from '../api/messageSettings';
import type { InteractionSettings, MessageSettings } from './messageTypes';
import { loadSlice, persistAll, registerMessageSlice } from './messagePersistence';
import { seedMessageState } from './messageSeed';

interface MessageSettingsState {
  messageSettings: MessageSettings;
  interactionSettings: InteractionSettings;

  // ── Actions ──
  /** 更新消息提醒偏好。返回 false = 服务端同步失败（已回滚到旧值）；未登录返回 true（仅本地态）。 */
  updateMessageSettings: (patch: Partial<MessageSettings>) => Promise<boolean>;
  /** 拉取服务端消息设置覆盖本地（登录态；服务端懒创建默认行）。失败保留本地。 */
  syncServerMessageSettings: () => Promise<void>;
  /** 更新防骚扰设置。返回 false = 服务端同步失败（已回滚到旧值）；未登录返回 true（仅本地态）。 */
  updateInteractionSettings: (patch: Partial<InteractionSettings>) => Promise<boolean>;
  /** 拉取服务端防骚扰设置覆盖本地（登录态）。失败保留本地。 */
  syncServerInteractionSettings: () => Promise<void>;
}

export const useMessageSettingsStore = create<MessageSettingsState>()((set, get) => ({
  messageSettings: loadSlice('messageSettings', seedMessageState().messageSettings),
  interactionSettings: loadSlice('interactionSettings', seedMessageState().interactionSettings),

  updateMessageSettings: (patch) => {
    const prev = get().messageSettings;
    set((s) => ({ messageSettings: { ...s.messageSettings, ...patch } }));
    persistAll();
    if (!getAccessToken()) return Promise.resolve(true);
    return pushMessageSettings(get().messageSettings)
      .then(() => true)
      .catch(() => {
        set({ messageSettings: prev });
        persistAll();
        return false;
      });
  },

  syncServerMessageSettings: async () => {
    if (!getAccessToken()) return;
    try {
      const remote = await fetchMessageSettings();
      set(() => ({ messageSettings: remote }));
      persistAll();
    } catch {
      // 服务端不可用：保留本地
    }
  },

  updateInteractionSettings: (patch) => {
    const prev = get().interactionSettings;
    set((s) => ({ interactionSettings: { ...s.interactionSettings, ...patch } }));
    persistAll();
    if (!getAccessToken()) return Promise.resolve(true);
    return pushInteractionSettings(get().interactionSettings)
      .then(() => true)
      .catch(() => {
        set({ interactionSettings: prev });
        persistAll();
        return false;
      });
  },

  syncServerInteractionSettings: async () => {
    if (!getAccessToken()) return;
    try {
      const remote = await fetchInteractionSettings();
      set(() => ({ interactionSettings: remote }));
      persistAll();
    } catch {
      // 服务端不可用：保留本地
    }
  },
}));

// ── 屏蔽词操作（复用 updateMessageSettings 的乐观回滚链路，与原实现同语义） ──

export function addBlockWord(word: string): Promise<boolean> {
  const { messageSettings, updateMessageSettings } = useMessageSettingsStore.getState();
  if (messageSettings.blockWords.includes(word)) return Promise.resolve(true);
  return updateMessageSettings({ blockWords: [...messageSettings.blockWords, word] });
}

export function removeBlockWord(word: string): Promise<boolean> {
  const { messageSettings, updateMessageSettings } = useMessageSettingsStore.getState();
  return updateMessageSettings({ blockWords: messageSettings.blockWords.filter((w) => w !== word) });
}

// 持久化分片注册（persistAll 汇总本 store 两个切片）
registerMessageSlice('messageSettings', () => useMessageSettingsStore.getState().messageSettings);
registerMessageSlice('interactionSettings', () => useMessageSettingsStore.getState().interactionSettings);
