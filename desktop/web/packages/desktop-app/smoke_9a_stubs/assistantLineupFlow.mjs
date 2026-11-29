// 冒烟桩：assistantLineupFlow（区域空表 + 图片直返）
export async function loadCaptureRegions() {
  return [];
}
export function isMappedLineupRegion() {
  return false;
}
export function buildResultPayload() {
  return { state: 'result' };
}
export async function decodeImage() {
  return {};
}
export function buildCatalogNameIndex() {
  return new Map();
}
/** 冒烟无 wasm：名字比对键退化为去空白（与真实现「WASM 未就绪」分支同语义）。 */
export function catalogNameKey(name) {
  return name.trim();
}
// ADR-213：自动开局链路在冒烟里恒不命中（无真实识别/无真实截图）——桩成「未就绪 + 不交付」。
export const STARTER_PROBE_DEFAULTS = {
  deadlineMs: 0,
  firstDelayMs: 0,
  retryDelaysMs: [0],
  attemptTimeoutMs: 1,
  readyMyHits: 6,
};
export async function probeStarterLineupPanel() {
  return { json: null, myHits: 0, attempts: [], abortReason: null };
}
export async function deliverLineupPanelJson() {}
