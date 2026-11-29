// Loy Showdown · 深度档事实层 kill_race 补齐端到端冒烟（ADR-071 §51 / ADR-070 K 段同源）
//
// battle_start → advisor_context(deep) → 断言 user_prompt 的【引擎事实层】段含：
//   ① legal_actions / static_damage_preview_vs_enemy_active（既有）
//   ② enemy_damage_preview_vs_my_active（新：K 段 [4..8] 对齐）
//   ③ kill_race 块（新：击杀回合/竞赛差/后备 htk，与 value_net K 段同源计算）
//
// 注：送 LLM 的载荷 = system_prompt + user_prompt（ADR-071 契约）；blocks 字段经
// serde_wasm_bindgen 序列化为 JS Map（JSON.stringify 显示 {}），不作断言面。
//
// 运行：node core/wasm/verify_deep_fact_layer.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');

const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'battle-core_bg.wasm'));
glue.initSync({ module: bytes });

// 非对称攻防：我方高攻（快杀）vs 敌方高防低攻（慢杀）→ kill_race_margin_turns < 0
// （margin = 我方击杀回合 − 敌方击杀回合，正 = 我先杀；负 = 敌先杀）。
const snap = {
  my: {
    pets: [{
      name: '快攻手', types: ['normal'], hp: 300, energy: 10, energy_cap: 10,
      attack: 200, magic_attack: 80, defense: 100, magic_defense: 100, speed: 110,
      skills: [
        { name: '重击', power: 90, type: 'normal', category: 'physical', priority: 0, energy_cost: 2 },
        { name: '蓄力', power: 0, type: 'normal', category: 'status', priority: 0, energy_cost: 0 },
      ],
    }],
  },
  enemy: {
    pets: [{
      name: '铁壳龟', types: ['normal'], hp: 300, energy: 10, energy_cap: 10,
      attack: 80, magic_attack: 80, defense: 150, magic_defense: 150, speed: 90,
      skills: [
        { name: '轻拍', power: 40, type: 'normal', category: 'physical', priority: 0, energy_cost: 2 },
        { name: '蓄力', power: 0, type: 'normal', category: 'status', priority: 0, energy_cost: 0 },
      ],
    }],
  },
};
glue.battle_start(JSON.stringify(snap), 'Free');

const doc = glue.advisor_context({
  enemy_config_source: 'seed_default',
  mode: 'deep',
  include_engine_prior: false,
});
const prompt = doc.user_prompt;

const assert = (cond, msg) => {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); }
  console.log(`PASS: ${msg}`);
};

const i = prompt.indexOf('【引擎事实层');
assert(i >= 0, '深度档 user_prompt 含【引擎事实层】段');
const fact = prompt.slice(i, i + 20000);

assert(fact.includes('"legal_actions"'), '合法动作集（既有）');
assert(fact.includes('"static_damage_preview_vs_enemy_active"'), '我方伤害预览（既有）');
assert(fact.includes('"enemy_damage_preview_vs_my_active"'), '敌方伤害预览（新增，K段[4..8]对齐）');
assert(fact.includes('"kill_race"'), 'kill_race 块（新增）');
for (const key of [
  'my_per_skill_damage_ratio', 'enemy_per_skill_damage_ratio',
  'my_hit_to_kill_turns', 'enemy_hit_to_kill_turns', 'kill_race_margin_turns',
  'my_backup_best_hit_to_kill_turns', 'enemy_backup_best_hit_to_kill_turns', 'backup_margin_turns',
]) {
  assert(fact.includes(`"${key}"`), `kill_race 字段 ${key}`);
}
// 语义：高攻快杀方 margin < 0（口径：margin = my_htk − enemy_htk）
const m = fact.match(/"kill_race_margin_turns":(-?\d+)/);
assert(m, 'kill_race_margin_turns 可解析');
assert(Number(m[1]) < 0, `高攻方应更快击杀（margin<0，实际 ${m[1]}）`);
console.log(`kill_race_margin_turns = ${m[1]}`);
