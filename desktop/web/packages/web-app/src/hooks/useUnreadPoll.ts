/**
 * 消息未读 30s 轮询（会话AG · 对齐 Flutter main.dart:524-536/893-905/974-992）
 *
 * - 每 30s 刷新未读态：互动通知（回复与@/喜欢/粉丝）+ 官方消息 + 会话未读，
 *   全部写入同一 messageStore（useUnreadSummary 消费端自动重渲染）
 * - 启动时立即刷新一次；页面隐藏（visibilitychange → hidden）暂停定时器，
 *   恢复可见立即刷新一次并重启轮询（对齐参考端 didChangeAppLifecycleState resumed/paused 语义，
 *   Web 以文档可见性近似 App 前台/后台）
 * - 未登录时定时器照常运转，sync 函数内部 getAccessToken 守卫直接返回
 *   （与参考端「未登录 Timer 仍在运行但 Provider 返回空值」同口径），不产生无效网络请求
 *
 * 与 OnlineChannel WS 推送的关系（双通道保障，对齐参考端 main.dart:1607 注释）：
 * 推送事件（evt_new_message/evt_notification）只写 toast/实时事件总线，不写 messageStore
 * 未读态；本轮询是推送断线时的兜底通道，二者无重复写路径、不构成双拉。
 * OnlineChannel 常驻挂载在 App 根，登录态才连 WS；未登录时本轮询空转。
 *
 * 注：desktop-app 包已有同语义 hooks/useUnreadPoll.ts（W5），本文件为 web-app 侧落地
 * （该包此前零轮询、api/notifications.ts getUnreadSummary 死代码）。
 */
import { useEffect } from 'react';
import {
  loadServerConversations,
  syncServerNotifications,
  syncServerOfficialMessages,
} from '../data/messageStore';

/** 轮询间隔（对齐参考端 _unreadPollInterval = 30s） */
const POLL_INTERVAL_MS = 30_000;

/** 一轮未读刷新（三个 sync 各自内部 catch，任何一路失败不阻断其余） */
function refreshUnread(): Promise<void> {
  return Promise.allSettled([
    syncServerNotifications(),
    syncServerOfficialMessages(),
    loadServerConversations(),
  ]).then(() => undefined);
}

/** 挂载于 App 根：消息未读 30s 轮询（无 UI，纯副作用） */
export function useUnreadPoll(): void {
  useEffect(() => {
    let timer: number | null = null;
    let syncing = false;

    const tick = () => {
      // 在途去重：axios 超时（30s）与周期间同量级，上一轮未完成不叠加请求
      if (syncing) return;
      syncing = true;
      void refreshUnread().finally(() => {
        syncing = false;
      });
    };

    const start = () => {
      timer ??= window.setInterval(tick, POLL_INTERVAL_MS);
    };
    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        void refreshUnread(); // 恢复可见立即刷一次
        start();
      }
    };

    void refreshUnread(); // 启动立即刷新
    start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
}
