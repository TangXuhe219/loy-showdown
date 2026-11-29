/**
 * 配队编辑页「队伍共鸣魔法」独立行（ADR-380）。
 *
 * 用户 2026-11-21 口径：
 * - 不做悬停预览（悬停不弹任何层）；
 * - 点击打开现有 `ResonanceMagicPicker` 的同一选项集：不携带 + **已上线**魔法；
 * - 菜单用整行宽度，不缩在右侧；
 * - 当前数据只有 3 个已上线（光合治愈 / 愿力强化 / 进化之力），未上线不呈现。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌）、L2-011（复用 ResonanceMagicIcon）
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { borderRadius, colors, shadows, spacing, teamMagicRow, tint, typography } from '@loyshowdown/shared-ui';
import ResonanceMagicIcon from './ResonanceMagicIcon';
import type { ResonanceMagicData } from '../../data/seedDataSource';

export interface TeamMagicRowProps {
  magics: ResonanceMagicData[];
  value: number | null;
  onChange: (itemId: number | null) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
  /** 菜单展开时通知父级（用于收起精灵编辑面板 / 关闭检查浮层，单层互斥） */
  onOpen?: () => void;
}

export interface TeamMagicRowHandle {
  close: () => void;
}

export const TeamMagicRow = forwardRef<TeamMagicRowHandle, TeamMagicRowProps>(function TeamMagicRow(
  { magics, value, onChange, t, onOpen },
  ref,
) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const current = magics.find((m) => m.item_id === value) ?? null;
  const released = magics.filter((m) => Number(m.is_released) === 1);

  useImperativeHandle(ref, () => ({ close: () => setOpen(false) }), []);

  const openMenu = () => {
    setOpen(true);
    onOpen?.();
  };
  const toggle = () => {
    if (open) setOpen(false);
    else openMenu();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const pick = (itemId: number | null) => {
    onChange(itemId);
    setOpen(false);
  };

  return (
    <div ref={wrapRef} style={{ position: 'relative', marginTop: spacing.md }}>
      <div
        data-testid="magic_select"
        role="button"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
          }
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.s10,
          padding: `${spacing.sm}px ${spacing.md}px`,
          background: colors.surface,
          borderRadius: borderRadius.xl,
          boxShadow: shadows.card,
          cursor: 'pointer',
          outline: 'none',
        }}
      >
        <ResonanceMagicIcon magic={current} size={teamMagicRow.iconSize} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: typography.captionSecondary.fontSize, color: colors.textSecondary }}>{t('team_edit_magic_row_label')}</div>
          <div style={{ fontSize: typography.bodySecondary.fontSize, fontWeight: 700, color: colors.text, marginTop: 1 }}>
            {current ? current.name : t('team_edit_magic_none')}
          </div>
          <div style={{ fontSize: typography.tiny.fontSize, color: colors.textTertiary, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {current?.description ? String(current.description) : t('team_edit_magic_none_hint')}
          </div>
        </div>
        <span aria-hidden style={{ color: colors.textTertiary, fontSize: typography.bodySmall.fontSize }}>›</span>
      </div>

      {open && (
        <>
          {/* 透明背板：点击菜单外任意处收起（对齐现有 ResonanceMagicPicker） */}
          <div style={{ position: 'fixed', inset: 0, zIndex: 90 }} onClick={() => setOpen(false)} />
          <div
            data-testid="magic_menu"
            role="menu"
            style={{
              position: 'absolute',
              top: 'calc(100% + 4px)',
              left: 0,
              right: 0,
              zIndex: 91,
              padding: spacing.xs,
              background: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: borderRadius.lg,
              boxShadow: '0 8px 24px rgba(0,0,0,0.12)', /* @theme-fixed: 浮层投影 */
            }}
          >
            <button
              type="button"
              role="menuitemradio"
              aria-pressed={!current}
              onClick={() => pick(null)}
              style={menuItemStyle(!current)}
            >
              <span style={{ width: 22, height: 22, borderRadius: borderRadius.round, background: colors.surfaceSecondary, color: colors.textTertiary, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: typography.tiny.fontSize }}>✦</span>
              <span style={{ flex: 1, textAlign: 'left', fontWeight: 600 }}>{t('team_edit_magic_none')}</span>
              {!current && <span>✓</span>}
            </button>

            {released.map((magic) => {
              const selected = magic.item_id === value;
              return (
                <button
                  key={magic.item_id}
                  type="button"
                  role="menuitemradio"
                  aria-pressed={selected}
                  onClick={() => pick(magic.item_id)}
                  style={menuItemStyle(selected)}
                >
                  <ResonanceMagicIcon magic={magic} size={22} />
                  <span style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, textAlign: 'left' }}>
                    <span style={{ fontSize: typography.bodySecondary.fontSize, fontWeight: 600 }}>{magic.name}</span>
                    {magic.description && (
                      <span style={{ fontSize: typography.tiny.fontSize, color: colors.textTertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {String(magic.description)}
                      </span>
                    )}
                  </span>
                  {selected && <span>✓</span>}
                </button>
              );
            })}

            <div style={{ padding: `${spacing.s6}px ${spacing.s10}px`, marginTop: spacing.xs, borderTop: `1px solid ${colors.border}`, fontSize: typography.tiny.fontSize, color: colors.textTertiary }}>
              {t('team_edit_magic_released_note', { count: released.length })}
            </div>
          </div>
        </>
      )}
    </div>
  );
});

function menuItemStyle(selected: boolean): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: spacing.sm,
    width: '100%',
    padding: `${spacing.sm}px ${spacing.s10}px`,
    border: 'none',
    borderRadius: borderRadius.md,
    background: selected ? tint(colors.primary, 20) : 'transparent',
    color: selected ? colors.primary : colors.text,
    font: 'inherit',
    cursor: 'pointer',
    textAlign: 'left',
  };
}
