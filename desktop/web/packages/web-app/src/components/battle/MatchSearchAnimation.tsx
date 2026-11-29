/**
 * 匹配搜索动画（雷达扫描 + 双层脉冲圆环）—— AI 对战 / 在线匹配共用组件。
 *
 * 对齐 Flutter 参考端（2026-09-04 抽公共组件，消除两页各自复制粘贴 keyframes）：
 * - `battle_feature/.../matchmaking_page.dart` `_RadarSearchAnimation`（66 单打人人匹配）
 * - `ai_battle/ai_battle_matchmaking_page.dart` `_RadarSearchAnimation`（AI 对战复刻版）
 *
 * 实际实现效果：
 * - 渲染 160×160 圆形容器内三层（保持原两页 DOM 顺序，consistency locators 依赖）：
 *   1) 双层错相脉冲圆环：2px 描边，1.5s ease-out 无限循环，第二层延迟 0.75s（错相）
 *   2) 60° 扇形雷达扫描：conic-gradient 由 30% 主题色透明衰减，2s linear 无限旋转
 *   3) 中心图标（调用方注入，40px 建议；AI=Bot、在线=Search，色随主题色）
 * - 主题色参数化：AI 传 colors.accent（橙）、在线传 colors.primary（主色），
 *   对齐 Flutter「AI 阶段 deepOrange / 人类匹配 colorScheme.primary」的语义差异；
 *   脉冲边框与雷达扫描都跟随主题色（conic 用 color-mix，兼容 CSS 变量主题色）
 * - keyframes（matchPulse / matchSpin）在本组件内单份注入，不再由页面复制
 *
 * 注意：本组件不承担外层 flex 居中/间距，由调用页面保留原 wrapper（testid 归属页面）。
 * ✅ 符合 L1-003（纯渲染组件）、L1-007/008（颜色由调用方消费令牌）、L2-011（防复制粘贴）
 */
import type { CSSProperties, ReactNode } from 'react';

export interface MatchSearchAnimationProps {
  /** 主题色（脉冲环描边 + 雷达扫描），应为 shared-ui colors 令牌 */
  color: string;
  /** 中心图标（40px 建议，色随 color） */
  icon: ReactNode;
  /** 容器直径（默认 160，对齐 Flutter SizedBox 160×160） */
  size?: number;
  /** 状态文案（可选，渲染在圆形容器下方；内容/文案变化时淡入，
   *  对齐 Flutter ai_battle_matchmaking_page.dart:167 AnimatedSwitcher 300ms 交叉淡入） */
  caption?: ReactNode;
  /** 状态标识（可选）：caption 内容随状态切换时传入（如 'queuing' | 'matched'），触发重挂载淡入 */
  captionKey?: string | number;
  /** 透传到圆形容器的额外样式 */
  style?: CSSProperties;
}

export default function MatchSearchAnimation({
  color,
  icon,
  size = 160,
  caption,
  captionKey,
  style,
}: MatchSearchAnimationProps) {
  return (
    <>
      <div style={{ position: 'relative', width: size, height: size, ...style }}>
        {/* 脉冲圆环（外圈，错相前层） */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: '50%',
            border: `2px solid ${color}`,
            animation: 'matchPulse 1.5s ease-out infinite',
          }}
        />
        {/* 脉冲圆环（错相层，延迟 0.75s = 半周期） */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: '50%',
            border: `2px solid ${color}`,
            animation: 'matchPulse 1.5s ease-out 0.75s infinite',
          }}
        />
        {/* 60° 扇形雷达扫描线（对齐 Flutter _RadarSweepPainter SweepGradient 0.3→0） */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: '50%',
            background: `conic-gradient(from 0deg, color-mix(in srgb, ${color} 30%, transparent), color-mix(in srgb, ${color} 0%, transparent) 90deg, transparent 90deg)`,
            animation: 'matchSpin 2s linear infinite',
          }}
        />
        {/* 中心图标 */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color,
          }}
        >
          {icon}
        </div>
      </div>
      {/* 状态文案槽（key 切换淡入；间距由调用方控制，本组件不承担外层布局） */}
      {caption != null && (
        <div
          key={captionKey != null ? String(captionKey) : undefined}
          style={{ animation: 'matchCaptionIn 300ms ease both', textAlign: 'center', width: '100%' }}
        >
          {caption}
        </div>
      )}
      {/* 单份动画定义（消除两页各自内联复制） */}
      <style>{`
        @keyframes matchPulse {
          0% { transform: scale(0.5); opacity: 0.4; }
          100% { transform: scale(1.0); opacity: 0; }
        }
        @keyframes matchSpin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes matchCaptionIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
      `}</style>
    </>
  );
}
