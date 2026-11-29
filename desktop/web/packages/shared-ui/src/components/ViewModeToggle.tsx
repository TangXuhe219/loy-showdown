/**
 * ViewModeToggle —— 视图模式分段切换器（胶囊按钮组）。
 *
 * 用途：同一数据集的不同呈现形态切换（卡片 / 紧凑列表 / 图标网格）。
 * 设计参照 Bwiki 图鉴的「显示选项」按钮组，收敛为全站唯一实现：
 * 精灵图鉴、技能图鉴以及后续任何列表页共用，禁止各页面自造一套（L2-011）。
 *
 * ✅ 符合 L1-003（纯渲染无业务逻辑）、L1-007/008（样式全取令牌）
 * ✅ 符合 L2-006（选项参数化）、L2-018（新增交互先抽公共组件 + 令牌消费）
 */
import React from 'react';
import { animation, borderRadius, colors, spacing, toolbar, typography } from '../theme/tokens';

export interface ViewModeOption<T extends string = string> {
  /** 模式标识（持久化键值，勿随意改名） */
  value: T;
  /** 可见文案 */
  label: string;
  /** 可选图标（与 label 二选一或并存） */
  icon?: React.ReactNode;
  /** 无障碍名称（仅图标时必填；无则回落 label） */
  title?: string;
}

export interface ViewModeToggleProps<T extends string = string> {
  /** 当前模式 */
  value: T;
  /** 可选项（至少 2 个） */
  options: Array<ViewModeOption<T>>;
  /** 切换回调 */
  onChange: (value: T) => void;
  /** 整组无障碍名称（读屏播报用，调用方传已翻译文案） */
  ariaLabel: string;
  /** 紧凑尺寸（放进工具行时用） */
  compact?: boolean;
  /**
   * 仅图标模式：方形按钮，`label` 转为 title / aria-label 不显示。
   * 用于 3 档以上的视图切换（文字胶囊会占满工具行）；档位越多越依赖图标语义 + 悬浮提示。
   */
  iconOnly?: boolean;
}

/**
 * 分段切换器。
 * 无障碍：整组 role=radiogroup + 每项 role=radio/aria-checked——「互斥单选」的真实语义，
 * 与 Bwiki 的 aria-pressed 表达同一件事但语义更准确（读屏会播报「第 N 项，共 M 项」）。
 */
export function ViewModeToggle<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  compact = false,
  iconOnly = false,
}: ViewModeToggleProps<T>): React.ReactElement {
  const padV = spacing.xs;
  const padH = compact ? spacing.sm : spacing.md;

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: spacing.chip,
        padding: spacing.micro,
        border: `1px solid ${colors.border}`,
        borderRadius: iconOnly ? toolbar.sortBtnRadius : borderRadius.pill,
        background: colors.surface,
        flexShrink: 0,
      }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const name = opt.title ?? opt.label;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={name}
            title={name}
            onClick={() => {
              if (!active) onChange(opt.value);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: spacing.xs,
              // 纯图标：正方形命中区（尺寸与工具行排序按钮同档，工具行视觉高度一致）
              ...(iconOnly
                ? { width: toolbar.sortBtnSize, height: toolbar.sortBtnSize, padding: 0 }
                : { padding: `${padV}px ${padH}px` }),
              border: 0,
              borderRadius: iconOnly ? toolbar.sortBtnRadius : borderRadius.pill,
              // 选中用主色实底（Bwiki「选中块填充」同构，取本产品语义色）
              background: active ? colors.primary : 'transparent',
              color: active ? colors.onPrimary : colors.textSecondary,
              ...typography.bodySmall,
              fontWeight: active ? 600 : 500,
              lineHeight: 1.4,
              cursor: active ? 'default' : 'pointer',
              whiteSpace: 'nowrap',
              // 切换时底色/文字平滑（时长与曲线取令牌，禁裸值 L1-007）
              transition: `background-color ${animation.durationFast} ${animation.easingMove}, color ${animation.durationFast} ${animation.easingMove}`,
            }}
          >
            {opt.icon}
            {!iconOnly && opt.label}
          </button>
        );
      })}
    </div>
  );
}
