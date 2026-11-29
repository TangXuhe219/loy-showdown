// 滚雪球应对状态威力翻倍冒烟（2026-10-19）：加载 wasm 产物，构造 1v1 会话，
// 验证 battle_preview_skill_damages 的 counter_damage 明显高于正常伤害（官方文本：
// 应对状态本次技能威力翻倍）。运行：node verify_snowball_counter.mjs（core/wasm 目录）。
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const glue = await import(pathToFileURL(path.join(wasmDir, 'damage-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'damage-core_bg.wasm'));
glue.initSync({ module: bytes });

const snap = JSON.stringify({
  my: {
    pets: [{
      name: '乌拉塔',
      types: ['water'],
      hp: 400,
      attack: 110,
      magic_attack: 60,
      defense: 100,
      magic_defense: 90,
      speed: 120,
      skills: [{
        name: '滚雪球',
        power: 55,
        type: 'water',
        category: 'physical',
        priority: 0,
        energy_cost: 3,
        counter_type: 'counter_status',
      }],
    }],
  },
  enemy: {
    pets: [{
      name: '公平鸽',
      types: ['normal'],
      hp: 320,
      attack: 100,
      magic_attack: 60,
      defense: 100,
      magic_defense: 90,
      speed: 100,
      skills: [{
        name: '聚能',
        power: 0,
        type: 'normal',
        category: 'status',
        priority: 0,
        energy_cost: 0,
      }],
    }],
  },
});

glue.battle_start(snap, 'Free');
let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failed += 1;
};

const rows = JSON.parse(glue.battle_preview_skill_damages(0));
const row = rows.find((r) => r.name === '滚雪球');
check(!!row, 'preview 返回滚雪球行');
check(row?.counter_capable === true, '滚雪球 counter_capable=true（应对状态可呈现）');
check(typeof row?.counter_damage === 'number' && row.counter_damage > 0, `应对成功伤害 >0（${row?.counter_damage}）`);
check(
  typeof row?.damage === 'number' && row.counter_damage >= row.damage * 1.8,
  `应对成功伤害≥正常×1.8（正常 ${row?.damage} / 应对 ${row?.counter_damage}）`,
);
check(
  typeof row?.counter_hp_percent === 'number' && row.counter_hp_percent >= row.hp_percent * 1.8,
  `应对成功百分比≥正常×1.8（正常 ${row?.hp_percent}% / 应对 ${row?.counter_hp_percent}%）`,
);

// 2026-10-19 第二段：模拟悬浮助手 replace_runtime_skill 回写（视觉/协议真值通道）——
// 验证 counter_type / transmission 不再被 Default 丢弃（旧实现只映射 7 个基础字段）。
glue.battle_end();
const snap2 = JSON.parse(snap);
snap2.my.pets[0].skills = [{
  name: '撞击', power: 40, type: 'normal', category: 'physical', priority: 0, energy_cost: 1,
}];
glue.battle_start(JSON.stringify(snap2), 'Free');
const written = glue.replace_runtime_skill(0, 0, 0, JSON.stringify({
  name: '滚雪球',
  power: 55,
  type: 'water',
  category: 'physical',
  priority: 0,
  energy_cost: 3,
  counter_type: 'counter_status',
  transmission: 1,
}));
check(!!written, 'replace_runtime_skill 回写成功');
const rows2 = JSON.parse(glue.battle_preview_skill_damages(0));
const row2 = rows2.find((r) => r.name === '滚雪球');
check(row2?.counter_capable === true, '回写后滚雪球 counter_capable=true（counter_type 未丢）');
check(
  typeof row2?.damage === 'number' && row2.counter_damage >= row2.damage * 1.8,
  `回写后应对伤害仍翻倍（正常 ${row2?.damage} / 应对 ${row2?.counter_damage}）`,
);
const board = JSON.parse(glue.battle_skill_board('my', 0));
const boardRow = board?.skills?.find((r) => r.name === '滚雪球');
check(boardRow?.transmission === 1, '回写后传动值保留（械斗类传动号位不再丢失）');

glue.battle_end();
console.log(failed === 0 ? 'ALL PASS' : `FAILED ${failed}`);
process.exit(failed === 0 ? 0 : 1);
