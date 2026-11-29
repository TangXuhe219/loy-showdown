/**
 * M3 挑战系统全链路验证（Web 端常驻在线 WS + 挑战浮层契约）
 *
 * 场景：B/C 建立常驻在线 WS（无 room）→ A 入队（allow_ai=true）触发挑战广播 →
 * B/C 应收 EvtMatchChallenge → B 应战配对成功（room + p1 + opponent_name）→
 * C 晚到应战 → challenge_taken（墓碑）→ A/B 双方 WS 连接打完整局 → 上报。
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
    name: `挑战宠${i}`,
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

/** 常驻在线 WS（无 room，仅收挑战广播） */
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
    ws.recvChallenge = () => {
      if (ws._queue?.length) return Promise.resolve(ws._queue.shift());
      return new Promise((r) => (ws._waiters ??= []).push(r));
    };
  });
}

/** 对局 WS（自动打完整局） */
function battleWs(token, roomId, playerId, name) {
  const url = `${BASE.replace('http', 'ws')}/ws?token=${encodeURIComponent(token)}&room_id=${roomId}&player_id=${playerId}`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    let waiters = [];
    ws.onopen = () => resolve(ws);
    ws.onerror = (e) => reject(new Error(`对局 WS 失败: ${url}`));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (waiters.length) waiters.shift()(msg);
      else queue.push(msg);
    };
    ws.recv = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));
  });
}

async function playMatch(ws, name, slot) {
  // 首发确认
  ws.sendJson({ type: 'req_confirm_starter', starter_pet_id: `${name}_pet0` });
  const recvUntil = async (type) => {
    let m = await ws.recv();
    while (m.type !== type) m = await ws.recv();
    return m;
  };
  const start = await recvUntil('evt_battle_start');
  // 我方首发由 state.sides[slot].pets[0] 决定（已发送同队 pet0）
  let pending = await ws.recv();
  while (pending.type === 'evt_opponent_confirmed') pending = await ws.recv();
  const toAction = async (msg) => {
    let m = msg;
    for (;;) {
      if (m.type === 'evt_await_action' || m.type === 'evt_battle_end') return m;
      if (m.type === 'evt_await_switch') ws.sendJson({ type: 'req_choose_switch_pet', target_pet_id: m.alive_pet_ids[0] });
      else if (m.type === 'evt_await_evolution_direction') ws.sendJson({ type: 'req_choose_evolution_direction', direction_index: 0 });
      m = await ws.recv();
    }
  };
  let guard = 0;
  while (guard < 20) {
    guard++;
    const a = await toAction(pending);
    pending = a;
    if (a.type === 'evt_battle_end') return;
    const skillId = a.legal_skill_choices?.[0]?.skill_id;
    if (!skillId) break;
    ws.sendJson({ type: 'req_choose_skill', skill_id: skillId, use_resonance: false });
    pending = await ws.recv();
  }
}

async function main() {
  const ua = `ca_${now}`, ub = `cb_${now}`, uc = `cc2_${now}`;
  const regA = await registerUser(api, ua);
  const regB = await registerUser(api, ub);
  const regC = await registerUser(api, uc);
  console.log('1. 注册 A/B/C ✓');

  // B/C 常驻在线（无 room → 注册 ONLINE_USERS，可收挑战广播）
  const wsB = await onlineWs(regB.access_token);
  const wsC = await onlineWs(regC.access_token);
  console.log('2. B/C 常驻在线 WS 已建立（无 room）✓');

  // A 入队（allow_ai=true → 触发挑战广播）
  const qA = await api('/match/queue', { token: regA.access_token, body: { player_name: ua, team: makeTeam(ua), pack_family_id: 'com.loy', allow_ai: true, ai_only: false } });
  if (qA.status !== 'queued') throw new Error(`A 入队失败: ${JSON.stringify(qA)}`);
  console.log('3. A 入队 ✓ queued（触发挑战广播）');

  // B/C 应收 EvtMatchChallenge
  const [chB, chC] = await Promise.all([wsB.recvChallenge(), wsC.recvChallenge()]);
  const challengeId = chB.challenge_id;
  if (chB.type !== 'evt_match_challenge' || chC.type !== 'evt_match_challenge' || chB.challenge_id !== chC.challenge_id) {
    throw new Error(`挑战广播异常: ${JSON.stringify(chB)} / ${JSON.stringify(chC)}`);
  }
  if (!(chB.expires_in_seconds > 0 && chB.expires_in_seconds <= 15)) throw new Error(`倒计时异常: ${chB.expires_in_seconds}`);
  console.log(`4. B/C 收到挑战广播 ✓ id=${challengeId} 倒计时=${chB.expires_in_seconds}s`);

  // B 应战 → 配对成功（player_id = 真实账号 id，Srv-P0-2 对齐）
  const accB = await api('/match/challenge/accept', { token: regB.access_token, body: { challenge_id: challengeId, player_name: ub, team: makeTeam(ub), pack_family_id: 'com.loy', pack_version: '' } });
  if (accB.status !== 'matched' || !accB.room_id || !accB.player_id || accB.opponent_name !== ua) {
    throw new Error(`B 应战失败: ${JSON.stringify(accB)}`);
  }
  console.log(`5. B 应战成功 ✓ room=${accB.room_id} player=${accB.player_id} 对手=${accB.opponent_name}`);

  // C 晚到应战 → challenge_taken（墓碑）
  const accC = await api('/match/challenge/accept', { token: regC.access_token, body: { challenge_id: challengeId, player_name: uc, team: makeTeam(uc), pack_family_id: 'com.loy', pack_version: '' } });
  if (accC.status !== 'error' || accC.error !== 'challenge_taken') {
    throw new Error(`C 应战应被墓碑拦截: ${JSON.stringify(accC)}`);
  }
  console.log('6. C 晚到应战 → challenge_taken ✓（先到先得墓碑生效）');

  // A 的 wait 获知配对
  const wA = await api('/match/queue/wait', { token: regA.access_token });
  if (wA.status !== 'matched' || wA.room_id !== accB.room_id) throw new Error(`A wait 异常: ${JSON.stringify(wA)}`);
  const pidA = wA.player_id;
  console.log(`7. A wait 获知配对 ✓ pid=${pidA}`);

  // A/B 双方对局 WS → 打完整局
  const bA = await battleWs(regA.access_token, accB.room_id, pidA, ua);
  const bB = await battleWs(regB.access_token, accB.room_id, accB.player_id, ub);
  await Promise.all([playMatch(bA, ua, 0), playMatch(bB, ub, 1)]);
  console.log('8. A/B 对局完成 ✓');
  bA.close(); bB.close(); wsB.close(); wsC.close();

  // 上报
  const rep = await api('/match/report', { token: regB.access_token, body: { room_id: accB.room_id } });
  if (rep.is_idempotent !== false) throw new Error(`上报失败: ${JSON.stringify(rep)}`);
  console.log(`9. 上报 ✓ match_id=${rep.match_id}`);
  console.log('\n✅ M3 挑战全链路验证通过（广播→应战配对→墓碑去重→对局→上报）');
}

main().catch((e) => {
  console.error('\n❌ 验证失败:', e.message);
  process.exit(1);
});
