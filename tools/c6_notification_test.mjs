/**
 * C6 通知/聊天 WS 推送验证
 *
 * 场景：B 常驻在线 WS（无 room）→ A 发私信给 B →
 * B 应收 EvtNewMessage（聊天实时）+ EvtNotification（未读计数=1）→
 * notifications 表落库（unread-count 接口确认）。
 */
import { registerUser } from './_reg.mjs';
const BASE = 'http://localhost:3000';
const now = Date.now().toString(36);

async function api(path, { method = 'POST', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status >= 400 && !data.error) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(data)}`);
  return data;
}

function onlineWs(token) {
  const url = `${BASE.replace('http', 'ws')}/ws?token=${encodeURIComponent(token)}`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => resolve(ws);
    ws.onerror = (e) => reject(new Error(`在线 WS 连接失败: ${url}`));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (ws._waiters?.length) ws._waiters.shift()(msg);
      else (ws._queue ??= []).push(msg);
    };
    ws.recv = () => {
      if (ws._queue?.length) return Promise.resolve(ws._queue.shift());
      return new Promise((r) => (ws._waiters ??= []).push(r));
    };
  });
}

async function main() {
  let wsB = null;
  try {
  const ua = `ca6a_${now}`, ub = `ca6b_${now}`;
  const regA = await registerUser(api, ua);
  const regB = await registerUser(api, ub);
  const idA = regA.account.id, idB = regB.account.id;
  console.log('1. 注册 A/B ✓');

  const wsB = await onlineWs(regB.access_token);
  console.log('2. B 常驻在线 WS ✓（无 room）');

  // A 发私信给 B
  const content = `你好，这是 C6 实时推送测试 ${now}`;
  const sent = await api('/messages/send', { token: regA.access_token, body: { receiver_id: idB, content } });
  console.log('3. A 发私信 ✓ message_id=' + sent.id);

  // B 应收 EvtNewMessage + EvtNotification
  let gotMsg = null;
  let gotNotif = null;
  for (let i = 0; i < 4; i++) {
    const m = await wsB.recv();
    if (m.type === 'evt_new_message') gotMsg = m;
    else if (m.type === 'evt_notification') gotNotif = m;
    if (gotMsg && gotNotif) break;
  }
  if (!gotMsg) throw new Error('B 未收到 EvtNewMessage');
  if (gotMsg.sender_id !== idA || gotMsg.content !== content) throw new Error(`EvtNewMessage 内容异常: ${JSON.stringify(gotMsg)}`);
  console.log(`4. B 收到 EvtNewMessage ✓ sender=${gotMsg.sender_name} content=${gotMsg.content.slice(0, 20)}...`);

  if (!gotNotif) throw new Error('B 未收到 EvtNotification');
  if (gotNotif.ntype !== 'message' || gotNotif.unread_count < 1) throw new Error(`EvtNotification 异常: ${JSON.stringify(gotNotif)}`);
  console.log(`5. B 收到 EvtNotification ✓ type=${gotNotif.ntype} unread=${gotNotif.unread_count}`);

  // 落库确认（私信通知 type='message' 不在互动 unread-count 四类内 → 直接查列表）
  const list = await api('/social/notifications?type=message', { method: 'GET', token: regB.access_token });
  const msgNotif = (Array.isArray(list) ? list.find((n) => n.type === 'message' && n.sender_name === ua) : null) ?? null;
  if (!msgNotif) throw new Error(`私信通知未落库: ${JSON.stringify(list)}`);
  console.log(`6. 通知落库 ✓ message 通知 sender=${msgNotif.sender_name}`);
  wsB.close();
  console.log('\n✅ C6 通知/聊天 WS 推送验证通过（EvtNewMessage + EvtNotification + 落库）');
  } catch (e) {
    try { wsB?.close(); } catch { /* 忽略 */ }
    throw e;
  }
}

main().catch((e) => {
  console.error('\n❌ 验证失败:', e.message);
  process.exit(1);
});
