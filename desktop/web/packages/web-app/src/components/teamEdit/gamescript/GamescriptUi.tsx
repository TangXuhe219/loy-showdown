/**
 * 剧本卡组件族共用 UI 基元（v3 重设计，ADR-482）。
 *
 * 统一设计语言（各层级共用同一套令牌与控件语法）：
 * - 浮层 = 白色 surface + shadows.xl + 圆角 lg（成员/动作/关系菜单共用）；
 * - 可点控件 = 白色 surface 药丸 + shadows.sm（动作 chip / 成员选择器 / 添加按钮）；
 * - 文本输入 = 白色 surface + 圆角 md（不做描边，色块分层）；
 * - 所有颜色 / 间距 / 圆角 / 字号 / 动效取自 shared-ui 令牌（L1-007/008）。
 */
import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { borderRadius, colors, shadows, spacing, tint, typography } from '@loyshowdown/shared-ui';
import type { GamescriptMemberJson } from '../../../data/teamGamescript';

/** 队内可指派成员（步骤 / 做法共用）。 */
export interface GamescriptMemberOption {
  key: string;
  label: string;
  name: string;
  avatarUrl: string | null;
  member: GamescriptMemberJson;
}

export function GamescriptAvatar({
  url,
  name,
  size = 22,
}: {
  url: string | null;
  name: string;
  size?: number;
}) {
  if (url) {
    return (
      <img
        src={url}
        alt={name}
        width={size}
        height={size}
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          objectFit: 'cover',
          flexShrink: 0,
          background: colors.surfaceSecondary,
        }}
      />
    );
  }
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: tint(colors.primary, 14),
        color: colors.primary,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: Math.max(10, Math.round(size * 0.45)),
        fontWeight: 700,
        flexShrink: 0,
      }}
    >
      {name.slice(0, 1)}
    </span>
  );
}

/** 浮层（点击遮罩或 Esc 关闭；位置相对触发器容器 absolute 展开）。 */
export function GamescriptPopover({
  open,
  onClose,
  children,
  width = 260,
  align = 'left',
  testId,
  style,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  align?: 'left' | 'right';
  testId?: string;
  style?: CSSProperties;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      <div
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        style={{ position: 'fixed', inset: 0, zIndex: 40 }}
      />
      <div
        data-testid={testId}
        style={{
          position: 'absolute',
          top: 'calc(100% + 6px)',
          left: align === 'left' ? 0 : undefined,
          right: align === 'right' ? 0 : undefined,
          width,
          maxWidth: 'min(320px, 78vw)',
          maxHeight: 320,
          overflowY: 'auto',
          boxSizing: 'border-box',
          background: colors.surface,
          borderRadius: borderRadius.lg,
          boxShadow: shadows.xl,
          padding: spacing.sm,
          zIndex: 41,
          ...style,
        }}
      >
        {children}
      </div>
    </>
  );
}

/** 统一的白色药丸控件（成员选择器 / 动作 chip 等）。 */
export const tokenButtonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: spacing.xs,
  padding: `3px ${spacing.sm}px`,
  borderRadius: borderRadius.pill,
  border: 'none',
  background: colors.surface,
  color: colors.text,
  cursor: 'pointer',
  fontFamily: typography.fontFamily,
  fontSize: typography.caption.fontSize,
  lineHeight: typography.caption.lineHeight,
  boxShadow: shadows.sm,
  maxWidth: '100%',
  boxSizing: 'border-box',
};

/** 低干扰文字按钮（卡片工具条 / 删除）。 */
export const subtleButtonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: spacing.xs,
  padding: `${spacing.xs}px ${spacing.sm}px`,
  border: 'none',
  borderRadius: borderRadius.pill,
  background: 'transparent',
  color: colors.textSecondary,
  cursor: 'pointer',
  fontFamily: typography.fontFamily,
  fontSize: typography.caption.fontSize,
  lineHeight: typography.caption.lineHeight,
};

/** 添加类按钮（统一淡主色药丸）。 */
export const addPillStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: spacing.xs,
  padding: `4px ${spacing.sm}px`,
  borderRadius: borderRadius.pill,
  border: 'none',
  background: tint(colors.primary, 10),
  color: colors.primary,
  cursor: 'pointer',
  fontFamily: typography.fontFamily,
  fontSize: typography.caption.fontSize,
  lineHeight: typography.caption.lineHeight,
  fontWeight: 600,
};

/** 文本输入（白底无描边，统一圆角/字号）。 */
export const inputBaseStyle: CSSProperties = {
  border: 'none',
  background: colors.surface,
  color: colors.text,
  fontFamily: typography.fontFamily,
  borderRadius: borderRadius.md,
  padding: `6px ${spacing.sm}px`,
  fontSize: typography.caption.fontSize,
  lineHeight: typography.caption.lineHeight,
  boxSizing: 'border-box',
  width: '100%',
  minWidth: 0,
};

/** 分区小标签（做法 / 关系等）。 */
export const sectionLabelStyle: CSSProperties = {
  fontSize: typography.caption.fontSize,
  fontWeight: 700,
  color: colors.textSecondary,
  letterSpacing: typography.letterSpacing.label,
};
