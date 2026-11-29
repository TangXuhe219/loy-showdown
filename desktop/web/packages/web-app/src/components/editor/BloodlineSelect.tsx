/**
 * 血脉下拉选择（共享组件；对齐 Flutter team_member_editor _buildBloodlineSelector 下拉项带
 * BloodlineIcon(16) 的形态）。原生 <select>/<option> 无法渲染图片，自绘 button+popup 下拉
 * （复用 NatureStatPopupButton/magic 菜单先例）。TeamEdit/PetBuildEdit/DamageCalculator 三处同源消费。
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, BloodlineIcon, borderRadius } from '@loyshowdown/shared-ui';

export interface BloodlineOption {
  value: string;
  label: string;
  /** 图标语义：undefined = 无血脉（占位框）；null = 首领血脉；字符串 = 属性名 */
  icon?: string | null;
}

/** 血脉下拉（选中项与选项均挂 BloodlineIcon 16） */
export function BloodlineSelect({
  value,
  options,
  onChange,
  style,
}: {
  value: string;
  options: BloodlineOption[];
  onChange: (v: string) => void;
  style?: React.CSSProperties;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value) ?? options[0];

  const iconOf = (icon: string | null | undefined, size: number) =>
    icon === undefined ? (
      <span
        style={{
          width: size,
          height: size,
          borderRadius: size * 0.22,
          border: `1px dashed ${colors.border}`,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: Math.max(9, size * 0.5),
          color: colors.textTertiary,
          lineHeight: 1,
          flexShrink: 0,
          boxSizing: 'border-box',
        }}
      >
        —
      </span>
    ) : (
      <BloodlineIcon type={icon} size={size} />
    );

  return (
    <span style={{ position: 'relative', display: 'inline-block', width: '100%', ...style }}>
      <button
        type="button"
        data-testid="bloodline_select"
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          width: '100%',
          padding: '8px 12px',
          borderRadius: borderRadius.r10,
          border: `1px solid ${colors.border}`,
          background: colors.surface,
          fontSize: 13,
          color: colors.text,
          cursor: 'pointer',
          boxSizing: 'border-box',
        }}
      >
        {current && iconOf(current.icon, 16)}
        <span style={{ flex: 1, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {current?.label ?? ''}
        </span>
        <span style={{ fontSize: 10, color: colors.textTertiary }}>▾</span>
      </button>
      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 60 }} onClick={() => setOpen(false)} />
          <div
            data-testid="bloodline_select_menu"
            style={{
              position: 'absolute',
              top: 'calc(100% + 4px)',
              left: 0,
              right: 0,
              maxHeight: 260,
              overflowY: 'auto',
              zIndex: 61,
              background: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: borderRadius.r10,
              boxShadow: '0 4px 16px rgba(0,0,0,0.12)', /* @theme-fixed: 浮层投影（固定深度，不随主题） */
              padding: 4,
            }}
          >
            {options.map((o) => {
              const isCurrent = o.value === value;
              return (
                <div
                  key={o.value}
                  role="button"
                  tabIndex={0}
                  data-testid="bloodline_option"
                  onClick={() => { setOpen(false); onChange(o.value); }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(false); onChange(o.value); }
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: borderRadius.md,
                    fontSize: 13,
                    cursor: 'pointer',
                    color: isCurrent ? colors.primary : colors.text,
                    fontWeight: isCurrent ? 600 : 400,
                    background: isCurrent ? colors.primarySoft : 'transparent',
                  }}
                >
                  {iconOf(o.icon, 16)}
                  <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.label}</span>
                  {isCurrent && <span aria-label={t('confirm')}>✓</span>}
                </div>
              );
            })}
          </div>
        </>
      )}
    </span>
  );
}
