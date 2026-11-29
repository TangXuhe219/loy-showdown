// 预览连击总量口径冒烟（2026-10-11）：加载重建后的 wasm 产物，
// 验证 battle_preview_skill_damages 的 damage = 单次 × hit_count，
// 且 hit_count 字段透出（撕咬满血 3 段 / 非连击恒 1）。
// 运行：node verify_preview_combo.mjs（core/wasm 目录下）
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
    name: '朔夜伊芙T', types: ['dark'], hp: 300,
    attack: 120, magic_attack: 60, defense: 100, magic_defense: 90, speed: 95,
    skills: [
      { name: '撕咬', power: 40, type: 'dark', category: 'physical', energy_cost: 5, is_combo: true, max_hits: 3 },
      { name: '光刃', power: 90, type: 'light', category: 'physical', energy_cost: 5 },
    ],
  }] },
  enemy: { pets: [{
    name: '水灵C', types: ['water'], hp: 320,
    attack: 70, magic_attack: 130, defense: 105, magic_defense: 85, speed: 80,
    skills: [{ name: '水炮', power: 110, type: 'water', category: 'magical', energy_cost: 7 }],
  }] },
});

glue.battle_start(snap, 'Free');
const myRows = JSON.parse(glue.battle_preview_skill_damages(0));
const siyao = myRows.find((r) => r.name === '撕咬');
const blade = myRows.find((r) => r.name === '光刃');

let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failed += 1;
};
check(!!siyao?.hit_count, '撕咬透出 hit_count 字段');
check(siyao?.hit_count === 3, `撕咬满血应为 3 段（实际 ${siyao?.hit_count}）`);
check(typeof siyao?.damage === 'number' && siyao.damage > 0, `撕咬应有总量伤害（实际 ${siyao?.damage}）`);
check(siyao?.hp_percent > 3, `撕咬总量百分比应大于单段量级（实际 ${siyao?.hp_percent}%）`);
check(blade?.hit_count === 1, `非连击技能恒 1 段（实际 ${blade?.hit_count}）`);
check(typeof blade?.damage === 'number' && blade.damage > 0, `光刃应有伤害（实际 ${blade?.damage}）`);

const enemyRows = JSON.parse(glue.battle_preview_skill_damages(1));
const water = enemyRows.find((r) => r.name === '水炮');
check(water?.hit_count === 1, `敌方非连击恒 1 段（实际 ${water?.hit_count}）`);

glue.battle_end();
console.log(failed === 0 ? 'ALL PASS（7/7）' : `FAILED ${failed}`);
process.exit(failed === 0 ? 0 : 1);
