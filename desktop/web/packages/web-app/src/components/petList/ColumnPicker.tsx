/**
 * 列选择器（精灵表格视图用）——对齐 Bwiki 精灵列表的「列设置」。
 *
 * Bwiki 的做法是 `data-hidden-columns="a b c"` + CSS `[data-hidden-columns~="x"] :nth-child(N){display:none}`，
 * 纯属性切换零重排。我们跑在 React 里，等价做法是把可见列集合放 state，
 * 渲染时跳过隐藏列——效果相同（不重建已可见单元格，只增删列）。
 *
 * ✅ 符合 L1-003（纯渲染，列定义由父级传入）、L1-007（样式取令牌）、L2-008（单一职责）
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, CheckCheck, Columns3, Minus } from 'lucide-react';
import { borderRadius, colors, shadows, spacing, typography } from '@loyshowdown/shared-ui';

export interface ColumnOption {
  key: string;
  label: string;
  /** 必显列不可关闭（如名称列），避免用户把表格关成空表 */
  required?: boolean;
  /** 分组名（已翻译）。同组的列在选择面板里聚在一起——列一多不分组的勾选列表会很难找。 */
  group?: string;
}

export interface ColumnPickerProps {
  /** 全部可选列（含必显列） */
  options: ColumnOption[];
  /** 当前隐藏的列 key */
  hidden: readonly string[];
  onChange: (hidden: string[]) => void;
  /** 无障碍名称（调用方传已翻译文案） */
  ariaLabel: string;
}

export function ColumnPicker({ options, hidden, onChange, ariaLabel }: ColumnPickerProps) {
  const { t } = useTranslation();
  const groupSelectLabel = t('pet_table_group_select_all');
  const groupClearLabel = t('pet_table_group_clear_all');
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // 点击外部 / Esc 关闭（面板是绝对定位，不阻塞页面其它区域）
  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const visibleCount = options.length - hidden.length;

  // 按 group 首次出现顺序聚合（保持调用方给定的列序，不重排）
  const groupedOptions = options.reduce<Array<[string | undefined, ColumnOption[]]>>((acc, opt) => {
    const last = acc[acc.length - 1];
    if (last && last[0] === opt.group) last[1].push(opt);
    else acc.push([opt.group, [opt]]);
    return acc;
  }, []);

  const toggle = (key: string, required?: boolean) => {
    if (required) return;
    onChange(hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]);
  };

  return (
    <div ref={rootRef} style={{ position: 'relative', flexShrink: 0 }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={ariaLabel}
        title={ariaLabel}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: spacing.xs,
          padding: `${spacing.xs}px ${spacing.sm}px`,
          border: `1px solid ${colors.border}`,
          borderRadius: borderRadius.md,
          background: open ? colors.surfaceSecondary : colors.surface,
          color: colors.textSecondary,
          ...typography.bodySmall,
          cursor: 'pointer',
        }}
      >
        <Columns3 size={16} />
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
          {visibleCount}/{options.length}
        </span>
      </button>

      {open && (
        <div
          role="group"
          aria-label={ariaLabel}
          className="loy-popover-enter"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            zIndex: 40,
            minWidth: 168,
            // 列多（含有效种族值 / 评分）时面板可能超过视口高度，限高内滚
            maxHeight: 'min(60vh, 420px)',
            overflowY: 'auto',
            padding: spacing.xs,
            border: `1px solid ${colors.border}`,
            borderRadius: borderRadius.lg,
            background: colors.surface,
            boxShadow: shadows.md,
            // 从触发按钮方向展开（Bwiki 弹层手感）
            transformOrigin: 'top right',
          }}
        >
          {/* 按分组渲染：组标题即「整组开关」（点一次全选/全不选），组内再单独微调 */}
          {groupedOptions.map(([group, opts], gi) => {
            // 必显列不参与整组切换
            const switchable = opts.filter((o) => !o.required);
            const shownCount = switchable.filter((o) => !hidden.includes(o.key)).length;
            const allShown = switchable.length > 0 && shownCount === switchable.length;
            const someShown = shownCount > 0 && !allShown;

            const toggleGroup = () => {
              if (switchable.length === 0) return;
              const keys = switchable.map((o) => o.key);
              if (allShown) {
                onChange([...hidden, ...keys.filter((k) => !hidden.includes(k))]);
              } else {
                onChange(hidden.filter((k) => !keys.includes(k)));
              }
            };

            return (
              <div key={group || `__g${gi}`} style={{ marginTop: gi === 0 ? 0 : spacing.xs }}>
                {group && (
                  <button
                    type="button"
                    onClick={toggleGroup}
                    disabled={switchable.length === 0}
                    title={allShown ? groupClearLabel : groupSelectLabel}
                    aria-label={`${group} ${allShown ? groupClearLabel : groupSelectLabel}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: spacing.xs,
                      width: '100%',
                      padding: `${spacing.chip}px ${spacing.sm}px`,
                      border: 0,
                      borderRadius: borderRadius.sm,
                      background: 'transparent',
                      color: colors.textTertiary,
                      ...typography.tiny,
                      textAlign: 'left',
                      cursor: switchable.length === 0 ? 'default' : 'pointer',
                    }}
                  >
                    {/* 整组状态：全选 / 部分 / 未选 —— 三态一眼可见，避免「点了没反应」的错觉 */}
                    <span style={{ width: 16, flexShrink: 0, display: 'inline-flex' }}>
                      {allShown ? <CheckCheck size={14} /> : someShown ? <Minus size={14} /> : null}
                    </span>
                    <span style={{ flex: 1, minWidth: 0 }}>{group}</span>
                  </button>
                )}
                {opts.map((opt) => {
                const shown = !hidden.includes(opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => toggle(opt.key, opt.required)}
                    disabled={opt.required}
                    aria-pressed={shown}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: spacing.sm,
                      width: '100%',
                      padding: `${spacing.xs}px ${spacing.sm}px`,
                      border: 0,
                      borderRadius: borderRadius.sm,
                      background: 'transparent',
                      color: opt.required ? colors.textTertiary : colors.text,
                      ...typography.bodySmall,
                      textAlign: 'left',
                      cursor: opt.required ? 'default' : 'pointer',
                    }}
                  >
                    {/* 勾选位：占用固定宽度保证文字左对齐 */}
                    <span style={{ width: 16, flexShrink: 0, display: 'inline-flex' }}>
                      {shown && <Check size={14} color={colors.primary} />}
                    </span>
                    <span style={{ flex: 1, minWidth: 0 }}>{opt.label}</span>
                  </button>
                );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
