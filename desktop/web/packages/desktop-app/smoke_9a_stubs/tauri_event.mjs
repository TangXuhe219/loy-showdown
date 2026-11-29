// 冒烟桩：@tauri-apps/api/event（listen 记录订阅、返回退订）
export const subscriptions = [];
export async function listen(event, cb) {
  subscriptions.push({ event, cb });
  return () => {};
}
export function emitToSubscriptions(event, payload) {
  subscriptions.filter((s) => s.event === event).forEach((s) => s.cb({ payload }));
}
