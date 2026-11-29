// eventTracker 桩（smoke_9a/10b 共用；@web/service/eventTracker 别名重定向）。
// 背景（2026-09-21）：ADR-049 头像批后 eventTracker 的依赖链长出 axios →（form-data→combined-stream）
// 动态 require('util')，esbuild ESM 产物无法承载，smoke 运行即崩。smoke 不测埋点链，
// 全导出给 no-op 桩（trackEvent 为 bundle 内唯一实际消费面，其余防未来新增 import 再次炸包）。

export const events = [];
export function trackEvent(...args) {
  events.push(args);
}
export function trackPageView() {}
export function trackError() {}
export function trackSearchNoResult() {}
export function touchSession() {}
export async function processEventQueue() {}
export function startAutoPoll() {}
export function stopAutoPoll() {}
export function initTracker() {}
export async function onConsentChanged() {}
