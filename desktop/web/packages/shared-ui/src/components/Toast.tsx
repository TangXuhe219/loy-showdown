/**
 * 通用 Toast 轻提示组件（替代 window.alert）
 *
 * 底部居中浮层，自动消失，支持 info / success / error / warning 四种类型。
 * 配合 useToast hook 使用：toast('消息') 即可触发。
 *
 * ✅ 符合 L1-007/008（令牌消费）、L2-018（共享组件复用）
 */
import { useState, useEffect, useCallback, createContext, useContext, useRef } from 'react';
import { colors, spacing, typography, shadows } from '../theme/tokens';

/* ─── 类型 ─── */

export type ToastType = 'info' | 'success' | 'error' | 'warning';

export interface ToastOptions {
  /** 显示时长（毫秒）；缺省 3000 */
  durationMs?: number;
  /** 点击整条 toast 时执行（如“点击查看”跳转）；缺省仅关闭 */
  onClick?: () => void;
}

export interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
  options?: ToastOptions;
}

export interface ToastContextValue {
  toast: (message: string, type?: ToastType, options?: ToastOptions) => void;
}

/* ─── 常量 ─── */

/** 每条 Toast 显示时长（毫秒） */
const TOAST_DURATION = 3000;

/** 最大同时展示条数 */
const MAX_VISIBLE = 3;

/** 类型→图标 / 背景色 映射 */
const TYPE_STYLES: Record<ToastType, { icon: string; bg: string; border: string }> = {
  info:    { icon: 'ℹ️', bg: colors.surface, border: colors.primary },
  success: { icon: '✅', bg: colors.surface, border: colors.success },
  error:   { icon: '❌', bg: colors.surface, border: colors.error },
  warning: { icon: '⚠️', bg: colors.surface, border: colors.warning },
};

/* ─── Context ─── */

export const ToastContext = createContext<ToastContextValue | null>(null);

let _nextId = 0;

/* ─── Provider ─── */

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<number, () => void>>(new Map());

  const remove = useCallback((id: number) => {
    timersRef.current.delete(id);
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, type: ToastType = 'info', options?: ToastOptions) => {
      const id = ++_nextId;
      setToasts((prev) => {
        const next = [...prev, { id, message, type, options }];
        // 超出上限时移除最早的
        if (next.length > MAX_VISIBLE) {
          const removed = next.shift()!;
          timersRef.current.get(removed.id)?.();
          timersRef.current.delete(removed.id);
        }
        return next;
      });
      const duration =
        typeof options?.durationMs === 'number' && options.durationMs > 0
          ? options.durationMs
          : TOAST_DURATION;
      const timer = setTimeout(() => remove(id), duration);
      timersRef.current.set(id, () => {
        clearTimeout(timer);
        remove(id);
      });
    },
    [remove],
  );

  // 卸载时清理所有定时器
  useEffect(() => {
    const timers = timersRef.current;
    return () => timers.forEach((cleanup) => cleanup());
  }, []);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      {/* Toast 容器 */}
      <div
        style={{
          position: 'fixed',
          top: spacing.xl,
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 1100,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: spacing.sm,
          pointerEvents: 'none',
        }}
      >
        {toasts.map((t) => (
          <ToastItemView key={t.id} item={t} onDismiss={() => remove(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/* ─── 单条 Toast 视图 ─── */

function ToastItemView({ item, onDismiss }: { item: ToastItem; onDismiss: () => void }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    // 入场动画：下一帧设置 opacity=1
    const raf = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  const cfg = TYPE_STYLES[item.type];

  return (
    <div
      role="status"
      aria-live="polite"
      onClick={() => {
        try {
          item.options?.onClick?.();
        } finally {
          onDismiss();
        }
      }}
      style={{
        pointerEvents: 'auto',
        maxWidth: 360,
        padding: `${spacing.sm}px ${spacing.lg}px`,
        borderRadius: 12,
        background: cfg.bg,
        borderLeft: `3px solid ${cfg.border}`,
        boxShadow: shadows.md,
        fontFamily: typography.fontFamily,
        ...typography.bodySmall,
        color: colors.text,
        cursor: 'pointer',
        opacity: visible ? 1 : 0,
        transform: visible ? 'translateY(0)' : 'translateY(-8px)',
        transition: 'opacity 0.2s ease, transform 0.2s ease',
        whiteSpace: 'pre-wrap',
        display: 'flex',
        alignItems: 'center',
        gap: spacing.sm,
      }}
    >
      <span style={{ flexShrink: 0, fontSize: 16 }}>{cfg.icon}</span>
      <span>{item.message}</span>
    </div>
  );
}

/* ─── useToast hook ─── */

/**
 * 在组件内获取 toast 函数。
 * 必须在 ToastProvider 子树中使用。
 */
export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    // 兜底：provider 未挂载时不崩溃，仅 console.warn
    return {
      toast: (msg: string) => {
        console.warn('[Toast] Provider not mounted, falling back to console:', msg);
      },
    };
  }
  return ctx;
}
