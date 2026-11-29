/**
 * 常驻在线通道（M3 C3 · 挑战广播接收）
 *
 * 服务端契约：WS `/ws?token=` 不带 room_id 的连接即注册为在线用户
 * （challenge_broker::ONLINE_USERS，referee::handle_connection 连接建立即注册），
 * 用于接收神秘人挑战广播 `EvtMatchChallenge`（对齐 Dart ChatWebSocketHandler 常驻连接）。
 *
 * 本组件挂在 App 根（登录态下渲染）：
 * - 建立/重建连接（token 变化）；断线指数退避重连（2s→30s）
 * - 收到 EvtMatchChallenge → 写入 challengeStore（ChallengeToast 展示）
 * - 对局事件（EvtBattleStart 等）不会出现在此连接（无 room 绑定），忽略即可
 *
 * ✅ 符合 L1-012（WS 边界收敛本模块）、L2-016（不散落直调）
 */
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { wsBaseUrl } from '../../data/battleWs';
import { getAccessToken, useAuthStore } from '../../stores/authStore';
import { useBattleSettingsStore } from '../../stores/battleSettingsStore';
import { useChallengeStore } from '../../stores/challengeStore';
import { useNotificationStore } from '../../stores/notificationStore';
import { useMessageRealtimeStore } from '../../stores/messageRealtimeStore';
import { setOnlineChannelConnected } from '../message/onlineConnection';

/** 重连退避上限（毫秒） */
const MAX_RECONNECT_MS = 30000;

/**
 * 心跳间隔（30s，对齐参考端 chat_websocket_service._kHeartbeatInterval）。
 * 每 30s 发一条 req_ping（服务端 referee 收到回 evt_pong），保持写活跃防代理/服务端
 * 空闲超时掐断连接（掐断后半开：挑战弹窗/新消息/通知推送全部静默停摆）。
 */
const HEARTBEAT_INTERVAL_MS = 30000;

/**
 * 活性阈值：距最近一次入站消息超过 45s（约 1.5 个心跳周期零响应）判定半开连接，
 * 主动 close 触发指数退避重连（服务端回 pong 则正常不会触及）。
 */
const HEARTBEAT_STALE_MS = 45000;

/**
 * B9 挑战守卫：对战流程路由前缀（对齐 Flutter battleFlowActiveProvider 语义——
 * 匹配中/首发确认/对局中/自建房间不接收挑战弹窗，避免遮挡对局与打断匹配）。
 * OnlineChannel 与 ChallengeToast 共用同一判定。
 */
export const BATTLE_FLOW_ROUTE_PREFIXES = ['/online-match', '/online-battle', '/ai-battle', '/custom-room'];

/** 当前路径是否处于对战流程（匹配/首发确认/对局/自建房间） */
export function isInBattleFlow(pathname: string): boolean {
  return BATTLE_FLOW_ROUTE_PREFIXES.some((p) => pathname.startsWith(p));
}

/** 挑战广播消息（对齐 battle_protocol::ServerMessage::EvtMatchChallenge） */
interface MatchChallengeMsg {
  type: 'evt_match_challenge';
  challenge_id: string;
  expires_in_seconds: number;
  pack_family_id: string;
}

/** 聊天新消息推送（对齐 EvtNewMessage） */
interface NewMessageMsg {
  type: 'evt_new_message';
  conversation_id: string;
  message_id: string;
  sender_id: string;
  sender_name: string;
  content: string;
  created_at: string;
}

/** 新通知推送（对齐 EvtNotification） */
interface NotificationMsg {
  type: 'evt_notification';
  notification_id: string;
  ntype: string;
  source_title: string;
  content_preview: string;
  unread_count: number;
}

/** 登录后常驻在线通道组件（无 UI，纯副作用） */
export default function OnlineChannel() {
  const loggedIn = useAuthStore((s) => s.account !== null);
  const location = useLocation();
  /** 当前路径 ref（WS onmessage 非渲染上下文，经 ref 读最新路由做挑战守卫） */
  const pathnameRef = useRef(location.pathname);
  pathnameRef.current = location.pathname;
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!loggedIn) return;
    let disposed = false;
    let retryMs = 2000;

    const connect = () => {
      const token = getAccessToken();
      if (!token || disposed) return;
      const url = `${wsBaseUrl()}/ws?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;
      // 心跳活性：任一入站消息（含 evt_pong/业务推送）即视为连接存活
      let lastActivityAt = Date.now();
      const heartbeat = setInterval(() => {
        if (disposed || ws.readyState !== WebSocket.OPEN) return;
        // 零响应超阈值 → 半开连接（代理/服务端已掐断但本端未感知），主动关闭走重连
        if (Date.now() - lastActivityAt > HEARTBEAT_STALE_MS) {
          ws.close();
          return;
        }
        // req_ping 契约（core/battle-server/src/wire.rs）：服务端回 evt_pong
        ws.send(JSON.stringify({ type: 'req_ping' }));
      }, HEARTBEAT_INTERVAL_MS);
      // S7：连接状态发布（ChatPage AppBar「已连接」真实化）
      ws.onopen = () => setOnlineChannelConnected(true);

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string) as
            | MatchChallengeMsg
            | NewMessageMsg
            | NotificationMsg
            | { type: string };
          lastActivityAt = Date.now();
          const s = useNotificationStore.getState();
          switch (msg.type) {
            case 'evt_match_challenge': {
              // B8/B9 挑战过滤（对齐 Flutter notification_websocket_provider:210-212，任一不满足直接丢弃）：
              // 1) 设置「接收对战挑战」已关闭 → 不弹（设置页/弹窗内「不再弹出」共用同一键）
              // 2) 正处于对战流程（匹配中/首发确认/对局中/自建房间）→ 不弹，防遮挡与打断
              if (!useBattleSettingsStore.getState().acceptChallengeEnabled) break;
              if (isInBattleFlow(pathnameRef.current)) break;
              useChallengeStore.getState().onChallenge(
                (msg as MatchChallengeMsg).challenge_id,
                (msg as MatchChallengeMsg).expires_in_seconds,
                (msg as MatchChallengeMsg).pack_family_id,
              );
              break;
            }
            case 'evt_new_message':
              s.onNewMessage({
                messageId: (msg as NewMessageMsg).message_id,
                senderId: (msg as NewMessageMsg).sender_id,
                senderName: (msg as NewMessageMsg).sender_name,
                content: (msg as NewMessageMsg).content,
              });
              // 聊天实时事件总线（ChatPage/会话列表订阅按会话追加）
              useMessageRealtimeStore.getState().push({
                conversationId: (msg as NewMessageMsg).conversation_id,
                messageId: (msg as NewMessageMsg).message_id,
                senderId: (msg as NewMessageMsg).sender_id,
                senderName: (msg as NewMessageMsg).sender_name,
                content: (msg as NewMessageMsg).content,
                createdAt: (msg as NewMessageMsg).created_at,
              });
              break;
            case 'evt_notification':
              s.onNotification({
                notificationId: (msg as NotificationMsg).notification_id,
                type: (msg as NotificationMsg).ntype,
                sourceTitle: (msg as NotificationMsg).source_title,
                preview: (msg as NotificationMsg).content_preview,
                unreadCount: (msg as NotificationMsg).unread_count,
              });
              break;
            default:
              break;
          }
        } catch {
          // 解析失败忽略（契约外消息不阻断连接）
        }
      };
      ws.onclose = () => {
        clearInterval(heartbeat);
        wsRef.current = null;
        setOnlineChannelConnected(false);
        if (disposed) return;
        // 指数退避重连（上限 30s；页面仍在登录态才重连）
        const delay = Math.min(retryMs, MAX_RECONNECT_MS);
        retryMs = Math.min(retryMs * 2, MAX_RECONNECT_MS);
        setTimeout(connect, delay);
      };
      ws.onerror = () => {
        // onclose 会触发重连，这里只负责关闭（避免重复连接）
        ws.close();
      };
    };

    connect();
    return () => {
      disposed = true;
      wsRef.current?.close();
      wsRef.current = null;
      setOnlineChannelConnected(false);
    };
  }, [loggedIn]);

  return null;
}
