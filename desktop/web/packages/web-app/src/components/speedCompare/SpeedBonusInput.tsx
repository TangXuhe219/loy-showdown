/**
 * SpeedBonusInput — 速度加成输入（固定值 + 百分比，两个独立输入框）
 *
 * 需求（2026-09-13 用户确认口径）：
 * - 置于「性格 + 速度个体」之外，供用户推演「加成后」的速度线位置（增 / 减益）；
 * - **固定值与百分比相互独立、可同时填写并叠加生效**（非二选一，2026-09-13 用户确认）；
 * - 叠加口径：先固定值、再百分比 —— `(配置速度 + 固定值) × (1 + 百分比 / 100)`；
 * - 两组各自步进 10 为一个单位（`SPEED_BONUS_STEP`），各配 `-` / `+` 按钮便于快速调整；
 * - 允许负值，合法范围 `-999 ~ 999`；非数字 / 超范围 → **轻提示**（不阻断输入）且不参与速度计算
 *   （沿用上一次合法值），失焦后回退显示为上一次合法值，避免残留非法文本。
 *
 * 数值解析 / 叠加全部走 core/speedCompareCore 纯函数（本组件只做输入态与轻提示）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌消费）、L2-008（独立组件）、L2-011（双输入框复用同一子组件）
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { colors, spacing, borderRadius } from '@loyshowdown/shared-ui';
import {
  SPEED_BONUS_MAX,
  SPEED_BONUS_MIN,
  SPEED_BONUS_STEP,
  parseSpeedBonusValue,
  stepSpeedBonus,
  type SpeedBonus,
} from '../../core/speedCompareCore';

interface Props {
  /** 当前速度加成（由父级持有，作为「上一次合法值」的真源） */
  bonus: SpeedBonus;
  /** 合法变更时上报（非法输入不触发，父级沿用原值） */
  onChange: (bonus: SpeedBonus) => void;
  /** 测试锚点前缀（浮窗 = 'position'，对比弹窗 = 'a' / 'b'） */
  testIdPrefix: string;
}

/** 步进按钮样式（方形，与输入框同高） */
const stepButtonStyle: CSSProperties = {
  width: 24,
  height: 26,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  borderRadius: borderRadius.r6,
  border: `1px solid ${colors.border}`,
  background: 'transparent',
  color: colors.text,
  fontSize: 14,
  lineHeight: 1,
  cursor: 'pointer',
};

/** 输入框样式（非法时描边转为错误色，配合下方轻提示） */
function inputStyle(invalid: boolean): CSSProperties {
  return {
    width: 56,
    height: 26,
    boxSizing: 'border-box',
    textAlign: 'center',
    padding: '4px 6px',
    borderRadius: borderRadius.r6,
    border: `1px solid ${invalid ? colors.error : colors.border}`,
    background: 'transparent',
    color: colors.text,
    fontSize: 12,
    lineHeight: 1.4,
  };
}

/** 单个加成输入组（固定值 / 百分比各一组）：标签 + 步进 + 输入框 + 独立轻提示 */
function BonusFieldGroup({
  label,
  value,
  percent,
  testId,
  onChange,
}: {
  label: string;
  value: number;
  /** 是否在输入框后附 `%` 后缀（百分比组） */
  percent: boolean;
  /** 测试锚点（形如 `speed_bonus_input_<前缀>_<字段>`） */
  testId: string;
  onChange: (value: number) => void;
}) {
  const { t } = useTranslation();
  // 输入框文本为本地态：允许输入过程中的非法中间态（空串 / 只有负号）而不立即改写父级值
  const [text, setText] = useState(() => String(value));
  const [invalid, setInvalid] = useState(false);

  // 外部值变化（步进 / 浮窗切换形态重置）时同步文本，避免本地态滞留
  useEffect(() => {
    setText(String(value));
    setInvalid(false);
  }, [value]);

  /** 输入变更：合法即上报；非法仅置轻提示（不改变参与计算的值） */
  const handleInput = (raw: string) => {
    setText(raw);
    const parsed = parseSpeedBonusValue(raw);
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onChange(parsed);
  };

  /** 步进（- / + 每次 10，结果夹取到合法范围） */
  const step = (delta: number) => {
    const next = stepSpeedBonus(value, delta);
    setText(String(next));
    setInvalid(false);
    onChange(next);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.xs }}>
        <span style={{ fontSize: 12, color: colors.textSecondary, flexShrink: 0 }}>{label}</span>
        <button
          type="button"
          data-testid={`speed_bonus_dec_${testId}`}
          aria-label={t('speed_compare_bonus_decrease', { label, step: SPEED_BONUS_STEP })}
          title={t('speed_compare_bonus_decrease', { label, step: SPEED_BONUS_STEP })}
          onClick={() => step(-SPEED_BONUS_STEP)}
          style={stepButtonStyle}
        >
          −
        </button>
        <input
          value={text}
          data-testid={`speed_bonus_input_${testId}`}
          inputMode="numeric"
          aria-invalid={invalid}
          aria-label={label}
          onChange={(e) => handleInput(e.target.value)}
          onBlur={() => {
            // 失焦回退：非法文本不保留（值本身未被采纳），恢复为上一次合法值
            if (invalid) {
              setText(String(value));
              setInvalid(false);
            }
          }}
          style={inputStyle(invalid)}
        />
        {percent ? (
          <span style={{ fontSize: 12, color: colors.textSecondary, lineHeight: 1 }}>%</span>
        ) : null}
        <button
          type="button"
          data-testid={`speed_bonus_inc_${testId}`}
          aria-label={t('speed_compare_bonus_increase', { label, step: SPEED_BONUS_STEP })}
          title={t('speed_compare_bonus_increase', { label, step: SPEED_BONUS_STEP })}
          onClick={() => step(SPEED_BONUS_STEP)}
          style={stepButtonStyle}
        >
          +
        </button>
      </div>
      {/* 轻提示：非阻断，仅说明合法范围（非法时输入框描边同步转错误色） */}
      {invalid ? (
        <span data-testid={`speed_bonus_hint_${testId}`} style={{ fontSize: 11, color: colors.error }}>
          {t('speed_compare_bonus_invalid', { min: SPEED_BONUS_MIN, max: SPEED_BONUS_MAX })}
        </span>
      ) : null}
    </div>
  );
}

/** 速度加成输入（固定值 / 百分比两组独立并排，可同时生效） */
export function SpeedBonusInput({ bonus, onChange, testIdPrefix }: Props) {
  const { t } = useTranslation();

  return (
    <div
      data-testid={`speed_config_bonus_${testIdPrefix}`}
      style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}
    >
      <span style={{ fontSize: 12, color: colors.textSecondary }}>{t('speed_compare_bonus_label')}</span>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.md, flexWrap: 'wrap' }}>
        <BonusFieldGroup
          label={t('speed_compare_bonus_flat')}
          value={bonus.flat}
          percent={false}
          testId={`${testIdPrefix}_flat`}
          onChange={(flat) => onChange({ ...bonus, flat })}
        />
        <BonusFieldGroup
          label={t('speed_compare_bonus_percent')}
          value={bonus.percent}
          percent
          testId={`${testIdPrefix}_percent`}
          onChange={(percent) => onChange({ ...bonus, percent })}
        />
      </div>
    </div>
  );
}
