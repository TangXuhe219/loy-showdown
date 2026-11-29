/**
 * ADR-345 面板真值回放 · Tauri event 桩。
 *
 * protocolTruthFeed 在 ensure 时动态 `import('@tauri-apps/api/event')` 注册
 * `loy:protocol:new-game` 监听——回放里由断言器在每局开始时手动触发这些 handler
 * （等价于 live 的新局事件，驱动 feed 内部会话边界复位）。
 */
export async function listen(event, handler) {
  const map = (globalThis.__PANEL_REPLAY_LISTENERS ??= new Map());
  const arr = map.get(event) ?? [];
  arr.push(handler);
  map.set(event, arr);
  return () => {
    map.set(event, (map.get(event) || []).filter((h) => h !== handler));
  };
}

export async function emit() {
  /* 回放不发事件 */
}
