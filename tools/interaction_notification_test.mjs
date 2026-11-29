/**
 * 互动通知落库验证（C6：follow / like / reply）
 *
 * 场景：注册 A/B/C → C 关注 A、C 给 A 的阵容点赞、C 评论 A 的阵容 →
 * A 的 unread-count（follow=1/like=1/reply=1）→ list 通知 sender_name 正确 →
 * A 常驻在线 WS 实时收到 3 条 EvtNotification。
 */
import { registerUser } from './_reg.mjs';
const BASE = 'http://localhost:3000';
const now = Date.now().toString(36);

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
  let wsA = null;
  try {
    const ua = `na_${now}`, ub = `nb_${now}`, uc = `nc_${now}`;
    const regA = await registerUser(api, ua);
    const regC = await registerUser(api, uc);
    const idA = regA.account.id, idC = regC.account.id;
    console.log('1. 注册 A/C ✓');

    // A 常驻在线 WS（收实时通知）
    wsA = await onlineWs(regA.access_token);
    console.log('2. A 常驻在线 WS ✓');

    // A 创建阵容（C 互动目标）
    const lineup = await api('/social/lineups', {
      method: 'POST', token: regA.access_token,
      body: { title: `通知测试队_${now}`, description: '测试', team_snapshot_json: '{}', resonance_magic_name: null, coverage_json: null, tags: [] },
    });
    const lineupId = lineup.id;
    console.log('3. A 创建阵容 ✓ id=' + lineupId.slice(0, 8) + '...');

    // C 关注 A → A 收 follow 通知
    await api('/social/follow', { method: 'POST', token: regC.access_token, body: { following_id: idA } });
    // C 点赞 A 阵容 → A 收 like 通知
    await api(`/social/lineups/${lineupId}/like`, { method: 'POST', token: regC.access_token });
    // C 评论 A 阵容 → A 收 reply 通知
    await api(`/social/lineups/${lineupId}/comments`, { method: 'POST', token: regC.access_token, body: { content: '这套阵容真不错！', parent_id: null } });
    console.log('4. C 关注/点赞/评论 A ✓');

    // A 的 unread-count（对象契约）
    const unread = await api('/social/notifications/unread-count', { token: regA.access_token });
    if (unread.follow < 1 || unread.like < 1 || unread.reply < 1) {
      throw new Error(`unread-count 异常: ${JSON.stringify(unread)}`);
    }
    console.log(`5. A 未读计数 ✓ total=${unread.total} follow=${unread.follow} like=${unread.like} reply=${unread.reply}`);

    // list 通知：sender_name 正确
    const notifs = await api('/social/notifications', { token: regA.access_token });
    if (notifs.length < 3) throw new Error(`通知数不足: ${JSON.stringify(notifs)}`);
    const hasSenderName = notifs.every((n) => n.sender_name === uc);
    const types = notifs.map((n) => n.type).sort().join(',');
    if (!hasSenderName || types !== 'follow,like,reply') throw new Error(`通知列表异常: ${JSON.stringify(notifs)}`);
    const replyNotif = notifs.find((n) => n.type === 'reply');
    if (replyNotif.content_preview !== '这套阵容真不错！') throw new Error(`评论预览异常: ${JSON.stringify(replyNotif)}`);
    console.log(`6. 通知列表 ✓ types=${types} sender=${notifs[0].sender_name} 评论预览=${replyNotif.content_preview}`);

    // A 实时 WS 收 3 条 EvtNotification
    const gotTypes = [];
    for (let i = 0; i < 6 && gotTypes.length < 3; i++) {
      const m = await wsA.recv();
      if (m.type === 'evt_notification') gotTypes.push(m.ntype);
    }
    const gotSorted = [...gotTypes].sort().join(',');
    if (gotSorted !== 'follow,like,reply') throw new Error(`WS 实时通知异常: ${JSON.stringify(gotTypes)}`);
    console.log(`7. A 实时收到 EvtNotification ✓ ${gotSorted}`);

    // 按类型标记已读 → unread 归零
    await api('/social/notifications/read-all', { method: 'POST', token: regA.access_token });
    const unread2 = await api('/social/notifications/unread-count', { token: regA.access_token });
    if (unread2.total !== 0) throw new Error(`已读后未归零: ${JSON.stringify(unread2)}`);
    console.log('8. 全部已读 ✓ unread.total=0');

    wsA.close();
    console.log('\n✅ 互动通知落库验证通过（follow/like/reply 落库 + unread 对象契约 + WS 实时 + 已读）');
  } catch (e) {
    try { wsA?.close(); } catch { /* ignore */ }
    throw e;
  }
}

main().catch((e) => {
  console.error('\n❌ 验证失败:', e.message);
  process.exit(1);
});
