/**
 * Dropdown — 下拉选择器（对齐 Flutter harmony/harmony_select.dart 的能力面）。
 *
 * **实际实现效果**（2026-09-10 重写，W-P1-16）：
 * - 由「原生 `<select>` 封装」改为**自绘 listbox**：原生 select 无法渲染选项图标、
 *   禁用态、label/hint，导致业务页（如首页对战模式菜单）绕过共享组件自建菜单；
 * - 支持：选项前置图标（`DropdownOption.leading`）、选项禁用（`.disabled`）、
 *   触发器 icon（`leading`，缺省取当前选项的 leading）、`label`（顶部标签）、
 *   `hint`（无值占位）、整体 `disabled`、菜单左右对齐（`align`）；
 * - 交互与可访问：`role=listbox/option` + `aria-expanded/selected/disabled`；
 *   键盘 Enter/Space/↑/↓ 打开并移动（跳过禁用项）、Enter 选中、Esc 关闭、
 *   Tab/点击外部关闭；聚焦/展开时描边取品牌色（对齐 HarmonySelect 聚焦态）。
 * - 样式全部取自 tokens（surface/border/primary/primarySoft/text 等），无硬编码色值。
 *
 * 兼容性：`value` / `options(label)` / `onChange` / `style`（作用于外层容器）/ `compact`
 * 六个既有入参与原语义保持一致，调用点无需改动即可获得新外观。
 *
 * ✅ 符合 L1-007/008（样式取自 tokens）、L2-011（下拉统一，消除页面重复实现）、ui.md §3.3
 * （属性类下拉可传 TypeIcon 作为 leading，满足「下拉必须含图标 + 中文名」）
 */
import { Fragment, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { colors, controlDropdown } from '../theme/tokens';

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  /** 选项前置图标（属性 TypeIcon / lucide 图标等）；有则渲染在文字左侧 */
  leading?: ReactNode;
  /** 选项禁用（灰显不可选；如「66 双打（即将上线）」占位项） */
  disabled?: boolean;
  /**
   * 分组名（已翻译）。相邻且同组的选项归到一个小标题下。
   * 选项很多时（如精灵排序 20+ 项）不分组会很难找；组标题不参与键盘索引，只作视觉分隔。
   */
  group?: string;
}

/** 菜单展开方向：`down`（默认，向下）/ `up`（空间不足时由调用方指定向上） */
export type DropdownMenuDirection = 'down' | 'up';

export interface DropdownProps<T extends string> {
  /** 当前选中值 */
  value: T;
  /** 选项列表 */
  options: Array<DropdownOption<T>>;
  /** 变更回调（禁用项不会触发） */
  onChange: (value: T) => void;
  /** 自定义样式覆盖（作用于外层容器，含 minWidth/width 等布局属性） */
  style?: CSSProperties;
  /** 紧凑模式：减小内边距/最小宽度/字号，用于筛选工具栏等需单行紧凑排列的场景 */
  compact?: boolean;
  /** 触发器左侧图标；缺省使用当前选中项的 `leading` */
  leading?: ReactNode;
  /** 顶部标签（对齐 HarmonySelect label） */
  label?: string;
  /** 占位文案（当前值不在 options 中时展示；缺省回退空串） */
  hint?: string;
  /** 整体禁用（不可点击、灰显） */
  disabled?: boolean;
  /** 无障碍名称（无 `label` 时建议传入） */
  ariaLabel?: string;
  /** 菜单水平对齐：`left`（默认）/ `right`（工具栏右侧场景） */
  align?: 'left' | 'right';
  /** 菜单展开方向：`down`（默认）/ `up` */
  menuDirection?: DropdownMenuDirection;
  /** 触发器测试 id（业务侧既有 `data-testid` 习惯） */
  testId?: string;
  /** 可搜索：展开后在列表顶部显示过滤框（按 label 子串匹配；默认关闭，其他调用点不受影响） */
  searchable?: boolean;
}

/** 下拉选择器（自绘 listbox） */
export function Dropdown<T extends string>({
  value,
  options,
  onChange,
  style,
  compact = false,
  leading,
  label,
  hint,
  disabled = false,
  ariaLabel,
  align = 'left',
  menuDirection = 'down',
  testId,
    searchable = false,
}: DropdownProps<T>): React.ReactElement {
  const [open, setOpen] = useState(false);
  /** 键盘导航的高亮索引（-1 = 未激活，走当前选中项） */
  const [activeIndex, setActiveIndex] = useState(-1);
  /** 可搜索模式的过滤词（searchable 关闭时恒为空串，不影响默认行为） */
  const [query, setQuery] = useState('');
  const visibleOptions = query.trim()
    ? options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()))
    : options;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const selectedIndex = options.findIndex((o) => o.value === value);
  const current = selectedIndex >= 0 ? options[selectedIndex] : null;
  const triggerLeading = leading ?? current?.leading ?? null;

  // 点击组件外部关闭（仅展开时挂监听）
  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [open]);

  // 展开时把高亮索引对齐到当前选中项（禁用项向下寻找首个可用项）
  useEffect(() => {
    if (!open) return;
    let idx = selectedIndex;
    if (idx < 0 || options[idx]?.disabled) {
      idx = options.findIndex((o) => !o.disabled);
    }
    setActiveIndex(idx);
    // 仅在展开瞬间重置，避免 options 变化时打断键盘导航
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /** 关闭菜单并把焦点还给触发器 */
  const close = (focusTrigger = true) => {
    setOpen(false);
    setActiveIndex(-1);
    if (focusTrigger) triggerRef.current?.focus();
  };

  /** 选中一项（禁用项忽略） */
  const select = (opt: DropdownOption<T>) => {
    if (opt.disabled) return;
    onChange(opt.value);
    close();
  };

  /** 键盘：移动高亮（跳过禁用项，循环到两端即停） */
  const move = (delta: 1 | -1) => {
    if (options.length === 0) return;
    let idx = activeIndex;
    for (let step = 0; step < options.length; step++) {
      idx += delta;
      if (idx < 0) idx = options.length - 1;
      if (idx >= options.length) idx = 0;
      if (!options[idx]?.disabled) break;
    }
    setActiveIndex(idx);
  };

  const onTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const opt = options[activeIndex];
      if (opt) select(opt);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  // 2026-11-03（B4-8 像素级对齐批）：trigger 规格改为消费 tokens.json controlDropdown
  // （原为组件内硬编码 7/26/9、12、13、78、1.5；Android FilterDropdown 现消费同一组）。
  const triggerPadding = compact
    ? `${controlDropdown.compactPaddingTop}px ${controlDropdown.compactPaddingEnd}px ${controlDropdown.compactPaddingBottom}px ${controlDropdown.compactPaddingStart}px`
    : '10px 34px 10px 12px';
  const triggerFontSize = compact ? controlDropdown.compactFontSize : 14;
  const triggerMinWidth = compact ? controlDropdown.compactMinWidth : 120;

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex', flexDirection: 'column', ...style }}>
      {label && (
        <span style={{ fontSize: 12, color: colors.textSecondary, marginBottom: 4 }}>{label}</span>
      )}
      <div style={{ position: 'relative', display: 'flex' }}>
        <button
          type="button"
          ref={triggerRef}
          data-testid={testId}
          disabled={disabled}
          aria-label={ariaLabel ?? label}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => !disabled && setOpen((v) => !v)}
          onKeyDown={onTriggerKeyDown}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            width: '100%',
            minWidth: triggerMinWidth,
            padding: triggerPadding,
            borderRadius: compact ? controlDropdown.compactRadius : 12,
            border: `${controlDropdown.borderWidth}px solid ${open ? colors.primary : colors.border}`,
            background: colors.surface,
            color: current ? colors.text : colors.textTertiary,
            fontSize: triggerFontSize,
            fontFamily: 'inherit',
            textAlign: 'left',
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.5 : 1,
            transition: 'border-color 0.15s ease',
          }}
        >
          {triggerLeading && (
            <span style={{ display: 'inline-flex', flexShrink: 0, alignItems: 'center' }}>{triggerLeading}</span>
          )}
          <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {current ? current.label : (hint ?? '')}
          </span>
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden
            style={{
              flexShrink: 0,
              transform: open ? 'rotate(180deg)' : 'none',
              transition: 'transform 0.15s ease',
            }}
          >
            <path d="M6 9l6 6 6-6" stroke={colors.textSecondary} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      {open && options.length > 0 && (
        <div
          id={listId}
          role="listbox"
          style={{
            position: 'absolute',
            [menuDirection === 'down' ? 'top' : 'bottom']: 'calc(100% + 4px)',
            ...(align === 'right' ? { right: 0 } : { left: 0 }),
            zIndex: 40,
            width: 'max-content',
            minWidth: '100%',
            maxHeight: 280,
            overflowY: 'auto',
            padding: 4,
            borderRadius: 12,
            border: `1px solid ${colors.border}`,
            background: colors.surface,
            boxShadow: '0 4px 16px rgba(0, 0, 0, 0.12)', /* @theme-fixed: 下拉浮层投影（固定深度） */
          }}
        >
      {open && searchable && (
        <div style={{ padding: 4 }}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索…"
            aria-label="搜索选项"
            data-testid={testId ? `${testId}_search` : undefined}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '6px 8px',
              borderRadius: 8,
              border: `1px solid ${colors.border}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 13,
            }}
          />
        </div>
      )}
          {visibleOptions.map((opt, idx) => {
            const selected = idx === selectedIndex;
            const active = idx === activeIndex;
            // 组标题：与上一项组名不同时插入（首项有组名也插）
            const groupLabel = opt.group && opt.group !== options[idx - 1]?.group ? opt.group : null;
            return (
              <Fragment key={opt.value}>
                {groupLabel && (
                  <div
                    role="presentation"
                    style={{
                      padding: idx === 0 ? '2px 10px 4px' : '10px 10px 4px',
                      fontSize: 11,
                      fontWeight: 600,
                      color: colors.textTertiary,
                      letterSpacing: '0.02em',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {groupLabel}
                  </div>
                )}
                <div
                  role="option"
                  aria-selected={selected}
                  aria-disabled={opt.disabled ?? false}
                  data-testid={testId ? `${testId}_option_${opt.value}` : undefined}
                  onMouseEnter={() => !opt.disabled && setActiveIndex(idx)}
                  onClick={() => select(opt)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: compact ? '7px 10px' : '9px 12px',
                    borderRadius: 8,
                    fontSize: triggerFontSize,
                    whiteSpace: 'nowrap',
                    cursor: opt.disabled ? 'not-allowed' : 'pointer',
                    opacity: opt.disabled ? 0.45 : 1,
                    background: active && !opt.disabled ? colors.surfaceSecondary : 'transparent',
                    color: selected ? colors.primary : colors.text,
                    fontWeight: selected ? 600 : 400,
                  }}
                >
                  {opt.leading && (
                    <span style={{ display: 'inline-flex', flexShrink: 0, alignItems: 'center' }}>{opt.leading}</span>
                  )}
                  <span>{opt.label}</span>
                </div>
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
