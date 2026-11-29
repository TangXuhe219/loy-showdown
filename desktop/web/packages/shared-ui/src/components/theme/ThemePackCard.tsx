/**
 * 主题包卡片（ADR-274 P1）：用令牌自绘预览（背景 + 主色/强调色/文字三点），不依赖图片资产。
 *
 * 预览色由 resolveTheme 现算（同包同模式结果稳定），故新增主题包无需补预览图。
 *
 * ✅ 符合 L1-007/008（全部取令牌）、L2-008（组件 <200 行）、L3-007（useMemo 隔离重算）
 */
import { useMemo } from 'react';
import { colors, borderRadius, spacing, typography, tint } from '../../theme/tokens';
import { resolveTheme } from '../../theme/resolveTheme';
import type { ThemeMode, ThemePack } from '../../theme/themeTypes';

export interface ThemePackCardProps {
  pack: ThemePack;
  mode: ThemeMode;
  selected: boolean;
  label: string;
  onSelect: () => void;
}

export function ThemePackCard({ pack, mode, selected, label, onSelect }: ThemePackCardProps): React.ReactElement {
  const preview = useMemo(() => {
    const r = resolveTheme(pack, mode);
    return {
      bg: r.colors.background,
      surface: r.colors.surface,
      primary: r.colors.primary,
      accent: r.colors.accent,
      text: r.colors.textPrimary,
    };
  }, [pack, mode]);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      data-theme-pack={pack.id}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: 6,
        cursor: 'pointer',
        background: selected ? colors.primarySoft : colors.surface,
        border: `1.5px solid ${selected ? colors.primary : colors.borderStrong}`,
        borderRadius: borderRadius.lg,
        font: 'inherit',
        textAlign: 'left',
      }}
    >
      <span
        aria-hidden
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: 4,
          height: 42,
          padding: 6,
          borderRadius: borderRadius.md,
          background: preview.bg,
          boxShadow: `inset 0 0 0 1px ${tint(preview.text, 12)}`,
        }}
      >
        <span style={{ width: 14, height: 14, borderRadius: borderRadius.full, background: preview.primary }} />
        <span style={{ width: 14, height: 14, borderRadius: borderRadius.full, background: preview.accent }} />
        <span
          style={{
            flex: 1,
            height: 10,
            marginLeft: 2,
            borderRadius: borderRadius.sm,
            background: preview.surface,
            boxShadow: `inset 0 0 0 1px ${tint(preview.text, 16)}`,
          }}
        />
      </span>
      <span style={{ ...typography.caption, color: selected ? colors.primary : colors.text, fontWeight: 600 }}>
        {label}
      </span>
    </button>
  );
}

/** 卡片网格容器（列宽固定，超出换行；窄屏自动降列） */
export function ThemeGallery({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))',
        gap: spacing.sm,
        marginTop: spacing.sm,
      }}
    >
      {children}
    </div>
  );
}
