/**
 * 通讯录 + 黑名单 store（ADR-047 O-8 · Zustand 迁移）
 *
 * 当前实际实现效果：
 * - 持久化切片：contacts / blacklist（经 messagePersistence 以原 key `loy.messages.v1`
 *   分片续读、变更后全量落盘）；
 * - 行为自原 data/messageStore.ts 原样平移：本地拉黑（W-M0-1，幂等）/ 解除拉黑 /
 *   isBlacklisted 命中判断（W-M0-2 未登录私信链路拦截；登录态由服务端 403 兜底）。
 * - 会话发起（messageConversationStore.startConversation）跨 store 读取本 store 的
 *   contacts / blacklist 判定，与原单例内直接读同语义。
 *
 * ✅ 符合 L1-005（UI 经 store 取数）、L1-014（状态提升全局容器）
 */
import { create } from 'zustand';
import type { BlacklistItem, ContactItem } from './messageTypes';
import { loadSlice, persistAll, registerMessageSlice } from './messagePersistence';
import { seedMessageState } from './messageSeed';

interface MessageContactState {
  contacts: ContactItem[];
  blacklist: BlacklistItem[];

  // ── Actions ──
  unblockUser: (blockedAccountId: string) => void;
  /** 本地加入黑名单（W-M0-1，2026-09-01）：详情页评论三点菜单拉黑后同步本地，
   * 供防骚扰页立即显示、以及未登录私信链路的本地拦截（幂等）。 */
  addBlacklistLocal: (blockedAccountId: string) => void;
  /** 本地黑名单命中判断（W-M0-2：未登录私信链路拦截；登录态由服务端 403 兜底）。 */
  isBlacklisted: (accountId: string) => boolean;
}

export const useMessageContactStore = create<MessageContactState>()((set, get) => ({
  contacts: loadSlice('contacts', seedMessageState().contacts),
  blacklist: loadSlice('blacklist', seedMessageState().blacklist),

  unblockUser: (blockedAccountId) => {
    set((s) => ({ blacklist: s.blacklist.filter((b) => b.blockedAccountId !== blockedAccountId) }));
    persistAll();
  },

  addBlacklistLocal: (blockedAccountId) => {
    set((s) => {
      if (s.blacklist.some((b) => b.blockedAccountId === blockedAccountId)) return s;
      return {
        blacklist: [
          ...s.blacklist,
          { blockedAccountId, createdAt: new Date().toISOString() },
        ],
      };
    });
    persistAll();
  },

  isBlacklisted: (accountId) => get().blacklist.some((b) => b.blockedAccountId === accountId),
}));

// 持久化分片注册（persistAll 汇总本 store 两个切片）
registerMessageSlice('contacts', () => useMessageContactStore.getState().contacts);
registerMessageSlice('blacklist', () => useMessageContactStore.getState().blacklist);
