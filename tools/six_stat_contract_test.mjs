// Loy Showdown · 跨设备在线匹配实测 + TeamSpec 六维契约运行时验证（2026-09-10）
//
// 背景：Web 端曾把「已展开的实战六维」当种族值上报，而服务端 convert.rs::effective_stats
// 会把 PetSpec 六维**再展开一次**（满个体 balanced_max + 性格），导致 Web 一方对局六维被
// 双重叠加。修复方向：客户端只上报基础种族值（对齐 Android OnlineTeamSpecBuilder /
// Flutter 参考端 battle_state_mapper）。
//
// 本脚本用两个**独立客户端**（两套账号 + 两条 HTTP/WS 连接，等价「两台设备」）跑真实服务端：
//   1. 注册 A / B → 各自入队 → 服务端撮合（真人对局，非 AI 回退）
//   2. 双方 WS 绑定 → 首发确认 → evt_battle_start
//   3. 断言入场六维：
//      - A 队（修复后口径：上报种族值）→ 服务端展开**一次** = f(race)
//      - B 队（修复前口径：上报已展开值）→ 服务端展开两次 = f(f(race))，明显偏大（旧 bug 复现）
//   4. 双方出招 → evt_turn_result（证明对局真实推进）→ A 投降结束 → 结算上报落库
//
// 运行：node six_stat_contract_test.mjs（需 battle-server 已启动，默认 http://localhost:8080）
// 环境：BASE_URL 覆盖服务端地址。
//
// ✅ 符合 L1-018（数值规则单一真相源：展开只在引擎侧发生一次）

import { registerUser } from './_reg.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = Date.now().toString(36);

async function api(path, { method = 'POST', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status >= 400 && !data.error) {
    throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(data)}`);
  }
  return data;
}

function wsConnect(token, roomId, playerId) {
  const url = `${BASE.replace('http', 'ws')}/ws?token=${encodeURIComponent(token)}&room_id=${roomId}&player_id=${playerId}`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    const waiters = [];
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error(`WS 连接失败: ${url}`));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (waiters.length) waiters.shift()(msg);
      else queue.push(msg);
    };
    ws.recv = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));
  });
}

async function recvType(ws, type, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (Date.now() > deadline) throw new Error(`等待 ${type} 超时`);
    const m = await ws.recv();
    if (m.type === type) return m;
  }
}

/** 基础种族值（服务端 PetSpec 六维语义：种族值，非实战值） */
const RACE = { hp: 120, attack: 100, magic_attack: 95, defense: 90, magic_defense: 88, speed: 105 };

/**
 * 复刻引擎展开公式（damage_core::calculate_pet_stats，满个体 60 + 中性性格 + Normal 取整）。
 * HP：round(1.7*base + 60*0.85 + 70) + 100；其余：round(1.1*base + 60*0.55 + 10) + 50。
 */
function expand(s) {
  const r = Math.round;
  return {
    hp: r(1.7 * s.hp + 51 + 70) + 100,
    attack: r(1.1 * s.attack + 33 + 10) + 50,
    magic_attack: r(1.1 * s.magic_attack + 33 + 10) + 50,
    defense: r(1.1 * s.defense + 33 + 10) + 50,
    magic_defense: r(1.1 * s.magic_defense + 33 + 10) + 50,
    speed: r(1.1 * s.speed + 33 + 10) + 50,
  };
}

/** 单只精灵载荷（stats = 上报的六维，语义由调用方决定：种族值 / 已展开值） */
function pet(id, name, stats, type) {
  return {
    id,
    name,
    max_hp: stats.hp,
    attack: stats.attack,
    magic_attack: stats.magic_attack,
    defense: stats.defense,
    magic_defense: stats.magic_defense,
    speed: stats.speed,
    type1: type,
    skills: [
      {
        id: `${id}_s0`,
        name: '冲击',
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
  };
}

const PASSED = [];
const FAILED = [];
function check(name, cond, detail = '') {
  if (cond) {
    PASSED.push(name);
    console.log(`  ✅ ${name}`);
  } else {
    FAILED.push(name);
    console.log(`  ❌ ${name}  ${detail}`);
  }
}

/** 从 WS 状态里取某玩家某只精灵的入场六维 */
function statsOf(state, playerId, petId) {
  const side = state.sides.find((s) => s.player_id === playerId);
  const p = side?.pets.find((x) => x.id === petId);
  if (!p) throw new Error(`WS 状态缺少精灵 ${petId}（player=${playerId}）`);
  return {
    hp: p.max_hp,
    attack: p.attack,
    magic_attack: p.magic_attack,
    defense: p.defense,
    magic_defense: p.magic_defense,
    speed: p.speed,
  };
}

function eq(a, b) {
  return ['hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed'].every((k) => a[k] === b[k]);
}

async function main() {
  const ua = `sixa_${now}`;
  const ub = `sixb_${now}`;
  const regA = await registerUser(api, ua);
  const regB = await registerUser(api, ub);
  const tokenA = regA.access_token;
  const tokenB = regB.access_token;
  console.log(`1. 注册两台「设备」账号 ✓ ${ua} / ${ub}`);

  // A 队：修复后 Web 口径（上报种族值）
  // B 队：修复前 Web 口径（上报已展开值，用于复现双重叠加）
  const expanded = expand(RACE);
  const teamA = { name: ua, pets: [pet(`${ua}_p0`, '契约宠A', RACE, 'fire')], resonance_magic: null };
  const teamB = { name: ub, pets: [pet(`${ub}_p0`, '契约宠B', expanded, 'water')], resonance_magic: null };
  console.log(`2. 载荷构造 ✓ 种族值=${JSON.stringify(RACE)} / 已展开值=${JSON.stringify(expanded)}`);

  const qA = await api('/match/queue', {
    token: tokenA,
    body: { player_name: ua, team: teamA, pack_family_id: 'com.loy', allow_ai: true, ai_only: false },
  });
  const qB = await api('/match/queue', {
    token: tokenB,
    body: { player_name: ub, team: teamB, pack_family_id: 'com.loy', allow_ai: true, ai_only: false },
  });
  check('3. 两个独立客户端撮合为真人房间（非 ai_fallback）', qA.status === 'queued' && qB.status === 'matched' && !!qB.room_id, JSON.stringify({ qA: qA.status, qB: qB.status }));
  const roomId = qB.room_id;
  const pidB = qB.player_id;
  const wA = await api('/match/queue/wait', { token: tokenA });
  const pidA = wA.player_id;
  check('4. A 侧 wait 取到同一房间', wA.status === 'matched' && wA.room_id === roomId, JSON.stringify(wA));

  const wsA = await wsConnect(tokenA, roomId, pidA);
  const wsB = await wsConnect(tokenB, roomId, pidB);
  wsA.sendJson({ type: 'req_confirm_starter', starter_pet_id: `${ua}_p0` });
  wsB.sendJson({ type: 'req_confirm_starter', starter_pet_id: `${ub}_p0` });
  const startA = await recvType(wsA, 'evt_battle_start');
  await recvType(wsB, 'evt_battle_start');
  check('5. 双方 WS 绑定 + 首发确认 → evt_battle_start', !!startA.state, '');

  const gotA = statsOf(startA.state, pidA, `${ua}_p0`);
  const gotB = statsOf(startA.state, pidB, `${ub}_p0`);
  const expectA = expand(RACE);
  const expectB = expand(expanded);
  console.log(`   入场六维观测：A(修复后)=${JSON.stringify(gotA)}`);
  console.log(`                 B(修复前)=${JSON.stringify(gotB)}`);
  check('6. 修复后口径：种族值入场 = 服务端展开一次 f(race)', eq(gotA, expectA), `期望 ${JSON.stringify(expectA)}`);
  check('7. 修复前口径：已展开值入场 = 展开两次 f(f(race))（复现双重叠加）', eq(gotB, expectB), `期望 ${JSON.stringify(expectB)}`);
  check('8. 双重叠加确实放大六维（B 侧 HP 严格大于 A 侧）', gotB.hp > gotA.hp && gotB.attack > gotA.attack, `A.hp=${gotA.hp} vs B.hp=${gotB.hp}`);

  // 9. 对局真实推进一回合 → 结束 → 上报（证明链路完整可用）
  const a1 = await recvType(wsA, 'evt_await_action');
  const b1 = await recvType(wsB, 'evt_await_action');
  const isA = a1.legal_skill_choices?.[0]?.skill_id;
  const isB = b1.legal_skill_choices?.[0]?.skill_id;
  check('9. 双方收到 evt_await_action（可出招）', !!isA && !!isB, `${isA} / ${isB}`);
  wsA.sendJson({ type: 'req_choose_skill', skill_id: isA, use_resonance: false });
  wsB.sendJson({ type: 'req_choose_skill', skill_id: isB, use_resonance: false });
  const t1 = await recvType(wsA, 'evt_turn_result');
  await recvType(wsB, 'evt_turn_result');
  check('10. 回合结算成功（evt_turn_result）', t1.turn >= 1, JSON.stringify(t1).slice(0, 200));

  wsA.sendJson({ type: 'req_forfeit' });
  const end = await recvType(wsA, 'evt_battle_end');
  check('11. 对局正常结束（evt_battle_end 含真实 winner_id）', !!end.winner_id, JSON.stringify(end).slice(0, 200));
  wsA.close();
  wsB.close();
  await sleep(500);

  const report = await api('/match/report', { token: tokenA, body: { room_id: roomId } });
  check('12. 对局落库（POST /match/report，零信任 + 幂等）', report.is_idempotent === false, JSON.stringify(report));

  console.log(`\n结果：通过 ${PASSED.length} 项，失败 ${FAILED.length} 项`);
  if (FAILED.length) {
    console.error('❌ 失败项：' + FAILED.join(' / '));
    process.exit(1);
  }
  console.log('✅ 跨设备在线匹配实测 + 六维契约验证全部通过');
}

main().catch((e) => {
  console.error('\n❌ 实测失败:', e.message);
  process.exit(1);
});
