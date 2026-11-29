// Loy Showdown · 协议真值注入 v2 回归（2026-10-18）
//
// 覆盖（真实 wasm，不桩）：
// 1) 出战位「槽位/名字互证」——不一致时以协议名称为准（slotNameMismatch 计数）；
// 2) 湿润印记真状态注入（side.pos_mark=Wet）与撤销（被偷/消耗）；
// 3) 命格回正 + 假终局解冻（影子仿真自死扣穿命格 → winner 误置的恢复路径）。
//
// 运行：node core/wasm/verify_protocol_truth_v2.mjs（先 build.ps1）
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');
const glue = await import(pathToFileURL(path.join(wasmDir, 'battle-core.js')).href);
glue.initSync({ module: readFileSync(path.join(wasmDir, 'battle-core_bg.wasm')) });

const skill = (name, cost = 2) => ({
  name, power: name === '聚能' ? 0 : 60, type: 'normal', category: name === '聚能' ? 'status' : 'physical',
  priority: 0, energy_cost: cost, max_hits: 1,
});
const mkPet = (name) => ({
  name, types: ['normal'], hp: 300, level: 100,
  skills: [skill('撞击'), skill('聚能', 0)],
  attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100,
  // 信念链反解前提：base_stats（生产 toWasmPetForm 会发；测试桩须同形，否则
  // 观测恒 `enemy pet has no base_stats` 拒收）。
  base_stats: { hp: 300, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 },
});
let pass = 0;
let fail = 0;
const check = (ok, msg) => {
  if (ok) pass += 1;
  else { fail += 1; console.log('  ✗', msg); }
};
const rows = (names, extra = {}) => names.map((name) => ({ name, hp: 300, hpMax: 300, fainted: false, ...extra }));

// ── 用例 1：槽位 vs 名字互证（名字优先）────────────────────────────────────────
{
  const my = ['甲宠', '乙宠', '丙宠'];
  const enemy = ['敌一', '敌二', '敌三'];
  glue.battle_start(JSON.stringify({ my: { pets: my.map(mkPet) }, enemy: { pets: enemy.map(mkPet) } }), 'Standard');
  const receipt = JSON.parse(glue.battle_apply_protocol_truth(JSON.stringify({
    myIndex: 0,
    sides: { my: rows(my), enemy: rows(enemy) },
    // 槽位映射故意把 0 号槽指到 1 号位（模拟播种映射错位）
    slotMaps: { my: [1, 0, 2], enemy: [0, 1, 2] },
    activeSlots: { my: 0, enemy: 0 },
    activeNames: { my: '甲宠', enemy: '敌二' },
  })));
  const st = JSON.parse(glue.battle_read_field_state());
  check(st.sides[0].pets[st.sides[0].currentIdx]?.name === '甲宠', `我出战应=甲宠（名字优先），实际=${st.sides[0].pets[st.sides[0].currentIdx]?.name}`);
  check(st.sides[1].pets[st.sides[1].currentIdx]?.name === '敌二', `敌出战应=敌二（名字优先），实际=${st.sides[1].pets[st.sides[1].currentIdx]?.name}`);
  check(receipt.slotNameMismatch === 2, `slotNameMismatch 应=2，实际=${receipt.slotNameMismatch}`);
}

// ── 用例 2：湿润印记真状态（注入/撤销）────────────────────────────────────────
{
  const my = ['甲宠', '乙宠'];
  const enemy = ['敌一', '敌二'];
  glue.battle_start(JSON.stringify({ my: { pets: my.map(mkPet) }, enemy: { pets: enemy.map(mkPet) } }), 'Standard');
  const withMark = JSON.parse(glue.battle_apply_protocol_truth(JSON.stringify({
    myIndex: 0,
    sides: {
      my: [{ name: '甲宠', hp: 300, hpMax: 300, fainted: false, effects: [{ id: 20320070, stacks: 2 }] }, { name: '乙宠', hp: 300, hpMax: 300, fainted: false }],
      enemy: rows(enemy),
    },
  })));
  check(withMark.marksApplied >= 1, `印记注入回执 marksApplied 应≥1，实际=${withMark.marksApplied}`);
  let st = JSON.parse(glue.battle_read_field_state());
  check(String(st.sides[0].marks?.pos ?? '').includes('Wet'), `我侧主正印记应为 Wet，实际=${st.sides[0].marks?.pos}`);
  check(String(st.sides[0].marks?.pos ?? '').includes('2'), `湿润印记层数应为 2，实际=${st.sides[0].marks?.pos}`);
  // 被偷/消耗：协议不再有该印记 ⇒ 清
  const withoutMark = JSON.parse(glue.battle_apply_protocol_truth(JSON.stringify({
    myIndex: 0,
    sides: { my: rows(my), enemy: rows(enemy) },
  })));
  st = JSON.parse(glue.battle_read_field_state());
  check(!String(st.sides[0].marks?.pos ?? '').includes('Wet'), `协议无印记后应清除 Wet，实际=${st.sides[0].marks?.pos}`);
  check(withoutMark.marksApplied >= 1, '撤销也应计 marksApplied');
}

// ── 用例 3：命格回正 + 假终局解冻 ────────────────────────────────────────────
{
  const my = ['甲宠', '乙宠', '丙宠'];
  const enemy = ['敌一', '敌二', '敌三'];
  glue.battle_start(JSON.stringify({ my: { pets: my.map(mkPet) }, enemy: { pets: enemy.map(mkPet) } }), 'Standard');
  // 协议：我方全灭 ⇒ 引擎应记终局（命格随注入扣减）
  const dead = JSON.parse(glue.battle_apply_protocol_truth(JSON.stringify({
    myIndex: 0,
    sides: {
      my: rows(my).map((r) => ({ ...r, hp: 0, fainted: true })),
      enemy: rows(enemy),
    },
  })));
  check(dead.livesCorrected === 0 || typeof dead.livesCorrected === 'number', '回执应含 livesCorrected');
  let snap = JSON.parse(glue.battle_current_snapshot());
  check(snap.finished === true, `我方全灭后 finished 应=true，实际=${snap.finished}`);
  // 协议改判：我方复活/真值显示仍在打 ⇒ 命格回正 + winner 清除
  const revive = JSON.parse(glue.battle_apply_protocol_truth(JSON.stringify({
    myIndex: 0,
    sides: { my: rows(my), enemy: rows(enemy) },
  })));
  snap = JSON.parse(glue.battle_current_snapshot());
  check(snap.finished === false, `协议仍在打时应解冻 finished=false，实际=${snap.finished}`);
  check(revive.unfrozen >= 1, `unfrozen 回执应≥1，实际=${revive.unfrozen}`);
  check(revive.livesCorrected >= 1, `livesCorrected 回执应≥1，实际=${revive.livesCorrected}`);
  const stage = JSON.parse(glue.battle_read_field_state());
  check(!stage.sides[0].pets.some((p) => p.fainted), '协议改判存活后阵亡标记应按真值复位（反向重置）');
}

// ── 用例 4：信念观测「协议槽位 ≠ 引擎下标」按名定位（2026-10-18 乱打被拒根因）──
{
  const enemy = ['敌一', '敌二', '丙宠'];
  glue.battle_start(JSON.stringify({ my: { pets: ['甲宠', '乙宠'].map(mkPet) }, enemy: { pets: enemy.map(mkPet) } }), 'Standard');
  // 故意给错 slot（0=敌一），带 pet_name=丙宠（引擎下标 2）；丙宠携带「撞击」。
  const r = JSON.parse(glue.battle_observe_enemy_event(JSON.stringify({
    type: 'damage',
    side: 1,
    pet_slot: 0,
    pet_name: '丙宠',
    direction: 'attacker',
    skill_name: '撞击',
    observed_damage: 60,
    hit_count: 1,
  })));
  check(
    !String(r.reason ?? '').includes('skill not carried'),
    `按名定位后不应再报 skill not carried，实际=${r.reason ?? r.status}`,
  );
  const s0 = JSON.parse(glue.battle_enemy_belief_summary(1, 0));
  const s2 = JSON.parse(glue.battle_enemy_belief_summary(1, 2));
  check(s0.pet_name === '敌一' && s0.applied === 0 && s0.contradictions === 0, '错误槽位不应写入观测');
  check(s2.pet_name === '丙宠' && (s2.applied > 0 || s2.contradictions > 0), `丙宠槽应收到观测（applied/contradiction），实际=${s2.applied}/${s2.contradictions}`);
}

console.log(`verify_protocol_truth_v2: ${pass} 断言过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
