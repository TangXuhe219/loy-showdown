/**
 * CountdownButton — 验证码倒计时按钮（对齐 Flutter lib/widgets/harmony/harmony_countdown_button.dart）。
 *
 * 形态（对齐 HarmonySecondaryPillButton）：透明背景 + 品牌色描边 + 品牌色文字 + 胶囊形。
 * 状态机（对齐 Flutter 三态）：
 * - 空闲态：显示 idleLabel（如"获取验证码"），可点击
 * - 加载态：onPressed 执行期间禁用点击（文案仍为 idleLabel）
 * - 倒计时态：onPressed 返回 true 后启动倒计时，显示 "{remaining}s"，禁用点击
 * - 倒计时结束：回到空闲态，文案切换 resendLabel（如"重新获取"）
 *
 * 设计决策（对齐 Flutter）：
 * - onPressed 返回 Promise<boolean>：父组件执行异步发送逻辑，按结果决定是否进入倒计时
 *   （发送失败不应进入倒计时，避免用户体验问题）；抛异常视为失败，不进入倒计时
 * - 组件卸载自动清理计时器，避免内存泄漏
 * - 外部 disabled 与内部倒计时/加载态相加（任一为 true 都禁用）
 *
 * 消费方（session AS 2026-09-09）：ForgotPasswordPage / SettingsPage EmailBindingCard。
 * LoginPage 60s 冷却已有等价实现（分派已销案勿重做），后续可择机收敛到本组件。
 */

import React, { useEffect, useRef, useState, type CSSProperties } from 'react';
import { colors } from '../theme/tokens';

export interface CountdownButtonProps {
  /** 点击回调：返回 true 启动倒计时；返回 false 或抛异常不启动 */
  onPressed: () => Promise<boolean> | boolean;
  /** 倒计时总秒数（默认 60，与服务端 EmailVerificationService.sendCooldown 对齐） */
  seconds?: number;
  /** 空闲态文案（按钮首次展示时，如"获取验证码"） */
  idleLabel: string;
  /** 倒计时结束后文案（如"重新获取"） */
  resendLabel?: string;
  /** 外部禁用（如表单未填邮箱时不可点击），与内部倒计时/加载态相加 */
  disabled?: boolean;
  /** testid（e2e 定位） */
  testId?: string;
  /** 自定义样式覆盖 */
  style?: CSSProperties;
}

/** 验证码倒计时按钮（胶囊描边形态，倒计时中降透明度提示等待）。 */
export function CountdownButton({
  onPressed,
  seconds = 60,
  idleLabel,
  resendLabel,
  disabled = false,
  testId,
  style,
}: CountdownButtonProps): React.ReactElement {
  const [remaining, setRemaining] = useState(0);
  const [loading, setLoading] = useState(false);
  const [hasCountedOnce, setHasCountedOnce] = useState(false);
  // 按压缩放（对齐 Flutter harmony_countdown_button.dart:172 AnimatedScale；禁用态恒 1.0）
  const [pressed, setPressed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  const startCountdown = () => {
    setRemaining(seconds);
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      setRemaining((c) => {
        if (c <= 1) {
          if (timerRef.current) clearInterval(timerRef.current);
          timerRef.current = null;
          setHasCountedOnce(true);
          return 0;
        }
        return c - 1;
      });
    }, 1000);
  };

  const handleClick = async () => {
    if (loading || remaining > 0 || disabled) return;
    setLoading(true);
    try {
      const shouldStart = await onPressed();
      setLoading(false);
      if (shouldStart) startCountdown();
    } catch {
      // onPressed 抛异常视为发送失败，不启动倒计时。
      setLoading(false);
    }
  };

  const isCounting = remaining > 0;
  const isDisabled = disabled || loading || isCounting;
  const label = isCounting ? `${remaining}s` : hasCountedOnce ? (resendLabel ?? idleLabel) : idleLabel;
  // 倒计时态降低视觉权重（对齐 Flutter onSurface 40% alpha）；空闲态品牌色提示可点击。
  const textColor = isCounting ? colors.textTertiary : disabled ? colors.primarySoft : colors.primary;

  return (
    <button
      type="button"
      data-testid={testId}
      onClick={handleClick}
      disabled={isDisabled}
      onPointerDown={() => {
        if (!isDisabled) setPressed(true);
      }}
      onPointerUp={() => setPressed(false)}
      onPointerLeave={() => setPressed(false)}
      onPointerCancel={() => setPressed(false)}
      style={{
        padding: '10px 16px',
        borderRadius: 999,
        border: `1px solid ${textColor}`,
        background: 'transparent',
        color: textColor,
        fontSize: 13,
        fontWeight: 500,
        cursor: isDisabled ? 'not-allowed' : 'pointer',
        flexShrink: 0,
        whiteSpace: 'nowrap',
        // 按压缩放（Pointer 事件统一覆盖鼠标/触屏，100ms 回缩）
        transition: 'transform 0.1s ease',
        transform: pressed && !isDisabled ? 'scale(0.96)' : undefined,
        ...style,
      }}
    >
      {label}
    </button>
  );
}
