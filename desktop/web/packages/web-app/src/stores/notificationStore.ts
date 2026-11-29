/**
 * 通知/聊天实时推送状态（Zustand · C6）
 *
 * 由常驻在线 WS（OnlineChannel）消费 EvtNewMessage / EvtNotification 驱动：
 * - unread：未读通知计数（EvtNotification 携带服务端权威值，即时更新角标）
 * - recent：最近实时事件（toast 展示：新私信 / 新通知），自动滚动保留最近 N 条
 *
 * ✅ 符合 L1-014（状态提升全局容器）、L1-005（UI 经 store 取数）
 */
import { create } from 'zustand';
import i18n from '../i18n';
import { useAuthStore } from './authStore';

/** 实时事件条目（toast 展示用） */
export interface RealtimeEvent {
  id: string;
  kind: 'message' | 'notification';
  title: string;
  preview: string;
  createdAt: number;
}

export interface NotificationState {
  /** 未读通知计数（服务端权威，EvtNotification 更新） */
  unread: number;
  /** 最近实时事件（最多保留 5 条，toast 依次展示） */
  recent: RealtimeEvent[];
  /** 当前展示中的 toast（最新一条未消费事件） */
  active: RealtimeEvent | null;

  // ── Actions ──
  onNewMessage: (e: { messageId: string; senderId: string; senderName: string; content: string }) => void;
  onNotification: (e: { notificationId: string; type: string; sourceTitle: string; preview: string; unreadCount: number }) => void;
  /** 消费当前 toast（关闭展示，保留 recent 历史） */
  consume: () => void;
  /** 重置（退出登录/清空） */
  reset: () => void;
}

const MAX_RECENT = 5;

export const useNotificationStore = create<NotificationState>((set, get) => ({
  unread: 0,
  recent: [],
  active: null,

  onNewMessage: (e) => {
    // 发件人自收过滤：服务端 EvtNewMessage 对发送者本人也回执推送（服务端不区分
    // direction），本人发出的消息不触发「发来私信」toast（对齐参考端 direction=sent 不弹）。
    // 过滤在 store 入口而非 OnlineChannel：本 action 是 toast 唯一写入点，
    // OnlineChannel 同一事件里的 messageRealtimeStore.push（会话实时总线）需保留自收回执。
    if (e.senderId === useAuthStore.getState().account?.id) return;
    const entry: RealtimeEvent = {
      id: e.messageId,
      kind: 'message',
      title: i18n.t('notify_new_message_format', { name: e.senderName }),
      preview: e.content,
      createdAt: Date.now(),
    };
    set((s) => ({
      recent: [...s.recent.slice(-(MAX_RECENT - 1)), entry],
      active: s.active ?? entry,
    }));
  },

  onNotification: (e) => {
    const entry: RealtimeEvent = {
      id: e.notificationId,
      kind: 'notification',
      title: e.sourceTitle,
      preview: e.preview,
      createdAt: Date.now(),
    };
    set((s) => ({
      unread: e.unreadCount,
      recent: [...s.recent.slice(-(MAX_RECENT - 1)), entry],
      active: s.active ?? entry,
    }));
  },

  consume: () => {
    // 消费后 active 置空；若 recent 还有未展示事件，让下一条成为 active
    const { recent, active } = get();
    const rest = recent.filter((r) => r.id !== active?.id);
    set({ active: rest.length > 0 ? rest[rest.length - 1] : null });
  },

  reset: () => set({ unread: 0, recent: [], active: null }),
}));
