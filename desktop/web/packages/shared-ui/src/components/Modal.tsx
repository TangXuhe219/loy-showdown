/**
 * Modal dialog component.
 * Displays content in an overlay layer with a backdrop.
 * Supports close on backdrop click and Escape key.
 *
 * ✅ 符合 L1-007（禁止硬编码配置），L1-008（配置集中管理）
 * ✅ 符合 L3-005（无障碍 — 焦点管理、键盘交互）
 */

import React, { useEffect, useRef, type ReactNode } from 'react';
import { colors, spacing, typography, shadows } from '../theme/tokens';

export interface ModalProps {
  /** Whether the modal is visible */
  open: boolean;
  /** Callback when the modal requests to close */
  onClose: () => void;
  /** Modal title */
  title?: string;
  /** 无障碍名（不传 title 自绘标题栏时使用；避免 aria-label 为空）
   *  （对齐 L3-005：对话框必须有可访问名称） */
  ariaLabel?: string;
  /** Modal body content */
  children: ReactNode;
  /** Footer actions */
  footer?: ReactNode;
  /** Max width of the modal content */
  maxWidth?: number;
  /** Whether to close on backdrop click */
  closeOnOverlay?: boolean;
  /** 展示形态：center=居中对话框（默认）；bottom-sheet=贴底圆角24上滑面板
   *  （对齐 Flutter showModalBottomSheet 形态，窄屏体验更佳） */
  variant?: 'center' | 'bottom-sheet';
  /** Custom styles override for the content panel */
  style?: React.CSSProperties;
}

/** bottom-sheet 上滑动画（模块级注入一次，多实例共享） */
let bottomSheetKeyframesInjected = false;
function ensureBottomSheetKeyframes(): void {
  if (bottomSheetKeyframesInjected || typeof document === 'undefined') return;
  const style = document.createElement('style');
  style.id = 'loy-bottom-sheet-keyframes';
  style.textContent =
    '@keyframes loy-bottom-sheet-in{from{transform:translateY(100%)}to{transform:translateY(0)}}';
  document.head.appendChild(style);
  bottomSheetKeyframesInjected = true;
}

/**
 * A modal dialog with backdrop overlay.
 * Traps focus within the modal when open and closes on Escape key.
 * variant="bottom-sheet" renders as a bottom-anchored sheet (radius 24 top corners),
 * aligned with Flutter showModalBottomSheet (20-file consumer form).
 */
export function Modal({
  open,
  onClose,
  title,
  ariaLabel,
  children,
  footer,
  maxWidth = 480,
  closeOnOverlay = true,
  variant = 'center',
  style,
}: ModalProps): React.ReactElement | null {
  const contentRef = useRef<HTMLDivElement>(null);
  const isBottomSheet = variant === 'bottom-sheet';

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
      // Focus trap
      if (e.key === 'Tab' && contentRef.current) {
        const focusable = contentRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    // Focus first focusable element
    requestAnimationFrame(() => {
      const focusable = contentRef.current?.querySelector<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      focusable?.focus();
    });

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  if (isBottomSheet) ensureBottomSheetKeyframes();

  const overlayStyle: React.CSSProperties = {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.5)', /* @theme-fixed: 模态遮罩（固定不透明度） */
    display: 'flex',
    alignItems: isBottomSheet ? 'flex-end' : 'center',
    justifyContent: 'center',
    zIndex: 1000,
    padding: isBottomSheet ? 0 : spacing.md,
  };

  const contentStyle: React.CSSProperties = {
    backgroundColor: colors.surface,
    borderRadius: isBottomSheet ? '24px 24px 0 0' : 'var(--loy-radius-card, 12px)',
    // v1.4 浮层阴影（tokens.shadows.lg），叠加背景遮罩（rgba 0.5）增强层级
    boxShadow: 'var(--loy-shadow-lg, ' + shadows.lg + ')',
    maxWidth: isBottomSheet ? '100%' : maxWidth,
    width: '100%',
    maxHeight: '90vh',
    overflowY: 'auto',
    outline: 'none',
    ...(isBottomSheet ? { animation: 'loy-bottom-sheet-in 240ms cubic-bezier(0.2, 0.8, 0.2, 1)' } : null),
    ...style,
  };

  return (
    <div
      style={overlayStyle}
      onClick={(e) => {
        if (closeOnOverlay && e.target === e.currentTarget) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel ?? title}
    >
      <div ref={contentRef} style={contentStyle} tabIndex={-1}>
        {title && (
          <div
            style={{
              padding: `${spacing.md}px ${spacing.lg}px`,
              borderBottom: `1px solid ${colors.border}`,
              ...typography.h3,
              color: colors.text,
            }}
          >
            {title}
          </div>
        )}
        <div style={{ padding: spacing.lg }}>{children}</div>
        {footer && (
          <div
            style={{
              padding: `${spacing.md}px ${spacing.lg}px`,
              borderTop: `1px solid ${colors.border}`,
              display: 'flex',
              justifyContent: 'flex-end',
              gap: spacing.sm,
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}