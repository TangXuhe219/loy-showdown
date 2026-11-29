// Loy Showdown · 回合准备/传动时序回归（F-145）
//
// 背景：引擎 1.8 技能传动属于**回合开始**。旧集成只在回合收束后 step 内跑 pre-action
// ⇒ 传动结果要等该回合结束才上屏（实机「械斗传动永远慢一回合」）。本脚本锁定：
//   ① battle_prepare_turn 在回合开始即完成传动（首回合/入场回合同拍）；
//   ② 重复 prepare 幂等（不二次传动）；
//   ③ prepare 后 battle_step_both 跳过 pre-action（不二次传动）。
//
// 运行：node verify_turn_prepare.mjs（core/wasm 目录，产物在 web-app public/wasm/）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
glue.initSync({ module: readFileSync(path.join(wasmDir, 'battle-core_bg.wasm')) });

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
    { name: '滚雪球', power: 55, type: 'ice', category: 'physical', priority: 0, energy_cost: 3 },
    { name: '聚能', power: 0, type: 'normal', category: 'status', priority: 0, energy_cost: 0 },
    // 械斗：传动 1，放在末位 ⇒ 回合开始时应传动到 1 号位（用户口径）
    { name: '械斗', power: 45, type: 'machine', category: 'physical', priority: 0, energy_cost: 1, transmission: 1 },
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

let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failed += 1;
};
const order = () => {
  const board = JSON.parse(glue.battle_skill_board('my', 0) ?? '{}');
  return (board.skills ?? []).map((s) => s.name);
};

check(order()[0] !== '械斗', `起始号位未传动（首格=${order()[0]}）`);

const prep1 = JSON.parse(glue.battle_prepare_turn());
check(prep1.turn === 1, '准备后 turn 仍为 1（pre-action 不推进回合）');
check(order()[0] === '械斗', `prepare 后械斗已在 1 号位（首格=${order()[0]}）`);
const orderAfterPrep = order().join('|');

const prep2 = JSON.parse(glue.battle_prepare_turn());
check(order().join('|') === orderAfterPrep, '重复 prepare 幂等（不二次传动）');
check(prep2.turn === prep1.turn, '重复 prepare 不改回合号');

const stepped = JSON.parse(
  glue.battle_step_both(
    JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false }),
    JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false }),
  ),
);
check(stepped.turn === 2, 'step_both 推进到回合 2');
check(order().join('|') === orderAfterPrep, 'step_both 跳过 pre-action（号位不被二次传动）');

const prep3 = JSON.parse(glue.battle_prepare_turn());
check(prep3.turn === 2, '回合 2 准备完成');
check(order()[0] !== '械斗' && order()[1] === '械斗', `回合 2 传动滚动一次（号位=${order().join('>')}）`);

glue.battle_end();
if (failed > 0) {
  console.error(`\n❌ 回合准备/传动时序回归失败 ${failed} 项`);
  process.exit(1);
}
console.log('\n✅ 回合准备/传动时序回归全部通过');
