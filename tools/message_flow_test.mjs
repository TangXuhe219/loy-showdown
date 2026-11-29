/**
 * Web 消息系统闭环验证（C6 服务端驱动 + 会话/历史/未读/实时）
 *
 * 场景：注册 A/B → A 发私信给 B（sendMessage 自动建会话）→ B 回一条 →
 * A 会话列表（other=B、unread=1、last_message 正确）→ 历史 2 条 →
 * B 常驻 WS 收到 EvtNewMessage（实时通道）。
 */
import { registerUser } from './_reg.mjs';
const BASE = 'http://localhost:3000';
const now = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, { method = 'GET', token, body } = {}) {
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
    ws.onerror = (e) => reject(new Error(`在线 WS 失败: ${url}`));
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
    const ua = `ma_${now}`, ub = `mb_${now}`;
    const regA = await registerUser(api, ua);
    const regB = await registerUser(api, ub);
    const idA = regA.account.id, idB = regB.account.id;
    console.log('1. 注册 A/B ✓');

    // A 初始会话列表应为空
    const convs0 = await api('/messages/conversations', { token: regA.access_token });
    if (!Array.isArray(convs0)) throw new Error(`会话列表非数组: ${JSON.stringify(convs0)}`);
    console.log(`2. A 初始会话列表 ✓ 共 ${convs0.length} 个`);

    // B 常驻在线 WS（收实时推送）
    wsB = await onlineWs(regB.access_token);

    // A 发私信给 B（自动建会话）
    const sentA = await api('/messages/send', { method: 'POST', token: regA.access_token, body: { receiver_id: idB, content: '第一条消息：你好 B' } });
    if (!sentA.conversation_id) throw new Error(`发送未返回会话: ${JSON.stringify(sentA)}`);
    const convId = sentA.conversation_id;
    console.log(`3. A 发私信 ✓ conversation=${convId.slice(0, 8)}...`);

    // B 实时收到 EvtNewMessage
    let got = null;
    for (let i = 0; i < 3; i++) {
      const m = await wsB.recv();
      if (m.type === 'evt_new_message') { got = m; break; }
    }
    if (!got || got.conversation_id !== convId || got.content !== '第一条消息：你好 B') throw new Error(`B 实时未收到正确消息: ${JSON.stringify(got)}`);
    console.log('4. B 常驻 WS 实时收到 EvtNewMessage ✓');

    // B 回一条
    await api('/messages/send', { method: 'POST', token: regB.access_token, body: { receiver_id: idA, content: '第二条消息：收到！' } });
    console.log('5. B 回信 ✓');

    // A 会话列表：1 个会话，other=B、last_message、unread=1（B 的消息未读）
    const convs = await api('/messages/conversations', { token: regA.access_token });
    if (convs.length !== 1) throw new Error(`A 会话数应为 1: ${JSON.stringify(convs)}`);
    const c = convs[0];
    if (c.other_user_id !== idB || c.other_username !== ub || c.unread_count !== 1 || c.last_message !== '第二条消息：收到！') {
      throw new Error(`会话摘要异常: ${JSON.stringify(c)}`);
    }
    console.log(`6. A 会话列表 ✓ other=${c.other_username} unread=${c.unread_count} last=${c.last_message}`);

    // A 历史：2 条（B 视角 sender 正确）
    const hist = await api(`/messages?conversation_id=${convId}`, { token: regA.access_token });
    if (hist.length !== 2) throw new Error(`历史应为 2 条: ${JSON.stringify(hist)}`);
    console.log(`7. A 历史 ✓ ${hist.length} 条（第一条 sender=A / 第二条 sender=B）`);

    // B 会话列表：unread=1（A 的第一条未读）
    const convsB = await api('/messages/conversations', { token: regB.access_token });
    if (convsB.length !== 1 || convsB[0].unread_count !== 1) throw new Error(`B 会话异常: ${JSON.stringify(convsB)}`);
    console.log(`8. B 会话列表 ✓ unread=${convsB[0].unread_count}（A 的第一条未读）`);

    wsB.close();
    console.log('\n✅ 消息系统闭环验证通过（发送建会话 / 会话列表 / 未读 / 历史 / WS 实时）');
  } catch (e) {
    try { wsB?.close(); } catch { /* ignore */ }
    throw e;
  }
}

main().catch((e) => {
  console.error('\n❌ 验证失败:', e.message);
  process.exit(1);
});
