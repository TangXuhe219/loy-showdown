/**
 * 6 位验证码输入框（对齐 Flutter HarmonyCodeInputField：隐藏 input + 6 可视方框）
 * - 单一透明 input 覆盖在方框上层，承担输入/粘贴/退格全部逻辑（自动前进/回退天然成立）
 * - 仅数字过滤、上限 length 位；填满时触发一次 onCompleted（删除后重填可再触发）
 * - error 态方框描边警示色；disabled 降透明且不响应点击
 * - 根节点 flex:1，与既有「输入框 flex:1 + 按钮」行布局无缝替换
 */
import { useRef, useState } from 'react';
import { colors, borderRadius } from '@loyshowdown/shared-ui';

export function CodeInput({
  value,
  onChange,
  onCompleted,
  length = 6,
  error = false,
  disabled = false,
  autoFocus = false,
  testId,
  ariaLabel,
}: {
  value: string;
  onChange: (code: string) => void;
  /** 填满 length 位时触发一次（删除后重新填满会再次触发） */
  onCompleted?: (code: string) => void;
  length?: number;
  error?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  testId?: string;
  ariaLabel?: string;
}) {
  const [focused, setFocused] = useState(false);
  const completedRef = useRef(false);
  const digits = Array.from({ length }, (_, i) => value[i] ?? '');

  const handleChange = (raw: string) => {
    const code = raw.replace(/\D/g, '').slice(0, length);
    onChange(code);
    if (code.length === length) {
      if (!completedRef.current) {
        completedRef.current = true;
        onCompleted?.(code);
      }
    } else {
      completedRef.current = false;
    }
  };

  return (
    <div
      data-testid={testId}
      style={{
        position: 'relative',
        flex: 1,
        display: 'flex',
        gap: 6,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {digits.map((digit, i) => {
        // 当前方框：聚焦时「下一待输入位」；填满时高亮末位
        const isCurrent = focused && !disabled && (value.length === i || (value.length === length && i === length - 1));
        const borderColor = error ? colors.error : isCurrent || digit ? colors.primary : colors.border;
        return (
          <div
            key={i}
            style={{
              flex: 1,
              minWidth: 0,
              height: 44,
              borderRadius: borderRadius.lg,
              border: `1.5px solid ${borderColor}`,
              background: colors.surface,
              color: colors.text,
              fontSize: 20,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'border-color 0.15s ease',
            }}
          >
            {digit}
          </div>
        );
      })}
      <input
        value={value}
        onChange={(e) => handleChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        disabled={disabled}
        autoFocus={autoFocus}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={length}
        aria-label={ariaLabel}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          opacity: 0,
          border: 'none',
          padding: 0,
          margin: 0,
          cursor: disabled ? 'default' : 'text',
        }}
      />
    </div>
  );
}
