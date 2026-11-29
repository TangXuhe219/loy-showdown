/**
 * 队伍检查卡浮层（ADR-380）：peek（悬停预览）/ pin（点击常驻）。
 *
 * 关键约束（样品实测踩过）：
 * 1. 浮层**不得覆盖触发卡**——上下空间都不足时压到空间更大的一侧并内滚，否则无法点击固定；
 * 2. 复用同一节点时必须重置 `scrollTop`（内容切换后标题不能停在视口外）；
 * 3. 窄屏（<600）用底部 sheet + 遮罩；宽屏锚定卡片并做翻转/夹取。
 *
 * 技能详情不走本组件——复用现有顶部 `SkillDetailPopup`。
 *
 * ✅ 符合 L1-007/008（peekPanel 令牌）、L3-005（响应式）
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { borderRadius, colors, peekPanel, shadows } from '@loyshowdown/shared-ui';

export interface PeekPanelProps {
  /** 触发元素（检查卡） */
  anchor: HTMLElement;
  pinned: boolean;
  /** <600 用底部 sheet */
  compact: boolean;
  label: string;
  onClose: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  children: ReactNode;
}

export function PeekPanel({ anchor, pinned, compact, label, onClose, onMouseEnter, onMouseLeave, children }: PeekPanelProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [style, setStyle] = useState<React.CSSProperties | null>(null);

  const place = () => {
    const panel = panelRef.current;
    if (!panel) return;
    if (!anchor.isConnected) {
      onClose();
      return;
    }
    if (compact) {
      setStyle({
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 0,
        maxHeight: '70vh',
        borderRadius: '16px 16px 0 0',
        zIndex: 240,
        background: colors.surface,
        border: `1px solid ${colors.border}`,
        boxShadow: shadows.xl,
        overflowY: 'auto',
      });
      return;
    }

    const a = anchor.getBoundingClientRect();
    const width = Math.min(peekPanel.maxWidth, window.innerWidth - 24);
    panel.style.width = `${width}px`;
    panel.style.maxHeight = `${peekPanel.maxHeightVh}vh`;
    const naturalH = panel.offsetHeight;
    const spaceBelow = window.innerHeight - a.bottom - peekPanel.anchorOffset;
    const spaceAbove = a.top - peekPanel.anchorOffset;

    let top: number;
    let maxHeight = (window.innerHeight * peekPanel.maxHeightVh) / 100;
    if (spaceBelow >= naturalH) {
      top = a.bottom + peekPanel.anchorOffset;
    } else if (spaceAbove >= naturalH) {
      top = a.top - naturalH - peekPanel.anchorOffset;
    } else if (spaceBelow >= spaceAbove) {
      /* 上下都放不下：放更宽的一侧并压缩，绝不覆盖触发卡（否则点击固定被挡） */
      top = a.bottom + peekPanel.anchorOffset;
      maxHeight = Math.max(180, spaceBelow);
    } else {
      maxHeight = Math.max(180, spaceAbove);
      top = Math.max(8, a.top - maxHeight - peekPanel.anchorOffset);
    }
    const left = Math.max(12, Math.min(a.left, window.innerWidth - width - 12));
    setStyle({
      position: 'fixed',
      left,
      top,
      width,
      maxHeight,
      zIndex: 240,
      background: colors.surface,
      border: `1px solid ${colors.border}`,
      borderRadius: borderRadius.xl,
      boxShadow: shadows.xl,
      overflowY: 'auto',
    });
  };

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (panel) panel.scrollTop = 0;
    place();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, compact, label, pinned]);

  useEffect(() => {
    const onScroll = () => place();
    const onResize = () => place();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (anchor.contains(target)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [anchor, onClose]);

  return (
    <>
      {compact && (
        <div
          aria-hidden
          onClick={onClose}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 239 }} /* @theme-fixed: 浮层遮罩 */
        />
      )}
      <div
        ref={panelRef}
        role="dialog"
        aria-label={label}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        style={style ?? { position: 'fixed', left: -9999, top: -9999, width: compact ? '100%' : peekPanel.maxWidth, zIndex: 240, overflowY: 'auto' }}
      >
        <div style={{ position: 'relative' }}>
          {pinned && (
            <button
              type="button"
              aria-label="关闭"
              onClick={onClose}
              style={{
                position: 'absolute',
                top: 8,
                right: 8,
                width: 26,
                height: 26,
                borderRadius: borderRadius.round,
                border: 'none',
                background: colors.surfaceSecondary,
                color: colors.textSecondary,
                cursor: 'pointer',
                fontSize: 13,
                lineHeight: 1,
                zIndex: 1,
              }}
            >
              ✕
            </button>
          )}
          {children}
        </div>
      </div>
    </>
  );
}
