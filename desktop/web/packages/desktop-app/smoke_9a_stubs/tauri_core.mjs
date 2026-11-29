// 冒烟桩：@tauri-apps/api/core（invoke 空响应；本冒烟不触 OCR 链）
// 2026-09-18：新增脚本化响应注入口 setInvokeHandler（默认不注入 ⇒ 仍返回 ''，既有冒烟零影响）。
// 用途：smoke_10b §3d 直测真实 sceneDetector 的 OCR 判据分支——`ocr_region` 只传 rect（无区域 id），
// 故注入方需自行按 rect 建键回放文本。
let handler = null;
export function setInvokeHandler(fn) {
  handler = fn;
}
export async function invoke(cmd, args) {
  return handler ? await handler(cmd, args) : '';
}
