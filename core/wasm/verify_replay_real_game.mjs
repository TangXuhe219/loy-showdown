// Loy Showdown · **真实局回放验证**（ADR-132 P2 真实局 fixture 起步；F-102/P1 之后的引擎保真度验收）
//
// 用途：把 2026-10-16 08:10 实机局（日志抽取 fixture）逐回合回放进**真实 wasm 引擎**，断言
// 「引擎推进 == 协议回合」「出战位/阵亡 == 场上真值」——即 P1 收束驱动 + 覆写校准的目标不变量。
// 与冒烟（桩 wasm）互补：这是**不桩引擎**的保真度测试（用户 2026-10-16 口径）。
//
// 运行：node core/wasm/verify_replay_real_game.mjs（wasm 产物须已 build.ps1 部署）
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
glue.initSync({ module: readFileSync(path.join(wasmDir, 'battle-core_bg.wasm')) });

const fx = JSON.parse(readFileSync(path.join(__dirname, 'fixtures/replay_20261016_0810.json'), 'utf-8'));
// 图鉴类型（缺命中 = normal，仅影响伤害量级，不影响不变量断言）
const catalog = JSON.parse(readFileSync(path.resolve(__dirname, '../../desktop/web/packages/web-app/public/data/pets.json'), 'utf-8'));
const formByName = new Map();
for (const f of catalog.pets) for (const fm of f.forms) if (!formByName.has(fm.pet_name)) formByName.set(fm.pet_name, fm);
const skill = (name) => ({ name, power: name === '撞击' ? 40 : 60, type: 'normal', category: 'physical', priority: 0, energy_cost: 2, max_hits: 1 });

// 收集每只实际用过的技能（回放索引映射用）
const usedByPet = new Map();
for (const acts of Object.values(fx.rounds)) {
  for (const a of acts) {
    const m = a.match(/(?:我方|敌方)(\S+) 使用了【(.+?)】/);
    if (m) usedByPet.set(m[1], [...(usedByPet.get(m[1]) ?? []), m[2]]);
  }
}
const mkPet = (name) => {
  const fm = formByName.get(name);
  const skills = [...new Set(usedByPet.get(name) ?? [])].slice(0, 4).map(skill);
  if (skills.length === 0) skills.push(skill('撞击'));
  return {
    name, types: [fm?.primary_type ?? 'normal', fm?.secondary_type].filter(Boolean),
    hp: fm?.base_stats?.hp ?? 300, level: 100, skills,
    attack: fm?.base_stats?.attack ?? 100, magic_attack: fm?.base_stats?.magic_attack ?? 100,
    defense: fm?.base_stats?.defense ?? 100, magic_defense: fm?.base_stats?.magic_defense ?? 100,
    speed: fm?.base_stats?.speed ?? 100,
  };
};
const snap = { my: { pets: fx.roster.my.map(mkPet) }, enemy: { pets: fx.roster.enemy.map(mkPet) } };
let engineFull = JSON.parse(glue.battle_start(JSON.stringify(snap), 'Standard')); // 全量快照（skills/current_idx）
const readField = () => JSON.parse(glue.battle_read_field_state()); // 注入后新鲜读面（hp/fainted/currentIdx）

const actOf = (side, text) => {
  const st = engineFull;
  const sideIdx = side === 'my' ? 0 : 1;
  const cur = st.sides[sideIdx].pets[st.sides[sideIdx].current_idx];
  const sk = text?.match(/使用了【(.+?)】/);
  if (sk) {
    const i = cur.skills.findIndex((x) => x.name === sk[1]);
    return i >= 0 ? { type: 'use_skill', skill_index: i, use_resonance: false } : { type: 'resonance_only' };
  }
  const sw = text?.match(/→\s*(.+?)（换人/);
  if (sw) {
    const i = st.sides[sideIdx].pets.findIndex((pp, idx) => idx !== st.sides[sideIdx].current_idx && !pp.fainted && pp.name === sw[1].trim());
    return i >= 0 ? { type: 'switch_pet', pet_index: i, use_resonance: false } : { type: 'resonance_only' };
  }
  return { type: 'resonance_only' };
};

const rounds = Object.entries(fx.rounds).map(([n, acts]) => ({ n: Number(n), acts }));
const cards = new Map(Object.entries(fx.cards).map(([k, v]) => [Number(k), v]));
/** 逐回合阵亡集合（fixture 带 atRound——**只标已死的**；全局标死=旧 bug，前段宠物被提前判亡）。 */
const deadUpTo = (r) => new Set(fx.deaths.filter((d) => (d.atRound ?? 0) <= r).map((d) => d.name));
let pass = 0, fail = 0;
const check = (ok, msg) => { if (ok) pass += 1; else { fail += 1; console.log('  ✗', msg); } };

for (const r of rounds) {
  const isAct = (a) => a.includes('使用了') || a.includes('换人');
  const myText = r.acts.find((a) => a.startsWith('我方') && isAct(a));
  const enText = r.acts.find((a) => a.startsWith('敌方') && isAct(a));
  engineFull = JSON.parse(glue.battle_step_both(JSON.stringify(actOf('my', myText)), JSON.stringify(actOf('enemy', enText))));
  // pending 自愈（与 poller stepEngineBoth 同序；简化=取首个候选）
  for (let i = 0; i < 4; i += 1) {
    const p = engineFull.pending_switch ?? null;
    const pe = engineFull.pending_evolution_direction ?? null;
    const ps = engineFull.pending_skill_reselect ?? null;
    if (p?.alive?.length) engineFull = JSON.parse(glue.battle_resolve_switch(p.alive[0]));
    else if (ps) engineFull = JSON.parse(glue.battle_resolve_skill_reselect(ps.side_idx ?? 0, 0));
    else if (pe) engineFull = JSON.parse(glue.battle_resolve_evolution(pe.side_idx ?? 0, 0));
    else break;
  }
  const card = cards.get(r.n + 1) ?? cards.get(r.n);
  const deadSet = deadUpTo(r.n);
  const rows = (side, activeName, hp, hpMax) => {
    const list = fx.roster[side].map((nm) => ({ name: nm, hp: -1, hpMax: -1, fainted: deadSet.has(nm) }));
    const hit = list.find((x) => x.name === activeName);
    if (hit) { hit.hp = hp; hit.hpMax = hpMax; }
    return list;
  };
  if (card) {
    glue.battle_apply_protocol_truth(JSON.stringify({
      myIndex: 0,
      sides: { my: rows('my', card.myActive, card.myHp, card.myMax), enemy: rows('enemy', card.enemyActive, card.enemyHp, card.enemyMax) },
      activeNames: { my: card.myActive, enemy: card.enemyActive },
    }));
  }
  const after = readField();
  if (card) {
    const sIdxM = after.sides[0], sIdxE = after.sides[1];
    const myCur = sIdxM.pets[sIdxM.currentIdx]?.name;
    const enCur = sIdxE.pets[sIdxE.currentIdx]?.name;
    check(myCur === card.myActive, `R${r.n} 我出战 引擎=${myCur} 卡面=${card.myActive}`);
    check(enCur === card.enemyActive, `R${r.n} 敌出战 引擎=${enCur} 卡面=${card.enemyActive}`);
    check(sIdxM.pets.filter((p) => p.fainted).length === card.myFaintCount, `R${r.n} 我阵亡数 引擎=${sIdxM.pets.filter((p) => p.fainted).length} 卡面=${card.myFaintCount}`);
    check(sIdxE.pets.filter((p) => p.fainted).length === card.enemyFaintCount, `R${r.n} 敌阵亡数 引擎=${sIdxE.pets.filter((p) => p.fainted).length} 卡面=${card.enemyFaintCount}`);
    // ADR-132 P1 **反向重置断言**（本轮新增）：覆写后「阵亡集合」必须 == 协议逐回合真值集合
    //——引擎仿真致死的宠（现实存活）必须被覆写**复活计活**（当前局面协议权威；覆写不碰结算规则）。
    const expectM = new Set(fx.roster.my.filter((n) => deadSet.has(n)));
    const expectE = new Set(fx.roster.enemy.filter((n) => deadSet.has(n)));
    const actM = new Set(sIdxM.pets.filter((p) => p.fainted).map((p) => p.name));
    const actE = new Set(sIdxE.pets.filter((p) => p.fainted).map((p) => p.name));
    const eq = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
    check(eq(actM, expectM), `R${r.n} 我阵亡集合 引擎=[${[...actM]}] 协议=[${[...expectM]}]（覆写反向重置）`);
    check(eq(actE, expectE), `R${r.n} 敌阵亡集合 引擎=[${[...actE]}] 协议=[${[...expectE]}]（覆写反向重置）`);
  }
  console.log(`R${r.n}: 我=${after.sides[0].pets[after.sides[0].currentIdx]?.name}(HP ${after.sides[0].pets[after.sides[0].currentIdx]?.hp}) 敌=${after.sides[1].pets[after.sides[1].currentIdx]?.name}(HP ${after.sides[1].pets[after.sides[1].currentIdx]?.hp})`);
}
console.log(`
verify_replay_real_game: ${pass} 断言过 / ${fail} 失败（回放 ${rounds.length} 回合）`);
if (fail > 0) process.exitCode = 1;
