// ADR-097 P2 · 会话信念层端到端冒烟（2026-10-11）
//
// 用「真值配置正向算出的伤害」当观测，走完整会话链：
//   battle_start（敌 base_stats 注入）→ 预览取观测（同正向模型）
//   → battle_observe_enemy_event ①敌攻我 ②我攻敌 → battle_enemy_belief_summary
// 断言：两正交观测唯一钉死敌方性格、两极含真值、矛盾保留旧信念、拒收计数、新局复位。
//
// 运行：node verify_belief_session.mjs（core/wasm 目录下，需先 core/wasm/build.ps1）
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');

const glue = await import(pathToFileURL(path.join(wasmDir, 'damage-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'damage-core_bg.wasm'));
glue.initSync({ module: bytes });

let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failed += 1;
};

// 敌方真值：base 100/120/100/100/100/100，IV(20,31,10,17,12,25)，性格 物攻+/防御-
const base = { hp: 100, attack: 120, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 };
const ivs = { hp: 20, attack: 31, magic_attack: 10, defense: 17, magic_defense: 12, speed: 25 };
const nature = { increased: 'attack', decreased: 'defense' };
const truth = glue.calculate_pet_stats(base, ivs, nature, 'normal');

const snap = JSON.stringify({
  my: { pets: [{
    name: '迪莫A', types: ['light'], hp: 350,
    attack: 160, magic_attack: 140, defense: 130, magic_defense: 120, speed: 180,
    skills: [{ name: '光刃', power: 110, type: 'light', category: 'physical', energy_cost: 5 }],
  }] },
  enemy: { pets: [{
    name: '敌T', types: ['water'], hp: truth.hp,
    attack: truth.attack, magic_attack: truth.magic_attack,
    defense: truth.defense, magic_defense: truth.magic_defense, speed: truth.speed,
    nature_name: '固执 物攻+ 魔攻-',
    base_stats: base,
    skills: [{ name: '水刃', power: 90, type: 'water', category: 'physical', energy_cost: 7 }],
  }] },
});

glue.battle_start(snap, 'Free');

// ① 敌攻我：观测 = 敌方预览总量（同一正向模型）
const enemyRows = JSON.parse(glue.battle_preview_skill_damages(1));
const obs1 = enemyRows.find((r) => r.name === '水刃').damage;
check(obs1 > 0, `敌方预览伤害非零（${obs1}）`);
const r1 = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'attacker',
  skill_name: '水刃', observed_damage: obs1,
})));
check(r1.status === 'applied', `观测①生效（status=${r1.status}）`);
check(r1.belief.solution_count > 1, `观测①后多解（${r1.belief.solution_count}）`);

// ② 我攻敌：正交维（物攻 ∩ 防御）⇒ 唯一性格
const myRows = JSON.parse(glue.battle_preview_skill_damages(0));
const obs2 = myRows.find((r) => r.name === '光刃').damage;
const r2 = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'defender',
  skill_name: '光刃', observed_damage: obs2,
})));
check(r2.status === 'applied', `观测②生效（status=${r2.status}）`);
check(r2.belief.solution_count === 1, `两正交观测唯一钉死（${r2.belief.solution_count}）`);

// ③ 信念读取：两极含真值
const s = JSON.parse(glue.battle_enemy_belief_summary(1, 0));
check(s.has_belief === true && s.applied === 2, `summary 对账（applied=${s.applied}）`);
check(
  s.extremes.min.attack <= truth.attack && truth.attack <= s.extremes.max.attack
    && s.extremes.min.defense <= truth.defense && truth.defense <= s.extremes.max.defense,
  `两极含真值（attack ∈ [${s.extremes.min.attack}, ${s.extremes.max.attack}]，defense ∈ [${s.extremes.min.defense}, ${s.extremes.max.defense}]）`,
);

// ④ 矛盾：保留旧信念 + 计数
const rBad = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'attacker',
  skill_name: '水刃', observed_damage: 1,
})));
check(rBad.status === 'contradiction', `不可复现观测计矛盾（status=${rBad.status}）`);
check(
  rBad.belief.solution_count === 1 && rBad.belief.contradictions === 1,
  `矛盾后保留旧信念（count=${rBad.belief.solution_count}，contradictions=${rBad.belief.contradictions}）`,
);

// ⑤ 拒收：连击不整除
const rRej = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'attacker',
  skill_name: '水刃', observed_damage: 100, hit_count: 3,
})));
check(rRej.status === 'rejected' && rRej.reason.includes('divisible'), `不整除拒收（${rRej.reason}）`);

// ⑥ 先手通道：敌先手（同速闭区间）→ speed 维收窄且真值存活
const rSpd = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
  type: 'speed', side: 1, pet_slot: 0, ordering: 'enemy_first', our_speed: truth.speed,
})));
check(rSpd.status === 'applied', `先手观测生效（status=${rSpd.status}）`);
check(
  s.extremes.min.speed <= truth.speed && truth.speed <= s.extremes.max.speed,
  'speed 真值仍在区间（闭区间语义）',
);

// ⑥b P4：our_speed 缺省 ⇒ Rust 从会话我方出战有效速度派生（敌同速 ⇒ 敌先手成立，
// 我方速度 = truth.speed 同值 ⇒ 与显式传参同收窄效果）
const rSpd2 = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
  type: 'speed', side: 1, pet_slot: 0, ordering: 'enemy_first',
})));
check(
  rSpd2.status === 'applied' && rSpd2.belief.applied === (rSpd.belief.applied + 1),
  `派生 our_speed 先手观测生效（applied=${rSpd2.belief?.applied}）`,
);

// ⑦ 新局复位
glue.battle_end();
glue.battle_start(snap, 'Free');
const s2 = JSON.parse(glue.battle_enemy_belief_summary(1, 0));
check(s2.has_belief === false && s2.applied === 0, '新会话信念复位（禁跨局残留）');
glue.battle_end();

// ⑧ P3：预览区间随信念收窄——观测后（会话内重打观测①②③）min/max 用信念两极
glue.battle_start(snap, 'Free');
const rows0 = JSON.parse(glue.battle_preview_skill_damages(0));
const w0 = rows0[0].hp_percent_max - rows0[0].hp_percent_min;
glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'attacker',
  skill_name: '水刃', observed_damage: obs1,
}));
glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'defender',
  skill_name: '光刃', observed_damage: obs2,
}));
glue.battle_observe_enemy_event(JSON.stringify({
  type: 'totals', side: 1, pet_slot: 0,
  totals: truth,
}));
const rowsA = JSON.parse(glue.battle_preview_skill_damages(0));
const wA = rowsA[0].hp_percent_max - rowsA[0].hp_percent_min;
check(wA < w0, `P3 预览区间随信念收窄（${w0.toFixed(1)} → ${wA.toFixed(1)}）`);
check(
  rowsA[0].hp_percent_min === rowsA[0].hp_percent_max
    && rowsA[0].hp_percent_min === rowsA[0].hp_percent,
  `六维全钉死后预览单点 = most（${rowsA[0].hp_percent}%）`,
);
glue.battle_end();

// ⑨ ADR-112 防线4：撤回重放（观测台账语义）——reset 清空信念（计数归零），存活
// 观测按序重放后状态与「从未推过被撤回观测」一致。
glue.battle_start(snap, 'Free');
glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'attacker',
  skill_name: '水刃', observed_damage: obs1,
}));
glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'defender',
  skill_name: '光刃', observed_damage: obs2,
}));
const sPre = JSON.parse(glue.battle_enemy_belief_summary(1, 0));
check(sPre.applied === 2 && sPre.solution_count === 1, `撤回前两观测钉死（applied=${sPre.applied}）`);
const okReset = glue.battle_reset_enemy_beliefs();
check(okReset === true, 'reset_enemy_beliefs 成功（会话在）');
const sCleared = JSON.parse(glue.battle_enemy_belief_summary(1, 0));
check(
  sCleared.has_belief === false && sCleared.applied === 0 && sCleared.contradictions === 0,
  `reset 后信念清空（has_belief=${sCleared.has_belief}，applied=${sCleared.applied}）`,
);
// 只重放观测①（= 撤回观测②后的台账态）：应回到「多解」而非钉死
glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'attacker',
  skill_name: '水刃', observed_damage: obs1,
}));
const sReplay = JSON.parse(glue.battle_enemy_belief_summary(1, 0));
check(
  sReplay.applied === 1 && sReplay.solution_count > 1,
  `单条重放回到多解（applied=${sReplay.applied}，解=${sReplay.solution_count}）`,
);
// 再重放观测①+② 全量：回到钉死态（幂等重放一致性）
glue.battle_reset_enemy_beliefs();
glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'attacker',
  skill_name: '水刃', observed_damage: obs1,
}));
glue.battle_observe_enemy_event(JSON.stringify({
  type: 'damage', side: 1, pet_slot: 0, direction: 'defender',
  skill_name: '光刃', observed_damage: obs2,
}));
const sReplay2 = JSON.parse(glue.battle_enemy_belief_summary(1, 0));
check(
  sReplay2.applied === 2 && sReplay2.solution_count === 1,
  `全量重放回到钉死（applied=${sReplay2.applied}，解=${sReplay2.solution_count}）`,
);
// 无会话时 reset 报 false 不 panic
glue.battle_end();
check(glue.battle_reset_enemy_beliefs() === false, '无会话 reset 返回 false');

// ⑩ ADR-112 批：单维 totals（「生命加点固定」链）——只给 `{hp}` 不拒收、HP 维收窄
// + configs 出口（性格候选 + 逐维个体区间，用户口径「呈现实际加点配置」）。
glue.battle_start(snap, 'Free');
const rHp = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
  type: 'totals', side: 1, pet_slot: 0,
  totals: { hp: truth.hp },
})));
check(rHp.status === 'applied', `单维 totals {hp} 生效（status=${rHp.status}）`);
const sHp = JSON.parse(glue.battle_enemy_belief_summary(1, 0));
check(sHp.has_belief === true, '单维 totals 后信念成立');
check(sHp.configs != null && Array.isArray(sHp.configs.natures), 'configs 出口含 natures 数组');
check(
  sHp.configs != null && sHp.configs.iv_ranges != null && Array.isArray(sHp.configs.iv_ranges.hp),
  `configs.iv_ranges.hp = [lo,hi]（${JSON.stringify(sHp.configs?.iv_ranges?.hp)}）`,
);
check(
  Array.isArray(sHp.configs?.iv_ranges?.hp)
    && sHp.configs.iv_ranges.hp[0] <= ivs.hp && ivs.hp <= sHp.configs.iv_ranges.hp[1],
  'HP 个体真值在区间内（生命加点收窄）',
);
// 六维全给仍合法（部分字段是超集口径）
const rAll = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
  type: 'totals', side: 1, pet_slot: 0,
  totals: truth,
})));
check(rAll.status === 'applied' || rAll.status === 'contradiction', `六维 totals 仍可入链（${rAll.status}）`);
// 空 totals 拒收（一个正数都没有）
const rEmpty = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
  type: 'totals', side: 1, pet_slot: 0,
  totals: {},
})));
check(rEmpty.status === 'rejected', `空 totals 拒收（${rEmpty.reason}）`);
glue.battle_end();

console.log(failed === 0 ? 'ALL PASS' : `FAILED ${failed}`);
process.exit(failed === 0 ? 0 : 1);
