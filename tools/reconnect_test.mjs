/**
 * 断线重连端到端实测（M1b-1：EvtOpponentDisconnected → 宽限内重连 → EvtReconnect）
 *
 * 场景：A/B 撮合 → WS 对战开始 → 推 1 回合 → A 断开连接（不关房间）→
 * B 应收 evt_opponent_disconnected（remaining_seconds=30）→ A 用同 room/player 重连 →
 * A 收 evt_reconnect + B 收 evt_opponent_reconnected → 双方再推 1 回合验证对战恢复。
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

function makeTeam(name) {
  const pet = (i, type) => ({
    id: `${name}_pet${i}`,
    name: `重连宠${i}`,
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

function wsConnect(token, roomId, playerId, name) {
  const url = `${BASE.replace('http', 'ws')}/ws?token=${encodeURIComponent(token)}&room_id=${roomId}&player_id=${playerId}`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    let waiters = [];
    ws.onopen = () => resolve(ws);
    ws.onerror = (e) => reject(new Error(`WS 连接失败: ${url}`));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (waiters.length) waiters.shift()(msg);
      else queue.push(msg);
    };
    ws.recv = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));
  });
}

/** 收发消息直到指定类型（途中自动应答暂停）；中间消息收集返回（不丢弃，供后续回合用）。 */
async function collectUntil(ws, type) {
  const collected = [];
  for (;;) {
    const m = await ws.recv();
    if (m.type === type) return { target: m, collected };
    if (m.type === 'evt_await_switch') ws.sendJson({ type: 'req_choose_switch_pet', target_pet_id: m.alive_pet_ids[0] });
    else if (m.type === 'evt_await_evolution_direction') ws.sendJson({ type: 'req_choose_evolution_direction', direction_index: 0 });
    else collected.push(m);
  }
}

/** 收发消息直到指定类型（途中自动应答暂停）。 */
async function until(ws, type) {
  const { target } = await collectUntil(ws, type);
  return target;
}

/** 走一个完整回合（等待双方 await_action → 提交技能 → 收 turn_result/battle_end）。 */
async function playTurn(wsA, wsB) {
  const [aa, ab] = await Promise.all([until(wsA, 'evt_await_action'), until(wsB, 'evt_await_action')]);
  if (aa.type === 'evt_battle_end' || ab.type === 'evt_battle_end') return false;
  wsA.sendJson({ type: 'req_choose_skill', skill_id: aa.legal_skill_choices[0].skill_id, use_resonance: false });
  wsB.sendJson({ type: 'req_choose_skill', skill_id: ab.legal_skill_choices[0].skill_id, use_resonance: false });
  const [t1] = await Promise.all([wsA.recv()]);
  return t1.type !== 'evt_battle_end';
}

async function main() {
  let wsA = null, wsB = null, wsA2 = null;
  try {
    const ua = `ra_${now}`, ub = `rb_${now}`;
    const regA = await registerUser(api, ua);
    const regB = await registerUser(api, ub);
    const tokenA = regA.access_token, tokenB = regB.access_token;
    console.log('1. 注册 A/B ✓');

    await api('/match/queue', { token: tokenA, body: { player_name: ua, team: makeTeam(ua), pack_family_id: 'com.loy', allow_ai: true } });
    const qB = await api('/match/queue', { token: tokenB, body: { player_name: ub, team: makeTeam(ub), pack_family_id: 'com.loy', allow_ai: true } });
    if (qB.status !== 'matched') throw new Error(`撮合失败: ${JSON.stringify(qB)}`);
    const roomId = qB.room_id, pidB = qB.player_id;
    const wA = await api('/match/queue/wait', { token: tokenA });
    const pidA = wA.player_id;
    console.log('2. 撮合成功 ✓ room=' + roomId);

    wsA = await wsConnect(tokenA, roomId, pidA, ua);
    wsB = await wsConnect(tokenB, roomId, pidB, ub);
    wsA.sendJson({ type: 'req_confirm_starter', starter_pet_id: `${ua}_pet0` });
    wsB.sendJson({ type: 'req_confirm_starter', starter_pet_id: `${ub}_pet0` });
    await Promise.all([until(wsA, 'evt_battle_start'), until(wsB, 'evt_battle_start')]);
    console.log('3. 对战开始 ✓');

    const turn1 = await playTurn(wsA, wsB);
    if (!turn1) throw new Error('首回合即结束');
    console.log('4. 推进 1 回合 ✓');

    // A 断开连接（模拟网络断开；不主动 close 房间）。
    wsA.close();
    wsA = null;
    console.log('5. A 断开连接 ✓');

    // B 应收 evt_opponent_disconnected（30s 宽限）；途中消息（如 B 的 await_action）收集保留。
    const { target: disc, collected: bc1 } = await collectUntil(wsB, 'evt_opponent_disconnected');
    if (disc.remaining_seconds !== 30) throw new Error(`宽限期异常: ${JSON.stringify(disc)}`);
    console.log('6. B 收到 evt_opponent_disconnected ✓ remaining=' + disc.remaining_seconds);

    // A 宽限内重连（同 room/player）。
    wsA2 = await wsConnect(tokenA, roomId, pidA, ua);
    const reconnect = await until(wsA2, 'evt_reconnect');
    console.log('7. A 重连收到 evt_reconnect ✓ turn=' + reconnect.state?.turn + ' pending=' + reconnect.pending_your_action);
    // B 应收 evt_opponent_reconnected（途中消息保留）。
    const { target: reconnected, collected: bc2 } = await collectUntil(wsB, 'evt_opponent_reconnected');
    console.log('8. B 收到 evt_opponent_reconnected ✓');

    // 重连后推进 1 回合：若重连时待本方行动（A 断线时轮到 A），用 evt_reconnect 携带的
    // legal_skill_choices 直接提交；B 的行动取断线期间收集的 await_action（或重发）。
    if (reconnect.pending_your_action) {
      const skillId = reconnect.legal_skill_choices?.[0]?.skill_id;
      if (!skillId) throw new Error('重连无合法技能');
      wsA2.sendJson({ type: 'req_choose_skill', skill_id: skillId, use_resonance: false });
      // B 的待行动消息：断线期间应已广播（在 bc1/bc2 中）。
      const bAwait = [...bc1, ...bc2].find((m) => m.type === 'evt_await_action');
      const bSkill = bAwait?.legal_skill_choices?.[0]?.skill_id;
      if (!bSkill) throw new Error('B 未收集到待行动消息');
      wsB.sendJson({ type: 'req_choose_skill', skill_id: bSkill, use_resonance: false });
      const [t] = await Promise.all([wsA2.recv()]);
      if (t.type === 'evt_battle_end') throw new Error('重连后立即结束（异常）');
    } else {
      const turn2 = await playTurn(wsA2, wsB);
      if (!turn2) throw new Error('重连后对局未能恢复');
    }
    console.log('9. 重连后对局恢复并推进 ✓');

    wsA2.close(); wsB.close();
    console.log('\n✅ 断线重连端到端实测通过（断开→宽限提示→重连 EvtReconnect→对局恢复）');
  } catch (e) {
    try { wsA?.close(); } catch { /* ignore */ }
    try { wsA2?.close(); } catch { /* ignore */ }
    try { wsB?.close(); } catch { /* ignore */ }
    throw e;
  }
}

main().catch((e) => {
  console.error('\n❌ 验证失败:', e.message);
  process.exit(1);
});
