/**
 * 沉浸会话标记（2026-10-14 用户拍板：评价时保证沉浸环境）
 *
 * 长交互弹窗（连续刷卡 / 每日评价）挂载时 begin、卸载时 end（支持嵌套计数）；
 * 消费方 = WebUpdateBanner——沉浸期间不显示「新版本可用」提示（已显示的也隐藏），
 * 会话结束（immersive-end 事件）后恢复显示。全局唯一干扰源（版本探针提示）
 * 经此收口；WS 挑战 toast 等不在本口径内（评价弹窗遮罩已盖底层层级）。
 * ✅ 符合 L1-016（变化点隔离）、F12（无状态计数 + 事件广播）
 */

let depth = 0;

export const IMMERSIVE_BEGIN_EVENT = 'loy:immersive-begin';
export const IMMERSIVE_END_EVENT = 'loy:immersive-end';

/** 进入沉浸会话（评价弹窗挂载时调用；支持嵌套）。 */
export function beginImmersiveSession(): void {
  depth += 1;
  window.dispatchEvent(new Event(IMMERSIVE_BEGIN_EVENT));
}

/** 退出沉浸会话（弹窗卸载时调用；计数归零派发 immersive-end）。 */
export function endImmersiveSession(): void {
  depth = Math.max(0, depth - 1);
  window.dispatchEvent(new Event(depth === 0 ? IMMERSIVE_END_EVENT : IMMERSIVE_BEGIN_EVENT));
}

/** 当前是否有沉浸会话进行中。 */
export function isImmersiveActive(): boolean {
  return depth > 0;
}
