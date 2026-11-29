/**
 * M2c 联调辅助：AI 对手驱动（后台常驻）
 *
 * 用途：浏览器端人工操作账号 A 在线匹配时，本脚本扮演账号 B——
 * 持续尝试注册新账号并入队；一旦与 A 撮合成功，自动走完首发确认 +
 * 回合推进（自动应答暂停）直到 battle_end，再上报对局。
 *
 * 用法：node tools/online_battle_ai_opponent.mjs [BASE_URL=3000 默认]
 * 轮询间隔 3s，撮合超时 180s 后自动退队重试（不占队列）。
 */
const BASE = process.argv[2] ? `http://${process.argv[2]}` : 'http://localhost:3000';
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
    name: `测试宠${i}`,
    max_hp: 300,
    attack: 200,
    magic_attack: 150,
    defense: 120,
    magic_defense: 110,
    speed: 150,
    type1: type,
    skills: [
      {
        id: `s${i}`,
        name: `冲击${i}`,
        power: 60,
        type,
        category: 'physical',
        priority: 0,
        cost: 2,
        has_additional_effects: false,
        transmission: 0,
        has_burst: false,
        counter_type: 'none',
        is_combo: false,
        is_interrupt: false,
        is_charge_skill: false,
        is_swift: false,
        is_common: false,
      },
    ],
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

async function playMatch(token, roomId, playerId, name) {
  const ws = await wsConnect(token, roomId, playerId, () => undefined);
  const recvUntil = async (type) => {
    let m = await ws.recv();
    while (m.type !== type) m = await ws.recv();
    return m;
  };
  const maybeConfirmed = async () => {
    let m = await ws.recv();
    while (m.type === 'evt_opponent_confirmed') m = await ws.recv();
    return m;
  };
  // 首发确认（第一只）
  ws.sendJson({ type: 'req_confirm_starter', starter_pet_id: `${name}_pet0` });
  const start = await recvUntil('evt_battle_start');
  const starter = start.state.sides[1].pets[0].id; // 我方为 p1
  ws.sendJson({ type: 'req_confirm_starter', starter_pet_id: starter });
  let pending = await maybeConfirmed();
  if (pending.type !== 'evt_await_action' && pending.type !== 'evt_battle_end') {
    throw new Error(`B 首发后异常: ${pending.type}`);
  }
  // 回合推进（自动应答暂停）
  const toAction = async (msg) => {
    let m = msg;
    for (;;) {
      if (m.type === 'evt_await_action' || m.type === 'evt_battle_end') return m;
      if (m.type === 'evt_await_switch') {
        ws.sendJson({ type: 'req_choose_switch_pet', target_pet_id: m.alive_pet_ids[0] });
      } else if (m.type === 'evt_await_evolution_direction') {
        ws.sendJson({ type: 'req_choose_evolution_direction', direction_index: 0 });
      }
      m = await ws.recv();
    }
  };
  let guard = 0;
  while (guard < 20) {
    guard++;
    const a = await toAction(pending);
    pending = a;
    if (a.type === 'evt_battle_end') break;
    const skillId = a.legal_skill_choices?.[0]?.skill_id;
    if (!skillId) {
      ws.sendJson({ type: 'req_forfeit' });
      break;
    }
    ws.sendJson({ type: 'req_choose_skill', skill_id: skillId, use_resonance: false });
    pending = await ws.recv();
  }
  ws.close();
}

async function main() {
  const name = `b_${now}`;
  for (let round = 0; round < 40; round++) {
    try {
      // 注册（M7 契约：先发码取 dev_code + ADR-027 privacy_consent；已存在则登录）
      let token;
      try {
        const email = `${name}@t.com`;
        const c = await api('/auth/email/send-register-code', { body: { email } });
        const reg = await api('/auth/register', {
          body: { username: name, email, password: 'secret123', email_code: c.dev_code, privacy_consent: true },
        });
        token = reg.access_token;
      } catch {
        const login = await api('/auth/login', { body: { username: name, password: 'secret123' } });
        token = login.access_token;
      }
      // 入队 → 撮合
      const q = await api('/match/queue', { token, body: { player_name: name, team: makeTeam(name), pack_family_id: 'com.loy', allow_ai: true, ai_only: false } });
      if (q.status === 'matched' && q.room_id && q.player_id) {
        console.log(`[ai-opponent] 撮合成功 room=${q.room_id}，开始自动对战`);
        await playMatch(token, q.room_id, q.player_id, name);
        // 上报（幂等）
        const rep = await api('/match/report', { token, body: { room_id: q.room_id } });
        console.log(`[ai-opponent] 上报完成 is_idempotent=${rep.is_idempotent}`);
        return;
      }
      // queued：等 3s 未撮合 → 退队重试（A 可能不在排队）
      await sleep(3000);
      await api('/match/queue/leave', { token }).catch(() => undefined);
      await sleep(2000);
    } catch (e) {
      console.error(`[ai-opponent] round=${round} ${e.message}`);
      await sleep(3000);
    }
  }
  console.log('[ai-opponent] 未撮合到对局，结束（请确认 A 端已排队）');
}

main();
