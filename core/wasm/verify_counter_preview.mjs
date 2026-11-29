// 听桥/硬门反击伤害预览冒烟（2026-10-19）：加载 wasm 产物，验证
// battle_preview_counter_damage 返回与实时结算同口径的伤害范围。
// 运行：node verify_counter_preview.mjs（core/wasm 目录下）
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');

const glue = await import(pathToFileURL(path.join(wasmDir, 'damage-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'damage-core_bg.wasm'));
glue.initSync({ module: bytes });

const snap = JSON.stringify({
  my: { pets: [{
    name: '我方测试', types: ['grass'], hp: 300,
    attack: 110, magic_attack: 60, defense: 100, magic_defense: 90, speed: 95,
    skills: [{ name: '藤鞭', power: 90, type: 'grass', category: 'physical', energy_cost: 4 }],
  }] },
  enemy: { pets: [{
    name: '敌方测试', types: ['fighting'], hp: 320,
    attack: 120, magic_attack: 70, defense: 105, magic_defense: 85, speed: 80,
    skills: [{ name: '冲拳', power: 90, type: 'fighting', category: 'physical', energy_cost: 4 }],
  }] },
});

glue.battle_start(snap, 'Free');

let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failed += 1;
};

// 敌方携带听桥应对我方 90 威力技能 → 敌方作为攻击方反击我方。
const byEnemy = JSON.parse(glue.battle_preview_counter_damage(1, 90));
check(!!byEnemy, '敌方反击预览返回 JSON');
for (const k of ['damage', 'damage_min', 'damage_max', 'hp_percent', 'hp_percent_min', 'hp_percent_max']) {
  check(typeof byEnemy?.[k] === 'number', `敌方反击含数值字段 ${k}`);
}
check(byEnemy.damage > 0, `敌方反击伤害 > 0（${byEnemy.damage}）`);
check(byEnemy.damage_min <= byEnemy.damage && byEnemy.damage <= byEnemy.damage_max, '敌方反击范围包住最可能值');
check(byEnemy.hp_percent > 0 && byEnemy.hp_percent <= 100, '敌方反击百分比在 0~100');

// 我方携带听桥应对敌方 90 威力技能 → 我方作为攻击方反击敌方。
const byMe = JSON.parse(glue.battle_preview_counter_damage(0, 90));
check(!!byMe, '我方反击预览返回 JSON');
check(byMe.damage > 0, `我方反击伤害 > 0（${byMe.damage}）`);
check(byMe.damage_min <= byMe.damage && byMe.damage <= byMe.damage_max, '我方反击范围包住最可能值');

// 非法威力 → null（调用方按「无预览」降级）。
check(glue.battle_preview_counter_damage(0, 0) === 'null', '威力 0 返回 null');

glue.battle_end();
console.log(failed === 0 ? 'ALL PASS' : `FAILED ${failed}`);
process.exit(failed === 0 ? 0 : 1);
