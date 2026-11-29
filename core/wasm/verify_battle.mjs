// Loy Showdown · battle-core WASM 会话端到端验证脚本（Node）
//
// 用途：加载 wasm-bindgen web target 产物，调用 battle_start → battle_step_both 走整回合，
//       验证 battle-core 引擎会话（状态快照 JSON / 动作 JSON / 胜负 / 日志）在 WASM 边界可用。
//
// 运行：node verify_battle.mjs（需在 core/wasm 目录下，产物在 web-app public/wasm/）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');

// 1. 加载 WASM（initSync 同步实例化，Node 环境无 fetch）
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'battle-core_bg.wasm'));
glue.initSync({ module: bytes });

// 2. 构造简化战斗快照（双方各 1 只精灵、各 1 个攻击技能）
const snap = {
  my: {
    pets: [
      {
        name: '小火龙',
        types: ['fire'],
        hp: 300,
        energy: 10,
        energy_cap: 10,
        attack: 200,
        magic_attack: 150,
        defense: 120,
        magic_defense: 110,
        speed: 180,
        skills: [
          { name: '火花', power: 60, type: 'fire', category: 'physical', priority: 0, energy_cost: 2 },
        ],
      },
    ],
  },
  enemy: {
    pets: [
      {
        name: '水箭龟',
        types: ['water'],
        hp: 320,
        energy: 10,
        energy_cap: 10,
        attack: 160,
        magic_attack: 180,
        defense: 140,
        magic_defense: 130,
        speed: 150,
        skills: [
          { name: '水炮', power: 65, type: 'water', category: 'magical', priority: 0, energy_cost: 2 },
        ],
      },
    ],
  },
};
const snapJson = JSON.stringify(snap);

// 3. battle_start → 初始状态
const init = glue.battle_start(snapJson, 'Standard');
const initState = JSON.parse(init);
console.log('=== battle_start ===');
console.log('turn:', initState.turn, '| winner:', initState.winner, '| finished:', initState.finished);
console.log('side0:', initState.sides[0].player_name, '| current:', initState.sides[0].pets[initState.sides[0].current_idx].name);
console.log('side1:', initState.sides[1].player_name, '| current:', initState.sides[1].pets[initState.sides[1].current_idx].name);

// 4. battle_step_both：双方都用技能 0
const res = glue.battle_step_both(
  JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false }),
  JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false }),
);
const state = JSON.parse(res);
console.log('\n=== battle_step_both ===');
console.log('turn:', state.turn, '| finished:', state.finished, '| winner:', state.winner);
console.log('log 条数:', state.log.length);
if (state.log.length > 0) console.log('log[0]:', state.log[0]);

// 5. battle_end
const ended = glue.battle_end();
console.log('\n=== battle_end ===', ended);

// 6. search_best_action（AI 军师）
const ai = glue.search_best_action(snapJson, 1, 'Free');
console.log('search_best_action:', ai);

// 7. 断言
const assert = (cond, msg) => {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); }
  console.log(`PASS: ${msg}`);
};

assert(initState.turn === 1, '初始 turn = 1');
assert(initState.sides.length === 2, '双方阵营存在');
assert(initState.sides[0].pets.length === 1 && initState.sides[1].pets.length === 1, '双方各 1 只精灵');
assert(state.finished === true && state.winner !== null, '一回合分胜负（火克草/水克火的克制结算）');
assert(state.log.length > 0, '有回合日志');
assert(ended === true, 'battle_end 返回 true');
assert(ai === null || JSON.parse(ai).type !== undefined, 'AI 返回合法动作 JSON');

console.log('\n✅ battle-core WASM 会话验证全部通过');
