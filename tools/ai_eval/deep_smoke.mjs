// 深度参与档（deep）实测：本地 wasm 组装 G/材料 → 已部署服务端 → 真实模型 → deep 校验。
//
// 用途：回答「深度档现在能不能用」——统计 accepted/fallback、是否被编造闸撤回、端到端延迟。
// 依赖：本地 `desktop/web/packages/web-app/public/wasm` 产物；服务端已部署；管理员账号 + BYOK 档案。
//
// 运行（凭据只走环境变量，不落盘）：
//   LOY_ADMIN_PASS=*** LOY_DEEP_PROFILE=<档案id> \
//     node tools/ai_eval/deep_smoke.mjs
// 可选：LOY_BASE（默认 https://admin.loyshowdown.com）、LOY_ADMIN_USER（默认 admin）、
//       LOY_DEEP_PAIRS（默认 "1,4;2,5;3,6"）。
//
// 注意：该脚本走公网 HTTPS；若被 WAF 拦（403），改用服务器本机回环执行同理请求。
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const wasmDir = path.join(root, 'desktop/web/packages/web-app/public/wasm');
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
glue.initSync({ module: readFileSync(path.join(wasmDir, 'battle-core_bg.wasm')) });

const BASE = process.env.LOY_BASE || 'https://admin.loyshowdown.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PROFILE = process.env.LOY_DEEP_PROFILE || '';
const USER = process.env.LOY_ADMIN_USER || 'admin';
const PASS = process.env.LOY_ADMIN_PASS || '';
if (!PROFILE || !PASS) {
  console.error('缺少 LOY_DEEP_PROFILE / LOY_ADMIN_PASS（凭据只走环境变量）');
  process.exit(2);
}

async function login() {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  if (!r.ok) throw new Error('login HTTP ' + r.status);
  return (await r.json()).access_token;
}

function parseSse(text) {
  let answer = '', meta = {}, errors = [];
  let ev = null, data = [];
  const dispatch = (e, d) => {
    try {
      const o = JSON.parse(d);
      if (e === 'delta') answer += o.text || '';
      else if (e === 'error') errors.push(o.message || d);
      else if (e === 'meta') meta = o;
    } catch { /* ignore */ }
  };
  for (const line of text.split(/\r?\n/)) {
    if (!line) { if (data.length) dispatch(ev, data.join('\n')); ev = null; data = []; continue; }
    if (line.startsWith('event:')) ev = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trim());
  }
  if (data.length) dispatch(ev, data.join('\n'));
  return { answer, meta, errors };
}

async function ask(token, doc) {
  const body = {
    question: doc.system_prompt,
    style: 'advisor',
    model_profile_id: PROFILE,
    history_limit: 0,
    ephemeral: true,
    context: {
      kind: 'advisor_explain',
      blocks: [{ title: '战局上下文（规则/双方精灵/局面/历史，引擎真值）', body: doc.user_prompt }],
    },
  };
  const r = await fetch(BASE + '/api/ai/assistant/ask', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      'User-Agent': UA,
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error('ask HTTP ' + r.status + ' ' + (await r.text()).slice(0, 160));
  return parseSse(await r.text());
}

const pool = JSON.parse(readFileSync(path.join(root, 'tools/ml/training_data/review/lineups_v1.json'), 'utf8'));
const sideOf = (t) => t.pets.map((p) => ({
  name: p.name, types: p.types ?? [], trait_name: p.trait ?? null,
  hp: p.hp ?? 100, level: p.level ?? 100,
  attack: p.attack ?? 0, magic_attack: p.magic_attack ?? 0,
  defense: p.defense ?? 0, magic_defense: p.magic_defense ?? 0, speed: p.speed ?? 0,
  skills: (p.skills ?? []).map((s) => typeof s === 'string'
    ? { name: s, power: 60, type: 'normal', category: 'physical', energy_cost: 2 }
    : { name: s.name, power: s.power ?? 60, type: s.type ?? 'normal', category: s.category ?? 'physical', energy_cost: s.energy_cost ?? 2 }),
}));

const pairs = (process.env.LOY_DEEP_PAIRS || '1,4;2,5;3,6')
  .split(';')
  .map((s) => s.split(',').map((x) => Number(x.trim())));

const token = await login();
const rows = [];
for (const [i, j] of pairs) {
  const snap = { my: { pets: sideOf(pool[i]) }, enemy: { pets: sideOf(pool[j]) } };
  if (!glue.battle_start(JSON.stringify(snap), 'Standard')) { rows.push({ pair: [i, j], error: 'battle_start failed' }); continue; }
  for (let k = 0; k < 2; k++) {
    const r = JSON.parse(glue.battle_step(JSON.stringify({ type: 'use_skill', skill_index: 0 })));
    if (r.pending && r.pending.type === 'switch' && r.pending.alive && r.pending.alive.length) glue.battle_resolve_switch(r.pending.alive[0]);
    if (r.finished) break;
  }
  const advice = JSON.parse(glue.session_advice() || '{}');
  const doc = glue.advisor_context({
    mode: 'deep', enemy_config_source: 'seed_default', include_engine_prior: true,
    engine_advice: advice, revealed_skills: [], popular_builds: {}, history_lines: [],
  });
  const t0 = Date.now();
  const res = await ask(token, doc);
  const latency = Date.now() - t0;
  let verdict;
  try { verdict = glue.deep_decision_validate(res.answer, advice.action_id || null, 'seed_default'); }
  catch (e) { verdict = { status: 'ERROR', error: String(e) }; }
  const v = verdict instanceof Map ? Object.fromEntries(verdict) : verdict;
  rows.push({
    pair: [i, j], g_version: doc.g_prompt_version, engine_pick: advice.action_id,
    status: v.status, final_action: v.final_action,
    llm_pick: v.record?.llm_pick ?? null,
    fallback_reason: v.record?.fallback_reason ?? null,
    gate_error: res.errors[0] || null,
    latency_ms: latency, answer_len: res.answer.length,
  });
}
console.log(JSON.stringify(rows, null, 1));
const ok = rows.filter((r) => r.status === 'Accepted' || r.status === 'accepted').length;
const gate = rows.filter((r) => r.gate_error).length;
const lat = rows.map((r) => r.latency_ms).filter((x) => typeof x === 'number');
console.error(`\n汇总：accepted ${ok}/${rows.length} · 闸撤回 ${gate} · 延迟 ${Math.min(...lat)}–${Math.max(...lat)}ms`);
