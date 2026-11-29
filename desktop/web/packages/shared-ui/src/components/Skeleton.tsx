/**
 * Skeleton — 骨架屏占位（对齐 Flutter lib/widgets/skeleton.dart）。
 *
 * 规格（HarmonyOS Design 重构）：
 * - 纯色 + 透明度脉冲（0.35 ↔ 0.65，cosine 波，1200ms）模拟"呼吸"加载
 * - 不使用渐变（Apple/HarmonyOS 体系禁用 LinearGradient）
 * - 颜色取自 tokens 表面次级（黑 10%），自动适配主题
 *
 * 用法：
 * <Skeleton width={100} height={16} />        // 单条文本占位
 * <Skeleton width="100%" height={24} />        // 一行占位
 * <Skeleton circle width={48} />               // 圆形占位（头像）
 *
 * ✅ 符合 L1-007/008（样式取自 tokens）、L2-005（复用组件消除手写占位）
 */
import { useEffect } from 'react';
import type { CSSProperties } from 'react';
import { colors } from '../theme/tokens';

/** 全局唯一的 keyframes 名（组件级注入 <style>，避免重复） */
const PULSE_ANIM = 'loy-skeleton-pulse';

export interface SkeletonProps {
  /** 宽度（默认 auto 填充父级） */
  width?: number | string;
  /** 高度（默认 16）；circle 时忽略并取 width；支持百分比 */
  height?: number | string;
  /** 圆角（默认 6）；circle 时强制 50%；ADR-274 P0 起接受 CSS 变量表达式（borderRadius.* 已 var 化） */
  borderRadius?: number | string;
  /** 圆形占位（头像等） */
  circle?: boolean;
  /** 自定义样式覆盖 */
  style?: CSSProperties;
}

/** 骨架屏单块占位 */
export function Skeleton({ width, height = 16, borderRadius, circle = false, style }: SkeletonProps): React.ReactElement {
  // 注入脉冲动画 keyframes（仅首次挂载；幂等）
  useEffect(() => {
    if (document.getElementById(PULSE_ANIM)) return;
    const styleEl = document.createElement('style');
    styleEl.id = PULSE_ANIM;
    styleEl.textContent = `@keyframes ${PULSE_ANIM} { 0%, 100% { opacity: 0.35; } 50% { opacity: 0.65; } }`;
    document.head.appendChild(styleEl);
  }, []);

  const blockStyle: CSSProperties = {
    width: width ?? '100%',
    height: circle ? (typeof width === 'number' ? width : 48) : height,
    borderRadius: circle ? '50%' : (borderRadius ?? 6),
    background: colors.surfaceSecondaryStrong,
    animation: `${PULSE_ANIM} 1.2s ease-in-out infinite`,
    ...style,
  };

  return <div style={blockStyle} />;
}
