/**
 * 聊天实时事件总线（Zustand · C6）
 *
 * OnlineChannel 消费 EvtNewMessage 后写入本 store（seq 递增驱动订阅方重渲染）；
 * ChatPage / ConversationListPage 订阅并按 conversationId 决定追加/未读。
 * 仅存「最新一条事件 + 序号」，消息本体持久化在 messageStore（appendServerMessage）。
 *
 * ✅ 符合 L1-014（状态提升全局容器）
 */
import { create } from 'zustand';

/** 实时聊天事件（对齐 EvtNewMessage 字段） */
export interface MessageRealtimeEvent {
  conversationId: string;
  messageId: string;
  senderId: string;
  senderName: string;
  content: string;
  createdAt: string;
}

export interface MessageRealtimeState {
  /** 序号（每次事件 +1，订阅方据此感知新事件；重复事件以最新为准） */
  seq: number;
  event: MessageRealtimeEvent | null;
  push: (e: MessageRealtimeEvent) => void;
}

export const useMessageRealtimeStore = create<MessageRealtimeState>((set) => ({
  seq: 0,
  event: null,
  push: (e) => set((s) => ({ seq: s.seq + 1, event: e })),
}));
