// @web/api/coins 桩（smoke_10b 专属）。
// 背景（2026-09-21）：api 层经 api/client 长出 axios ⇒（form-data→combined-stream）动态
// require('util') 在 esbuild ESM 产物不可用；smoke 不测洛奕币扣减链，deductCoins 给
// no-op 桩（返回 not_logged_in 口径，消费方静默跳过），并登记调用供断言扩展。

export const calls = [];

export async function deductCoins(...args) {
  calls.push(args);
  return { ok: false, reason: 'not_logged_in' };
}
