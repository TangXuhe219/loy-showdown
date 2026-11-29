/**
 * 全局底部临时消息（对齐 Flutter utils/app_message.dart 的 AppMessage）
 *
 * 解决两个问题（同 Flutter，用户确认 2026-07-29）：
 * 1. 时长过长：默认 2s（Flutter SnackBar 4s 的一半）
 * 2. 新消息立即顶掉旧消息：模块级单槽 + 定时器重置，不排队
 *
 * 使用方式（命令式，无需 hook/Context）：
 * ```tsx
 * import AppMessage, { appMessage } from '../components/AppMessage';
 * appMessage.show('保存成功', { type: 'success' });
 * // 页面内挂载一次宿主：
 * return (<><AppMessage /> ...</>);
 * ```
 * 接入范围约束（对齐清单 S20）：仅 ArticleZone / ArticleDetail / Feedback 三页挂载。
 * ✅ 符合 L1-007/008（样式取 shared-ui tokens）
 */
import { useEffect, useState } from 'react';
import { colors, borderRadius } from '@loyshowdown/shared-ui';

export type AppMessageType = 'default' | 'success' | 'error';

interface AppMessagePayload {
  id: number;
  message: string;
  type: AppMessageType;
}

/** 默认展示时长（对齐 Flutter AppMessage.defaultDuration） */
const DEFAULT_DURATION_MS = 2000;

let current: AppMessagePayload | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(payload: AppMessagePayload | null) => void>();

function emit() {
  listeners.forEach((fn) => fn(current));
}

function notify(message: string, type: AppMessageType, durationMs: number) {
  if (timer) clearTimeout(timer);
  current = { id: (current?.id ?? 0) + 1, message, type };
  emit();
  timer = setTimeout(() => {
    current = null;
    emit();
  }, durationMs);
}

/** 命令式入口（对齐 Flutter AppMessage.show 静态方法） */
export const appMessage = {
  show: (message: string, opts?: { type?: AppMessageType; durationMs?: number }) => {
    notify(message, opts?.type ?? 'default', opts?.durationMs ?? DEFAULT_DURATION_MS);
  },
};

/** 类型 → 背景色（default 深色胶囊沿用页内既有提示样式；success/error 对齐 Flutter SnackBar 彩底） */
const TYPE_BG: Record<AppMessageType, string> = {
  default: colors.text,
  success: colors.success,
  error: colors.error,
};

/** 宿主组件：底部居中胶囊浮层；页面挂载一次即可接收 appMessage.show */
export default function AppMessage() {
  const [payload, setPayload] = useState<AppMessagePayload | null>(current);

  useEffect(() => {
    listeners.add(setPayload);
    return () => {
      listeners.delete(setPayload);
    };
  }, []);

  if (!payload) return null;

  return (
    <div
      key={payload.id}
      role="status"
      aria-live="polite"
      data-testid="app_message"
      style={{
        position: 'fixed',
        bottom: 24,
        left: '50%',
        transform: 'translateX(-50%)',
        background: TYPE_BG[payload.type],
        color: '#FFFFFF',
        padding: '10px 20px',
        borderRadius: borderRadius.round,
        fontSize: 13,
        zIndex: 300,
        maxWidth: '80vw',
        whiteSpace: 'pre-wrap',
      }}
    >
      {payload.message}
    </div>
  );
}
