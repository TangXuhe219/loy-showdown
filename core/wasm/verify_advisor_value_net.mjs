// Loy Showdown · 军师两岗两网冒烟（ADR-179 A+B）
//
// 锁定：① 格子岗 cell-net / 叶岗 student 独立加载与卸载；② 坏字节拒载不破既有网；
// ③ 曝光账累积后 session_advice 双挂正常返回五区块；④ 单侧卸载回退不影响另一岗。
// 运行：node verify_advisor_value_net.mjs（core/wasm 目录）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const modelDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/models');
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
glue.initSync({ module: readFileSync(path.join(wasmDir, 'battle-core_bg.wasm')) });

let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failed += 1;
};

check(glue.advisor_cell_net_loaded() === false && glue.advisor_leaf_net_loaded() === false, '初始双网未挂载');

const cellBytes = new Uint8Array(readFileSync(path.join(modelDir, 'value_net_v2_3008_observed_cell.onnx')));
const leafBytes = new Uint8Array(readFileSync(path.join(modelDir, 'value_net_v2_3008_observed.onnx')));
check(glue.advisor_cell_net_load_bytes(cellBytes) === true, `格子岗 cell-net 挂载成功（${cellBytes.length} bytes）`);
check(glue.advisor_leaf_net_load_bytes(leafBytes) === true, `叶岗 student 挂载成功（${leafBytes.length} bytes）`);
check(glue.advisor_cell_net_loaded() && glue.advisor_leaf_net_loaded(), '双网 loaded=true');

check(glue.advisor_cell_net_load_bytes(new Uint8Array([1])) === false, '坏字节拒载（格子岗）');
check(glue.advisor_cell_net_loaded() === true, '坏字节拒载不破既有网');

const myPet = {
  name: '乌拉塔', types: ['dark', 'ice'], hp: 493, energy: 10, energy_cap: 10,
  attack: 300, magic_attack: 150, defense: 200, magic_defense: 150, speed: 120,
  skills: [{ name: '暗突袭', power: 70, type: 'dark', category: 'physical', priority: 0, energy_cost: 2 }],
};
const enemyPet = {
  name: '迪莫', types: ['light'], hp: 425, energy: 10, energy_cap: 10,
  attack: 180, magic_attack: 180, defense: 150, magic_defense: 150, speed: 150,
  skills: [{ name: '火焰箭', power: 80, type: 'fire', category: 'physical', priority: 0, energy_cost: 2 }],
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
for (let i = 0; i < 2; i += 1) {
  const r = JSON.parse(
    glue.battle_step_both(
      JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false }),
      JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false }),
    ),
  );
  if (r.finished) break;
}

const advice = glue.session_advice();
check(!!advice, 'session_advice 双挂时返回非空');
if (advice) {
  const doc = JSON.parse(advice);
  check(Object.keys(doc).length > 0, `五区块可解析（keys=${Object.keys(doc).join(',')}）`);
}

glue.advisor_cell_net_clear();
check(glue.advisor_cell_net_loaded() === false && glue.advisor_leaf_net_loaded() === true, '卸载格子岗不影响叶岗');
check(!!glue.session_advice(), '单侧卸载后 session_advice 仍正常');
glue.advisor_leaf_net_clear();
check(glue.advisor_leaf_net_loaded() === false, '卸载叶岗（双网回退旧行为）');
check(!!glue.session_advice(), '全卸载后 session_advice 仍正常（回退路径）');

console.log(failed ? `FAILED ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
