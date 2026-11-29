// Loy Showdown · 对手价值网字节加载冒烟（ADR-179 Windows/wasm 接入）
//
// 锁定：① 字节加载挂载成功（3008 维守卫）；② 坏字节拒载且不影响既有网；
// ③ 带网 battle_step（对手 side1 决策挂网叶评估）正常返回；④ 卸载回退。
// 运行：node verify_opponent_value_net.mjs（core/wasm 目录，产物在 web-app public/wasm/ + public/models/）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const modelPath = path.resolve(
  __dirname,
  '../../desktop/web/packages/web-app/public/models/value_net_v2_3008.onnx',
);
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
glue.initSync({ module: readFileSync(path.join(wasmDir, 'battle-core_bg.wasm')) });

let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failed += 1;
};

check(glue.opponent_value_net_loaded() === false, '初始未挂载');

const bytes = new Uint8Array(readFileSync(modelPath));
check(glue.opponent_value_net_load_bytes(bytes) === true, `字节加载挂载成功（${bytes.length} bytes）`);
check(glue.opponent_value_net_loaded() === true, '挂载后 loaded=true');

check(glue.opponent_value_net_load_bytes(new Uint8Array([1, 2, 3])) === false, '坏字节拒载（维度/解析守卫）');
check(glue.opponent_value_net_loaded() === true, '坏字节拒载不影响既有网');

// 最小对局夹具（同 verify_turn_prepare.mjs 口径）：带网跑一步，对手 side1 决策挂网叶评估。
const myPet = {
  name: '乌拉塔',
  types: ['dark', 'ice'],
  hp: 493,
  energy: 10,
  energy_cap: 10,
  attack: 300,
  magic_attack: 150,
  defense: 200,
  magic_defense: 150,
  speed: 120,
  skills: [
    { name: '暗突袭', power: 70, type: 'dark', category: 'physical', priority: 0, energy_cost: 2 },
  ],
};
const enemyPet = {
  name: '迪莫',
  types: ['light'],
  hp: 425,
  energy: 10,
  energy_cap: 10,
  attack: 180,
  magic_attack: 180,
  defense: 150,
  magic_defense: 150,
  speed: 150,
  skills: [
    { name: '火焰箭', power: 80, type: 'fire', category: 'physical', priority: 0, energy_cost: 2 },
  ],
};
glue.battle_start(
  JSON.stringify({
    my: { pets: [myPet], current_idx: 0 },
    enemy: { pets: [enemyPet], current_idx: 0 },
    my_current_idx: 0,
    enemy_current_idx: 0,
    home_side_idx: 0,
  }),
  'Free',
);
const stepped = JSON.parse(
  glue.battle_step(JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false })),
);
check(!!stepped && typeof stepped.turn === 'number', `battle_step（对手挂网）正常返回 turn=${stepped?.turn}`);
check(glue.opponent_value_net_loaded() === true, '对局后网仍挂载');

check(glue.opponent_value_net_clear() === true, '卸载成功');
check(glue.opponent_value_net_loaded() === false, '卸载后 loaded=false（AI 回退纯 rollout）');

console.log(failed ? `FAILED ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
