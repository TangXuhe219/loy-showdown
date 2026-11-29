/**
 * ErrorBoundary — 路由级错误边界（W47 8C-2：任何单页渲染崩溃不再白全站）。
 *
 * 用法：App 根 `<Routes>` 外包一层，崩溃时子树降级为本组件 fallback
 * （错误概要 + 「重载」按钮 = window.location.reload），壳层/导航保持存活。
 *
 * 说明：shared-ui 无 i18n 依赖（同 EmptyState 约定），文案经 props 传入（消费方传 t() 值）。
 * 参考形态：desktop-app overlay/OverlayRoot.tsx OverlayErrorBoundary（浮窗同款边界）。
 *
 * ✅ 符合 L1-007/008（样式取自 tokens）
 */
import { Component } from 'react';
import type { CSSProperties, ErrorInfo, ReactNode } from 'react';
import { colors, spacing, typography } from '../theme/tokens';

export interface ErrorBoundaryProps {
  /** 降级标题文案（消费方传 i18n 值） */
  title: string;
  /** 重载按钮文案 */
  actionLabel: string;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

const wrapStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  padding: spacing.xl,
  gap: spacing.md,
  textAlign: 'center',
};

const titleStyle: CSSProperties = {
  ...typography.body,
  fontWeight: 600,
  color: colors.textSecondary,
};

const detailStyle: CSSProperties = {
  ...typography.bodySmall,
  color: colors.textTertiary,
  maxWidth: 560,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
};

const buttonStyle: CSSProperties = {
  marginTop: spacing.sm,
  padding: '8px 24px',
  borderRadius: 8,
  border: 'none',
  background: colors.primary,
  color: '#FFFFFF', /* @theme-fixed: 崩溃页在深色错误底上的固定白字 */
  cursor: 'pointer',
  fontSize: 14,
  fontWeight: 600,
};

/** 路由级错误边界：捕获子树渲染期异常，降级展示重载出口 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // eslint-disable-next-line no-console
    console.error('[ErrorBoundary] route render crash', error, info.componentStack);
    // 崩溃落盘（2026-09-23 用户口径「为什么总是这个报错」）：
    // 打包态 WebView 的 devtools 控制台**看不见**，React 的 componentStack（唯一能指出
    // 是哪个组件违反 hooks 规则的信息）就此丢失 ⇒ 同一个 #310 反复出现却永远定位不到。
    // 这里把「消息 + 组件栈」存进 localStorage（同源、与平台无关，shared-ui 不引 Tauri）；
    // 桌面壳在下次启动时读取并写入 assistant.log（见 desktop-app assistantBackgroundBoot）。
    try {
      localStorage.setItem(
        'loy_last_render_crash',
        JSON.stringify({
          at: new Date().toISOString(),
          message: error?.message ?? String(error),
          componentStack: info.componentStack ?? '',
          stack: (error?.stack ?? '').slice(0, 4000),
        }),
      );
    } catch {
      /* 存储不可用：忽略（不影响降级 UI） */
    }
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error) {
      return (
        <div data-testid="route_error_boundary" style={wrapStyle}>
          <div style={titleStyle}>{this.props.title}</div>
          <div style={detailStyle}>{error.message}</div>
          <button
            type="button"
            data-testid="route_error_reload"
            style={buttonStyle}
            onClick={() => window.location.reload()}
          >
            {this.props.actionLabel}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
