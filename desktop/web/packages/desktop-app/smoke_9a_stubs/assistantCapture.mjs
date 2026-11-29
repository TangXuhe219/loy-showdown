// 冒烟桩：assistantCapture（可编程 captureTargetWindow）
export const EV_ASSISTANT_CAPTURE = 'loy:assistant:capture';
export const EV_ASSISTANT_AUTO_QUERY = 'loy:assistant:auto-state-query';
export const captureCalls = [];
let captureBehavior = async () => {
  throw new Error('capture unavailable');
};
export function setCaptureBehavior(fn) {
  captureBehavior = fn;
}
export async function captureTargetWindow(processName) {
  captureCalls.push(processName);
  return captureBehavior();
}
/** 桩漂移补齐（2026-10-13 簇段基批核查发现）：区域小图直采导入（返回空区域=兜底链短路）。 */
export async function captureWindowRegions() {
  return { width: 1920, height: 1200, regions: [] };
}
export function getTargetProcessName() {
  return 'stub-process';
}
export function isTauri() {
  return true;
}
export function diagLog(_scope, _message) {}

/** 存量桩漂移补齐（ADR-083 批核查发现）：autoPoller 新增导入的常量，与真实模块同值。 */
export const EV_OVERLAY_BATTLE_HIDE = 'loy:overlay:battle-hide';
/** 桩漂移补齐（F-84 2026-10-16 批核查发现）：autoPoller 新增导入——浮窗就绪回推运行态。 */
export const EV_OVERLAY_READY = 'loy:overlay:ready';
/** 桩漂移补齐（ADR-084 视觉脉冲批 / ADR-086 首发读取批）：autoPoller 新增导入。 */
export const EV_VISION_KICK = 'loy:assistant:vision-kick';
export function readStarterInspectScope() {
  return 'all';
}
