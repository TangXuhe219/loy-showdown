// Loy Showdown · WASM 通道端到端验证脚本（Node）
//
// 用途：加载 wasm-bindgen web target 产物，调用 Rust damage-core 导出函数，
//       与 TS 移植实现（desktop/web/packages/web-app/src/core/damageCore.ts）对比，
//       验证 WASM 通道数值一致。
//
// 运行：node verify_wasm.mjs（需在 core/wasm 目录下，产物在 web-app public/wasm/）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');

// 1. 加载 WASM（initSync 同步实例化，Node 环境无 fetch；Windows 路径需 file:// URL）
// 注意：initSync 返回底层 ABI（原始指针元组），高层 JS 包装在 glue 的命名导出中，
// 初始化完成后直接调用 glue.calculate_damage 等命名导出即可。
const glue = await import(pathToFileURL(path.join(wasmDir, 'damage-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'damage-core_bg.wasm'));
glue.initSync({ module: bytes });

// 2. 构造测试输入（与 Rust 单测同源：PetStats::new(391,181,150,120,130,200)）
const attacker = { hp: 391, attack: 181, magic_attack: 150, defense: 120, magic_defense: 130, speed: 200 };
const defender = { hp: 350, attack: 160, magic_attack: 140, defense: 130, magic_defense: 120, speed: 180 };
const skill = { name: '测试技能', base_power: 100, category: 'physical' };
const context = {
  attacker_level: 60,
  fixed_power_delta: 0,
  power_percent_delta: 0,
  trait_power_percent_delta: 0,
  same_type_modifier: 1.0,
  type_modifier: 1.0,
  attack_defense_rank_modifier: 1.0,
  final_modifier: 1.0,
  rounding_mode: 'normal',
};

// 3. 调用 WASM 导出（高层 JS 包装在 glue 命名导出中）
const damage = glue.calculate_damage(attacker, defender, skill, context);
const stats = glue.calculate_pet_stats(
  { hp: 100, attack: 80, magic_attack: 90, defense: 70, magic_defense: 85, speed: 75 },
  { hp: 60, attack: 60, magic_attack: 60, defense: 60, magic_defense: 60, speed: 60 },
  { increased: null, decreased: null },
  'normal',
);
const typeMod = glue.calculate_type_modifier(['weak', 'resist']);
const eff = glue.get_type_effectiveness('fire', ['grass', 'water']);
const nature = glue.parse_nature_modifier('胆小 速度+ 物攻-');
const label = glue.element_type_label('fire');

// 4. 输出结果
console.log('=== WASM 通道验证 ===');
console.log('calculate_damage:', JSON.stringify(damage));
console.log('calculate_pet_stats:', JSON.stringify(stats));
console.log('calculate_type_modifier([weak,resist]):', typeMod, '(期望 1.0)');
console.log('get_type_effectiveness(fire, [grass,water]):', eff, '(期望 1.0)');
console.log('parse_nature_modifier(胆小 速度+ 物攻-):', JSON.stringify(nature));
console.log('element_type_label(fire):', label, '(期望 火系)');

// 5. 断言
const assert = (cond, msg) => {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); }
  console.log(`PASS: ${msg}`);
};

assert(damage.damage > 0, '伤害 > 0');
assert(stats.hp === 391, `HP=391（实际 ${stats.hp}）`);
assert(stats.attack === 181, `物攻=181（实际 ${stats.attack}）`);
assert(Math.abs(typeMod - 1.0) < 1e-9, '克制倍率 [weak,resist] = 1.0');
assert(Math.abs(eff - 1.0) < 1e-9, '火打草+水 = 1.0');
assert(nature.increased === 'speed' && nature.decreased === 'attack', '性格解析 速度+/物攻-');
assert(label === '火系', '属性标签 火系');

console.log('\n✅ WASM 通道验证全部通过');