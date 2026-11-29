/**
 * 撮合首发确认超时机制验证（M2c 补齐）
 *
 * 场景：A/B 撮合成功 → 仅 A 连 WS 并确认首发 → B 不连接 →
 * 等待 STARTER_CONFIRM_TIMEOUT_SECS（30s）→ A 应收到
 * evt_battle_end { winner_id=A, reason=opponent_timeout } → A 上报成功。
 */
import { registerUser } from './_reg.mjs';
const BASE = 'http://localhost:3000';
const now = Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, { method = 'POST', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status >= 400 && !data.error) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(data)}`);
  return data;
}

function makeTeam(name) {
  const pet = (i, type) => ({
    id: `${name}_pet${i}`,
    name: `超时宠${i}`,
    max_hp: 300,
    attack: 200,
    magic_attack: 150,
    defense: 120,
    magic_defense: 110,
    speed: 150,
    type1: type,
    skills: [{
      id: `s${i}`, name: `冲击${i}`, power: 60, type, category: 'physical',
      priority: 0, cost: 2, has_additional_effects: false, transmission: 0,
      has_burst: false, counter_type: 'none', is_combo: false, is_interrupt: false,
      is_charge_skill: false, is_swift: false, is_common: false,
    }],
  });
  return { name, pets: [pet(0, 'fire'), pet(1, 'water')], resonance_magic: null };
}

function wsConnect(token, roomId, playerId, onMessage) {
  const url = `${BASE.replace('http', 'ws')}/ws?token=${encodeURIComponent(token)}&room_id=${roomId}&player_id=${playerId}`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    let waiters = [];
    ws.onopen = () => resolve(ws);
    ws.onerror = (e) => reject(new Error(`WS 连接失败: ${url}`));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      onMessage?.(msg);
      if (waiters.length) waiters.shift()(msg);
      else queue.push(msg);
    };
    ws.recv = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));
  });
}

async function main() {
  const ua = `ta_${now}`, ub = `tb_${now}`;
  const regA = await registerUser(api, ua);
  const regB = await registerUser(api, ub);
  const tokenA = regA.access_token, tokenB = regB.access_token;
  console.log('1. 注册 A/B ✓');

  await api('/match/queue', { token: tokenA, body: { player_name: ua, team: makeTeam(ua), pack_family_id: 'com.loy', allow_ai: false } });
  const qB = await api('/match/queue', { token: tokenB, body: { player_name: ub, team: makeTeam(ub), pack_family_id: 'com.loy', allow_ai: false } });
  if (qB.status !== 'matched') throw new Error(`撮合失败: ${JSON.stringify(qB)}`);
  const roomId = qB.room_id, pidB = qB.player_id;
  const wA = await api('/match/queue/wait', { token: tokenA });
  const pidA = wA.player_id;
  console.log('2. 撮合成功 ✓ room=' + roomId);

  // 仅 A 连 WS 并确认首发；B 故意不连接。
  const wsA = await wsConnect(tokenA, roomId, pidA, () => undefined);
  wsA.sendJson({ type: 'req_confirm_starter', starter_pet_id: `${ua}_pet0` });
  console.log('3. A 连接并确认首发 ✓（B 不连接）');

  // 等待终局（超时 30s + 缓冲）
  const deadline = Date.now() + 45000;
  let end = null;
  while (Date.now() < deadline) {
    const m = await wsA.recv();
    if (m.type === 'evt_battle_end') { end = m; break; }
  }
  if (!end) throw new Error('45s 内未收到 evt_battle_end（超时机制未生效）');
  console.log(`4. A 收到 evt_battle_end ✓ winner=${end.winner_id} reason=${end.reason}`);

  const win = end.winner_id === pidA || end.winner_id === 'p0';
  if (!win || end.reason !== 'opponent_timeout') {
    throw new Error(`期望 A 判胜(opponent_timeout)，实际 winner=${end.winner_id} reason=${end.reason}`);
  }
  wsA.close();

  // A 上报（应落库判胜）
  const rep = await api('/match/report', { token: tokenA, body: { room_id: roomId } });
  console.log(`5. A 上报 ✓ is_idempotent=${rep.is_idempotent} match_id=${rep.match_id}`);
  console.log('\n✅ 撮合等待超时机制验证通过（30s 未双方确认 → 已确认方判胜弃权）');
}

main().catch((e) => {
  console.error('\n❌ 验证失败:', e.message);
  process.exit(1);
});
