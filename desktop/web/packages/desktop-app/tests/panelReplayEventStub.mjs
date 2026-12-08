/**
 * ADR-345 面板真值回放 · Tauri event 桩。
 *
 * protocolTruthFeed 在 ensure 时动态 `import('@tauri-apps/api/event')` 注册
 * `loy:protocol:new-game` 监听——回放里由断言器在每局开始时手动触发这些 handler
 * （等价于 live 的新局事件，驱动 feed 内部会话边界复位）。
 *
 * 时序测试用的两个可选开关（默认都不设，行为同以前）：
 * - `globalThis.__PANEL_REPLAY_LISTEN_GATES = { [事件名]: () => Promise }`：登记该事件的监听之前先等这道闸
 *   （模拟真实的监听注册是异步 IPC，让「登记完成」的时刻可控）；
 * - `globalThis.__PANEL_REPLAY_EMIT_NOW = (event, payload) => void`：emit 不进收集队列，当场交给它
 *   （模拟真实的事件在发出时就送达当时已登记的监听）。
 */
export async function listen(event, handler) {
  // 监听表在调用时就定下来（真实环境里一次 listen 只属于发起它的那个窗口）
  const map = (globalThis.__PANEL_REPLAY_LISTENERS ??= new Map());
  const gate = globalThis.__PANEL_REPLAY_LISTEN_GATES?.[event];
  if (typeof gate === 'function') await gate();
  const arr = map.get(event) ?? [];
  arr.push(handler);
  map.set(event, arr);
  return () => {
    map.set(event, (map.get(event) || []).filter((h) => h !== handler));
  };
}

export async function emit(event, payload) {
  const now = globalThis.__PANEL_REPLAY_EMIT_NOW;
  if (typeof now === 'function') {
    now(event, payload);
    return;
  }
  /* 回放不发事件。需要断言「发出了什么」的用例可以设 globalThis.__PANEL_REPLAY_EMITS = [] 收集。 */
  const sink = globalThis.__PANEL_REPLAY_EMITS;
  if (Array.isArray(sink)) sink.push({ event, payload });
}
