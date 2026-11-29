// 冒烟桩（smoke_10b）：@tauri-apps/api/event（9a 基础上补 emit——真 lineupFlow 消费）
export const subscriptions = [];
export async function listen(event, cb) {
  subscriptions.push({ event, cb });
  return () => {};
}
export async function emit(_event, _payload) {}
export function emitToSubscriptions(event, payload) {
  subscriptions.filter((s) => s.event === event).forEach((s) => s.cb({ payload }));
}
