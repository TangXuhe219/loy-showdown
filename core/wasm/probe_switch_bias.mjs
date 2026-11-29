// 诊断探针：军师「倾向换人」归因（ADR-179 A+B 复验）
//
// 四条件对照（多宠局面：半血在场+健康后备）：
//   ① OFF（旧行为：格子=rollout，叶=随机 rollout）
//   ② cell-only（A 治：格子岗 cell-net）
//   ④ both（A+B 合疗，最终形态）
//   ③ leaf-only（B 治：叶岗 student）
// 看换人动作的 action_win_rates / mixed_strategy 权重与推荐排序。
// 运行：node probe_switch_bias.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const modelDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/models');
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
glue.initSync({ module: readFileSync(path.join(wasmDir, 'battle-core_bg.wasm')) });

const pet = (name, types, hp, skills) => ({
  name, types, hp, energy: 10, energy_cap: 10,
  attack: 200, magic_attack: 200, defense: 180, magic_defense: 180, speed: 150,
  skills: skills.map((s) => ({ power: 70, category: 'physical', priority: 0, energy_cost: 2, ...s })),
});

function startBattle() {
  glue.battle_start(
    JSON.stringify({
      my: {
        pets: [
          pet('我方在场', ['dark'], 260, [{ name: '暗突袭', type: 'dark' }, { name: '聚能', type: 'normal', power: 0, category: 'status', energy_cost: 0 }]),
          pet('我方后备', ['ice'], 480, [{ name: '冰霜新星', type: 'ice' }]),
        ],
        current_idx: 0,
      },
      enemy: {
        pets: [
          pet('敌方在场', ['light'], 250, [{ name: '圣光箭', type: 'light' }, { name: '蓄力', type: 'normal', power: 0, category: 'status', energy_cost: 0 }]),
          pet('敌方后备', ['water'], 470, [{ name: '水之波动', type: 'water' }]),
        ],
        current_idx: 0,
      },
      my_current_idx: 0,
      enemy_current_idx: 0,
      home_side_idx: 0,
    }),
    'Free',
  );
}

function snapshotAdvice(tag) {
  const raw = glue.session_advice();
  if (!raw) {
    console.log(`[${tag}] session_advice = null`);
    return;
  }
  const d = JSON.parse(raw);
  const rec = d.my_recommendation ?? {};
  const mix = rec.mixed_strategy ?? {};
  const win = rec.action_win_rates ?? {};
  const findSwitch = (obj) => Object.entries(obj).find(([k]) => k.startsWith('switch_pet') || k.startsWith('换人'));
  const sw = findSwitch(win);
  const sm = findSwitch(mix);
  console.log(`[${tag}] 推荐=${rec.action_id} win=${(rec.win_rate ?? 0).toFixed(3)} | 换人估值=${sw ? sw[1].toFixed(3) : '—'} 换人mix=${sm ? sm[1].toFixed(3) : '—'} | 备选=${(rec.alternatives ?? []).map((a) => `${a.name}:${(a.win_rate ?? 0).toFixed(2)}`).join(' ')}`);
}

const cellBytes = new Uint8Array(readFileSync(path.join(modelDir, 'value_net_v2_3008_observed_cell.onnx')));
const leafBytes = new Uint8Array(readFileSync(path.join(modelDir, 'value_net_v2_3008_observed.onnx')));

startBattle();
glue.advisor_cell_net_clear();
glue.advisor_leaf_net_clear();
snapshotAdvice('①OFF');
glue.advisor_cell_net_load_bytes(cellBytes);
snapshotAdvice('②cell-only');
glue.advisor_leaf_net_load_bytes(leafBytes);
snapshotAdvice('④both');
glue.advisor_cell_net_clear();
snapshotAdvice('③leaf-only');
console.log('（期望：②消换人估值虚高；③消推荐面随机 rollout artifact；④=A+B 合成）');
