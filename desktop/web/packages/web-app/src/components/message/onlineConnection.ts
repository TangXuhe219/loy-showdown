/**
 * OnlineChannel WS 连接状态共享（S7 · ChatPage AppBar 连接状态真实化）
 *
 * OnlineChannel 是登录态常驻在线通道的唯一持有者（L1-012 WS 边界收敛），
 * 连接建立/断开时发布状态到本模块；ChatPage 经 useOnlineConnection 订阅渲染，
 * 替换原先硬编码的「已连接」。
 *
 * ✅ 符合 L1-014（状态经容器）、L2-011（单一事实源）
 */
import { useSyncExternalStore } from 'react';

let connected = false;
const listeners = new Set<() => void>();

/** OnlineChannel 连接建立/断开时调用（内部发布，勿在别处调用） */
export function setOnlineChannelConnected(value: boolean) {
  if (value === connected) return;
  connected = value;
  listeners.forEach((l) => l());
}

export function subscribeOnlineConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getOnlineConnectionSnapshot(): boolean {
  return connected;
}

/** 当前 WS 在线通道是否已连接 */
export function useOnlineConnection(): boolean {
  return useSyncExternalStore(subscribeOnlineConnection, getOnlineConnectionSnapshot, getOnlineConnectionSnapshot);
}
