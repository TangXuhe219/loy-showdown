/**
 * 速度配置选择器（性格三档 + 速度个体 0/7/8/9/10）
 *
 * 速度对比功能的两处消费方共用（定位浮窗 SpeedPositionPanel / 两两对比 SpeedCompareDialog），
 * 故抽一处公共组件，避免复制粘贴（对齐 ui.md §3.1「抽取公共组件」）。
 *
 * 口径（对齐阵容编辑器 IvEditor）：
 * - 性格三档 = 加速（速度 +20%）/ 中性（0）/ 减速（速度 -10%），档位与文案见 speedCompareCore。
 * - 速度个体为用户视角 0/7/8/9/10（`0` = 未加个体），内部 ×6（0→0 / 7→42 … 10→60），默认 10。
 * - 选中态样式逐项对齐 IvEditor：padding 4px 7px / 圆角 6 / 主色描边 / 主色淡底 / 加粗。
 *
 * [chipStyle] / [ChipRow] 为本文件内部 chip 类选择器的公共实现（速度加成已改为两个独立输入框，不再复用此处 chip）。
 *
 * ✅ 符合 L1-003（仅渲染与回调，数值计算在 core/speedCompareCore 纯函数）、
 *    L1-007/008（颜色取自 shared-ui tokens，无硬编码色值）、L2-011（抽公共组件免复制粘贴）
 */
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, tint, borderRadius } from '@loyshowdown/shared-ui';
import { SPEED_IV_OPTIONS, SPEED_NATURE_LEVELS, type SpeedNatureLevel } from '../../core/speedCompareCore';

interface Props {
  /** 当前性格档位 */
  natureLevel: SpeedNatureLevel;
  /** 当前速度个体（用户视角 7/8/9/10） */
  ivUserView: number;
  onNatureChange: (level: SpeedNatureLevel) => void;
  onIvChange: (iv: number) => void;
  /** 测试锚点前缀（浮窗 = 'position'，对比弹窗 = 'a' / 'b'），避免同页多个实例 testid 冲突 */
  testIdPrefix: string;
}

/** 档位 chip 样式（选中态与 IvEditor 逐项一致） */
function chipStyle(selected: boolean): CSSProperties {
  return {
    padding: '4px 8px',
    borderRadius: borderRadius.r6,
    border: `1px solid ${selected ? colors.primary : colors.border}`,
    // tokens 说明：colors.primary 为 var() 表达式，`${color}1a` 拼接会产出非法声明被整行丢弃，故用 tint()
    background: selected ? tint(colors.primary, 10) : 'transparent',
    color: selected ? colors.primary : colors.text,
    fontWeight: selected ? 600 : 400,
    fontSize: 12,
    cursor: 'pointer',
    lineHeight: 1.4,
  };
}

/** 档位行（左侧标签 + 右侧 chip 组） */
function ChipRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{label}</span>
      <div style={{ display: 'flex', gap: spacing.xs, flexWrap: 'wrap' }}>{children}</div>
    </div>
  );
}

/** 速度配置选择器 */
export function SpeedConfigSelector({
  natureLevel,
  ivUserView,
  onNatureChange,
  onIvChange,
  testIdPrefix,
}: Props) {
  const { t } = useTranslation();
  return (
    <div
      data-testid={`speed_config_${testIdPrefix}`}
      style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}
    >
      <ChipRow label={t('speed_compare_nature_label')}>
        {SPEED_NATURE_LEVELS.map((opt) => {
          const selected = opt.level === natureLevel;
          return (
            <button
              key={opt.level}
              type="button"
              data-testid={`speed_nature_${testIdPrefix}_${opt.level}`}
              aria-pressed={selected}
              onClick={() => onNatureChange(opt.level)}
              style={chipStyle(selected)}
            >
              {t(opt.labelKey)}
            </button>
          );
        })}
      </ChipRow>
      <ChipRow label={t('speed_compare_iv_label')}>
        {SPEED_IV_OPTIONS.map((iv) => {
          const selected = iv === ivUserView;
          return (
            <button
              key={iv}
              type="button"
              data-testid={`speed_iv_${testIdPrefix}_${iv}`}
              aria-pressed={selected}
              onClick={() => onIvChange(iv)}
              style={chipStyle(selected)}
            >
              {iv}
            </button>
          );
        })}
      </ChipRow>
    </div>
  );
}
