/**
 * 数字手输框（2026-11-05 修「等级没法个位数自己输入」）。
 *
 * 根因：受控 number 输入若在 onChange 里即时钳制（`Math.max(min, Number(v) || 兜底)`），
 * 清空 / 退格 / 逐位输入的中间态会被立即改写——想输「7」时退格清空瞬间跳回兜底值、
 * 再按键被拼成「17」，表现为「固定取某个数值，没法自己输」
 * （PveTargetSection 野怪等级、CultivationBar 等级/成长同病，L2-010 同类修复）。
 *
 * 实际实现效果：
 * - 输入中保留草稿字符串原样显示；只有当草稿能解析为 [min,max] 内的整数时才
 *   即时 onChange（面板实时联动保持既有行为），草稿为空 / 解析失败 / 越界不提交；
 * - 失焦或按 Enter 时规范化：可解析 → 四舍五入后钳制到 [min,max] 并提交；
 *   空 / 不可解析 → 回落显示当前已提交值（不改父级状态）。
 *
 * ✅ 符合 L2-011（三处消费同源）、L1-009（无渲染入口重对象）
 */
import { useState } from 'react';

export interface NumberInputProps {
  value: number;
  min?: number;
  max?: number;
  onChange: (v: number) => void;
  placeholder?: string;
  disabled?: boolean;
  testId?: string;
  ariaLabel?: string;
  style?: React.CSSProperties;
}

/** 整数钳制（消费方域均为整数：等级 / 成长 / 伤害 / 百分比）。 */
export function clampInt(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(v)));
}

export function NumberInput({
  value,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
  onChange,
  placeholder,
  disabled,
  testId,
  ariaLabel,
  style,
}: NumberInputProps) {
  /** null = 非编辑态（显示已提交 value）；字符串 = 编辑草稿（原样显示） */
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(value);

  const commitDraft = () => {
    if (draft == null) return;
    const trimmed = draft.trim();
    setDraft(null);
    if (trimmed === '') return; // 空草稿 = 放弃编辑，回落显示 value
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return;
    const next = clampInt(n, min, max);
    if (next !== value) onChange(next);
  };

  return (
    <input
      type="number"
      min={min}
      max={max}
      value={shown}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const trimmed = raw.trim();
        if (trimmed === '') return;
        const n = Number(trimmed);
        // 草稿可解析为界内整数时即时提交（联动既有实时刷新）；越界等失焦再钳制
        if (Number.isInteger(n) && n >= min && n <= max && n !== value) onChange(n);
      }}
      onBlur={commitDraft}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commitDraft();
      }}
      data-testid={testId}
      aria-label={ariaLabel}
      style={style}
    />
  );
}
