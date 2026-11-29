/**
 * ConditionChipsRow — 「已选条件」标签行（搜索条件 + 维度筛选统一回显）。
 *
 * 口径（ADR-382，2026-11-22 用户拍板）：
 * - 每条条件 = 一个胶囊：`<分类>：<值>` + ✕；整条可点即移除该条件（✕ 只是视觉提示）。
 * - 条件 ≥2 条时尾部显示「清除全部」文字按钮；1 条时只靠标签自身移除。
 * - 无条件时由调用方整行不渲染（本组件 chips 为空返回 null）。
 * - 视觉：中性胶囊（surfaceSecondary 底 + border），悬停加深、✕ 悬停转 error；
 *   全部取 tokens，无硬编码色值（L1-007/008）。
 *
 * ✅ 符合 L1-003（仅渲染，移除由调用方回调）、L1-007/008（tokens）、L2-011（消除各页重复实现）
 */
import { colors, spacing, borderRadius } from '../theme/tokens';

/** 单条已选条件 */
export interface ConditionChip {
  /** 稳定 key（React key 用，如 `search:0` / `skill:123`） */
  id: string;
  /** 分类名（已翻译：搜索 / 属性 / 特性 / 技能 …） */
  kind: string;
  /** 条件值（已是展示文案，如「回合结束」「水」） */
  value: string;
  /** 移除该条件 */
  onRemove: () => void;
}

export interface ConditionChipsRowProps {
  chips: ConditionChip[];
  /** 清除全部（≥2 条时显示按钮） */
  onClearAll: () => void;
  /** 「清除全部」文案（已翻译） */
  clearLabel: string;
  /** 标签 aria-label 生成器（已翻译模板，如「移除条件：属性 水」） */
  removeLabel: (chip: ConditionChip) => string;
  /** 容器 aria-label（默认「已选条件」） */
  ariaLabel?: string;
}

export function ConditionChipsRow({
  chips,
  onClearAll,
  clearLabel,
  removeLabel,
  ariaLabel = '已选条件',
}: ConditionChipsRowProps): React.ReactElement | null {
  if (chips.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-testid="condition_chips_row"
      style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
    >
      {chips.map((chip) => (
        <button
          key={chip.id}
          type="button"
          data-testid={`condition_chip_${chip.id}`}
          aria-label={removeLabel(chip)}
          onClick={chip.onRemove}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 28,
            padding: '0 8px 0 12px',
            borderRadius: borderRadius.round,
            border: `1px solid ${colors.border}`,
            background: colors.surfaceSecondary,
            color: colors.textSecondary,
            fontSize: 12,
            fontFamily: 'inherit',
            cursor: 'pointer',
            transition: 'background 0.12s ease',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = colors.surfaceSecondaryStrong;
            const x = e.currentTarget.querySelector<HTMLElement>('[data-role="x"]');
            if (x) x.style.color = colors.error;
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = colors.surfaceSecondary;
            const x = e.currentTarget.querySelector<HTMLElement>('[data-role="x"]');
            if (x) x.style.color = colors.textTertiary;
          }}
        >
          <span style={{ color: colors.textTertiary }}>{chip.kind}：</span>
          <span style={{ color: colors.text, fontWeight: 500 }}>{chip.value}</span>
          <span data-role="x" aria-hidden style={{ color: colors.textTertiary, fontSize: 10 }}>
            ✕
          </span>
        </button>
      ))}
      {chips.length >= 2 && (
        <button
          type="button"
          data-testid="condition_chips_clear_all"
          onClick={onClearAll}
          style={{
            border: 'none',
            background: 'transparent',
            color: colors.primary,
            fontSize: 12,
            fontWeight: 600,
            fontFamily: 'inherit',
            cursor: 'pointer',
            padding: `4px ${spacing.chip * 3}px`,
            borderRadius: borderRadius.sm,
          }}
        >
          {clearLabel}
        </button>
      )}
    </div>
  );
}
