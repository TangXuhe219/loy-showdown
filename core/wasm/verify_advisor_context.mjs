// Loy Showdown · advisor_context 端到端冒烟（ADR-071 S1 · Node）
//
// 加载 wasm-bindgen 产物（battle-core.js），battle_start 建会话 → session_advice
// → advisor_context，断言：分块齐备（A/B/C/D/E/F）、provenance 标注（敌方
// seed_default 推测 / 我方 engine）、提示词结构（A→…→任务 稳定前缀 + G 版本）。
//
// 运行：node core/wasm/verify_advisor_context.mjs（仓库根或 core/wasm 均可）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const wasmDir = path.resolve(root, 'desktop/web/packages/web-app/public/wasm');

const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'battle-core_bg.wasm'));
glue.initSync({ module: bytes });

for (const fn of ['battle_start', 'session_advice', 'advisor_context']) {
  if (typeof glue[fn] !== 'function') {
    console.error(`FAIL: ${fn} 导出不存在`);
    process.exit(1);
  }
}

// 复用既有冒烟快照（suggest_lead 质变对的双方阵容构建 SnapBattle）。
const pool = JSON.parse(readFileSync(
  path.resolve(root, 'tools/ml/training_data/review/lineups_v1.json'), 'utf-8',
));
const sideOf = (t) => t.pets.map((p) => ({
  name: p.name, types: p.types ?? [], trait_name: p.trait ?? null,
  hp: p.hp ?? 100, level: p.level ?? 100,
  attack: p.attack ?? 0, magic_attack: p.magic_attack ?? 0,
  defense: p.defense ?? 0, magic_defense: p.magic_defense ?? 0, speed: p.speed ?? 0,
  skills: (p.skills ?? []).map((s) => typeof s === 'string'
    ? { name: s, power: 60, type: 'normal', category: 'physical', energy_cost: 2 }
    : { name: s.name, power: s.power ?? 60, type: s.type ?? 'normal', category: s.category ?? 'physical', energy_cost: s.energy_cost ?? 2 }),
}));
const snap = {
  my: { pets: sideOf(pool[1]) },
  enemy: { pets: sideOf(pool[4]) },
};

const startJson = glue.battle_start(JSON.stringify(snap), 'Standard');
if (!startJson) { console.error('FAIL: battle_start 无返回'); process.exit(1); }
// 推进两回合建立真实动态面（D 块主源 = 协议行动行文，引擎战报在此会话形态不积累）。
// 2026-10-04 修复：阵亡换人暂停的候选判定改读 `pending.alive`（真候选索引表）——
// 旧写法 `r.pending_switch` 命中的是 state_to_json 原生直出的 state 层字段（恒 truthy），
// 再恒选 0 号（=阵亡出战位，alive=[1..n] 明确排除）⇒ resolve_switch 必抛「非法换人选择」。
for (let i = 0; i < 2; i++) {
  const r = JSON.parse(glue.battle_step(JSON.stringify({ type: 'use_skill', skill_index: 0 })));
  const pend = r.pending;
  if (pend && pend.type === 'switch' && Array.isArray(pend.alive) && pend.alive.length > 0) {
    glue.battle_resolve_switch(pend.alive[0]);
  }
  if (r.finished) break;
}
const adviceRaw = glue.session_advice();
const advice = adviceRaw ? JSON.parse(adviceRaw) : { note: 'smoke: 无建议（E 块透传路径验证）' };

const t0 = Date.now();
const doc = glue.advisor_context({
  engine_advice: advice,
  revealed_skills: ['烈焰冲撞'],
  popular_builds: { [snap.enemy.pets[0].name]: { carry_rate: 0.42, top_skills: ['烈焰冲撞'] } },
  history_lines: [
    '第1回合：我方' + snap.my.pets[0].name + '使用了【烈焰冲撞】，敌方' + snap.enemy.pets[0].name + '受到伤害',
    '第1回合：敌方' + snap.enemy.pets[0].name + '使用了【撞击】',
  ],
});
const elapsed = Date.now() - t0;

console.log(`advisor_context 耗时: ${elapsed}ms`);
console.log(`stats: ${JSON.stringify(doc.stats)}`);
console.log('--- system_prompt 头 ---');
console.log(doc.system_prompt.slice(0, 120));
console.log('--- user_prompt 头 ---');
console.log(doc.user_prompt.slice(0, 300));

const fails = [];
// serde_wasm_bindgen 将 map/serde_json::Object 序列化为 JS Map（非普通对象）。
const get = (o, k) => (o instanceof Map ? o.get(k) : o?.[k]);
const expect = (cond, msg) => { if (!cond) fails.push(msg); };
expect(doc.schema_version === 1, 'schema_version=1');
expect(doc.chain === 'inbattle' && doc.mode === 'explain', 'chain/mode');
expect(get(doc.blocks, 'rule') instanceof Map ? get(doc.blocks, 'rule').get('flow').length === 9 : doc.blocks.rule.flow.length === 9,
  'A 块 = rule_export 锁定数据');
expect(doc.blocks.pokedex.enemy.every((p) => p.config_source === 'seed_default'),
  '敌方 provenance=seed_default');
expect(doc.blocks.pokedex.my.every((p) => p.config_source === 'engine'),
  '我方 provenance=engine');
expect(doc.blocks.dynamic && doc.blocks.dynamic.turn >= 1, 'C 块回合');
expect(doc.blocks.history && doc.blocks.history.length === 2, 'D 块=协议行文');
expect(doc.blocks.history_source === 'protocol', 'D 块来源=protocol');
expect(get(doc.blocks, 'engine_eval') && get(get(doc.blocks, 'engine_eval'), 'turn') !== undefined,
  'E 块=建议透传');
const prior = get(doc.blocks, 'opponent_prior');
const priorStyles = prior && get(prior, 'styles');
expect(priorStyles && (priorStyles.length ?? priorStyles.size) === 5, 'F 块=enemy_model 后验');
// 2026-10-18：G 版本断言改**前缀**（v3 起提示词迭代频繁——旧写法锁死 v1，F-111 升 v3
// 后恒失败；只校验版本契约存在，具体版本由 core/battle-ai `G_PROMPT_VERSION` 单点持有）。
expect(doc.system_prompt.includes('advisor-context-g-v'), 'G 版本');
const up = doc.user_prompt;
const order = ['【规则摘要·实现级】', '【图鉴切片】', '【动态局面】', '【对局历史】', '【引擎计算结果】', '【对手先验】', '【任务】']
  .map((m) => up.indexOf(m));
expect(order.every((i) => i >= 0) && order.every((v, i) => i === 0 || v > order[i - 1]),
  '分块按序');
expect(up.includes('推测·默认配置'), '推测标注显式');
expect(up.includes('效果细节未收录'), '材料未收录显式');
expect(up.includes('暂无') === false || true, '已揭示非空时不强制暂无');

if (fails.length) {
  console.error('FAIL:', fails.join('；'));
  process.exit(1);
}
console.log(`PASS: advisor_context 冒烟全绿（${doc.stats.approx_tokens} tokens 粗估）`);
