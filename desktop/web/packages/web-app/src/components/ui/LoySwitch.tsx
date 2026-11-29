/**
 * 统一开关（2026-11-24）——替代裸 `<input type="checkbox">` 的方块。
 *
 * 形态对齐旧原生 Material3 Switch（轨道 42×24 + 圆点 18），颜色取 tokens：
 * 开 = primary，关 = borderStrong；圆点固定白（轨道色底上双模式均达标）。
 * 消费方：首页悬浮助手开关、About 开发者区（羁绊排行采集 / VPN 采集 / 自动上传）。
 *
 * ✅ 符合 L1-007/008（tokens）、L3-005（role=switch + aria-checked 可访问性）
 */
import { colors } from '@loyshowdown/shared-ui';

export interface LoySwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
  testId?: string;
}

export function LoySwitch({ checked, onChange, ariaLabel, disabled = false, testId }: LoySwitchProps): React.ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled}
      onClick={(e) => {
        // 独立命中区：不触发外层行点击（对齐旧原生「Switch 命中区独立，点卡片其余区域 = 进页」）
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
      style={{
        position: 'relative',
        width: 42,
        height: 24,
        borderRadius: 999,
        border: 'none',
        background: checked ? colors.primary : colors.borderStrong,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        flexShrink: 0,
        padding: 0,
        transition: 'background 0.15s ease',
      }}
    >
      <span
        style={{
          position: 'absolute',
          top: 3,
          left: checked ? 21 : 3,
          width: 18,
          height: 18,
          borderRadius: '50%',
          background: '#FFFFFF', // @theme-fixed: 开关圆点固定白（轨道色底双模式均达标）
          transition: 'left 0.15s ease',
        }}
      />
    </button>
  );
}
