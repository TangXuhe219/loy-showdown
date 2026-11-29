/**
 * ADR-345 面板真值回放 · Tauri invoke 桩（node --test 环境无壳）。
 *
 * 真实答案由断言器（tests/panelTruthReplay.test.ts）按 tick 注入：
 * `globalThis.__PANEL_REPLAY_INVOKE(cmd, args)` —— 来自 Rust 回放器（panel_replay.rs）
 * 的 tick 答案快照（同一批 #[tauri::command] 函数的返回值），不走网络/不走壳。
 */
export async function invoke(cmd, args) {
  const impl = globalThis.__PANEL_REPLAY_INVOKE;
  if (typeof impl === 'function') return impl(cmd, args);
  throw new Error(`panel-replay: invoke(${cmd}) 在回放上下文之外被调用`);
}

export async function transformCallback() {
  return 0;
}

export async function convertFileSrc(p) {
  return p;
}
