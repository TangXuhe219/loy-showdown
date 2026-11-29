// @theme-fixed: 浮窗 HUD 固定深色视觉语境（压在游戏画面上，独立于应用主题；ADR-274 §3.3 overlay 组）
/**
 * 浮窗尺寸模式（ADR-101）：区分「自动量高」与「用户手动调整」两态。
 *
 * - `auto`：高度随内容收放（宽恒 384），内部分区保留高度上限——原设计形态。
 * - `manual`：用户拖边改过尺寸，自动量高已停用（Rust `SIZE_ARBITER` 裁决），
 *   内部分区上限放开（拉高就多看），内容超高走外层滚动。
 *
 * 为什么用 context 而非逐层传 props：分区上限消费点分散在 BattleCard /
 * SupervisionPanel / LineupPanel 三组件五处，context 一次提供、免 props 钻透。
 */
import { createContext, useContext } from 'react';

export type SizeMode = 'auto' | 'manual';

/** 默认 auto：与 Rust `SIZE_ARBITER` 初始态一致（建窗即自动量高）。 */
export const SizeModeContext = createContext<SizeMode>('auto');

/**
 * 分区高度上限随尺寸模式收放（ADR-101 D3「拉高就多看」）：
 * manual → `'none'`（分区随自然高度排布，拉大窗口真能看到更多）；
 * auto → 原上限（防面板失控、防量高链把窗口顶到屏高钳制）。
 */
export function useSectionCap(px: number): number | 'none' {
  return useContext(SizeModeContext) === 'manual' ? 'none' : px;
}
