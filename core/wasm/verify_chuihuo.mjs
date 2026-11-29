// 吹火永久威力累积验证（2026-10-19）：使用前/后 preview 与技能面板 effectivePower
// 是否按官方「每次使用后本技能威力永久 +20」增长。运行：node verify_chuihuo.mjs。
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'battle-core_bg.wasm'));
glue.initSync({ module: bytes });

const snap = {
  my: {
    pets: [{
      name: '吹火测试',
      types: ['fire'],
      hp: 400,
      energy: 10,
      energy_cap: 10,
      attack: 120,
      magic_attack: 60,
      defense: 100,
      magic_defense: 90,
      speed: 120,
      skills: [{
        name: '吹火', power: 50, type: 'fire', category: 'physical', priority: 0, energy_cost: 2,
      }],
    }],
  },
  enemy: {
    pets: [{
      name: '木桩',
      types: ['normal'],
      hp: 800,
      energy: 10,
      energy_cap: 10,
      attack: 50,
      magic_attack: 50,
      defense: 100,
      magic_defense: 100,
      speed: 50,
      skills: [{
        name: '聚能', power: 0, type: 'normal', category: 'status', priority: 0, energy_cost: 0,
      }],
    }],
  },
};

let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failed += 1;
};

glue.battle_start(JSON.stringify(snap), 'Free');
const previewOf = () => {
  const rows = JSON.parse(glue.battle_preview_skill_damages(0));
  return rows.find((r) => r.name === '吹火');
};
const powerOf = () => {
  const board = JSON.parse(glue.battle_skill_board('my', 0));
  return board?.skills?.find((r) => r.name === '吹火');
};

const before = previewOf();
const beforePower = powerOf();
check(before?.power === 50, `初始面板威力 50（实际 ${before?.power}）`);
check(beforePower?.effectivePower === 50, `初始有效威力 50（实际 ${beforePower?.effectivePower}）`);

const action = JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false });
const enemyAction = JSON.stringify({ type: 'use_skill', skill_index: 0, use_resonance: false });
glue.battle_step_both(action, enemyAction);

const after = previewOf();
const afterPower = powerOf();
check(afterPower?.effectivePower === 70, `使用一次后有效威力 50→70（实际 ${afterPower?.effectivePower}）`);
check(afterPower?.power === 50, '基础威力仍 50（累积走 override，不篡改面板基础值）');
check(
  typeof after?.damage === 'number' && typeof before?.damage === 'number' && after.damage > before.damage,
  `使用一次后 preview 伤害增加（${before?.damage} → ${after?.damage}）`,
);

// 再用一次，累积 +40
glue.battle_step_both(action, enemyAction);
const after2Power = powerOf();
check(after2Power?.effectivePower === 90, `使用两次后有效威力 90（实际 ${after2Power?.effectivePower}）`);

glue.battle_end();
console.log(failed === 0 ? 'ALL PASS' : `FAILED ${failed}`);
process.exit(failed === 0 ? 0 : 1);
