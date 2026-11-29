// ADR-097 P1 · 反推链黄金向量冒烟（2026-10-11）
//
// 端到端验证六个免会话反推导出（正向→反推→提升→过滤→两极）：
//   1. 正向算伤（真值配置）→ 观测整数
//   2. reverse_attacker_stat_from_damage → 敌方进攻维候选（真值存活）
//   3. reverse_lift_solutions → 信念解集提升
//   4. reverse_defender_stat_from_damage + reverse_filter_solutions →
//      两正交观测联立 ⇒ 唯一真值性格（黄金断言）
//   5. reverse_speed_candidates（先手闭区间）+ 过滤真值存活
//   6. reverse_belief_extremes 两极区间包含真值；空信念 → null（矛盾不兜底）
//
// 运行：node verify_reverse_chain.mjs（core/wasm 目录下，需先 core/wasm/build.ps1）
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

// ── 场景：敌方配置「真值」（反推方不可见，仅供构造观测与校验存活） ──
const enemyBase = { hp: 100, attack: 120, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 };
const trueIvs = { hp: 20, attack: 31, magic_attack: 10, defense: 17, magic_defense: 12, speed: 25 };
const trueNature = { increased: 'attack', decreased: 'defense' };
const IV_MAX = 60;

const myStats = { hp: 350, attack: 160, magic_attack: 140, defense: 130, magic_defense: 120, speed: 180 };
const enemyTrue = glue.calculate_pet_stats(enemyBase, trueIvs, trueNature, 'normal');

const ctx = {
  attacker_level: 100, fixed_power_delta: 0, power_percent_delta: 0,
  trait_power_percent_delta: 0, same_type_modifier: 1.25, type_modifier: 1.0,
  attack_defense_rank_modifier: 1.0, final_modifier: 1.0, rounding_mode: 'normal',
};
const physSkill = { name: '观测技A', base_power: 90, category: 'physical' };

// ── ① 敌攻我：正向 → 观测 → 进攻维候选 ──
const observed = glue.calculate_damage(enemyTrue, myStats, physSkill, ctx).damage;
check(observed > 0, `正向观测伤害非零（${observed}）`);
const atkCands = glue.reverse_attacker_stat_from_damage(enemyBase, myStats, physSkill, ctx, observed, IV_MAX);
check(Array.isArray(atkCands) && atkCands.length > 0, `进攻维候选非空（${atkCands.length} 组）`);
check(
  atkCands.some((c) => c.iv === trueIvs.attack && c.direction === 'up'),
  `真值 (iv=${trueIvs.attack}, up) 存活于候选`,
);
const atkDirs = new Set(atkCands.map((c) => c.direction));
check(
  [...atkDirs].every((d) => ['up', 'neutral', 'down'].includes(d)),
  `候选方向均在合法三档内（${[...atkDirs].join(',')}；观测精度高时仅真值方向可复现）`,
);

// ── ② 提升：单维候选 → 整只信念解集 ──
// 期望解数由方向集合推导（31 种合法性格 = inc=attack 5 + dec=attack 5 + 不含 attack 21+中性）：
// 出现的方向各自贡献其性格数（每性格对单维恰有一档修正，方向互斥不重复计数）。
const NATURE_COUNT_BY_DIR = { up: 5, neutral: 21, down: 5 };
const expectedLift = [...atkDirs].reduce((sum, d) => sum + NATURE_COUNT_BY_DIR[d], 0);
const lifted = glue.reverse_lift_solutions('attack', atkCands, IV_MAX);
check(
  lifted.length === expectedLift,
  `提升解数 = 方向集合推导值 ${expectedLift}（实际 ${lifted.length}）`,
);
check(
  lifted.some((s) => s.nature.increased === 'attack' && s.nature.decreased === 'defense'),
  '提升后真值性格在解集中',
);
check(
  lifted.every((s) => s.per_stat_ivs.length === 6),
  '每解 per_stat_ivs 固定 6 维（STAT_ORDER 同序）',
);

// ── ③ 我攻敌：防御维候选 + 联立过滤 ⇒ 唯一真值性格（黄金） ──
const myPhysSkill = { name: '观测技B', base_power: 110, category: 'physical' };
const observed2 = glue.calculate_damage(myStats, enemyTrue, myPhysSkill, ctx).damage;
const defCands = glue.reverse_defender_stat_from_damage(myStats, enemyBase, myPhysSkill, ctx, observed2, IV_MAX);
check(
  defCands.some((c) => c.iv === trueIvs.defense && c.direction === 'down'),
  `防御维真值 (iv=${trueIvs.defense}, down) 存活`,
);
const filtered = glue.reverse_filter_solutions(lifted, 'defense', defCands);
check(filtered.length === 1, `attack=up ∩ defense=down ⇒ 唯一性格（实际 ${filtered.length}）`);
if (filtered.length === 1) {
  const sol = filtered[0];
  check(
    sol.nature.increased === 'attack' && sol.nature.decreased === 'defense',
    `唯一解即真值性格（${sol.nature.increased}+/${sol.nature.decreased}-）`,
  );
  check(
    sol.per_stat_ivs[1].includes(trueIvs.attack) && sol.per_stat_ivs[3].includes(trueIvs.defense),
    `解的 attack/defense 可行个体值含真值（attack ${sol.per_stat_ivs[1].length} 个 / defense ${sol.per_stat_ivs[3].length} 个）`,
  );
}

// ── ④ 先手闭区间：敌先手 ⇒ 敌速 ≥ 我速（含同速随机） ──
const ourSpeed = enemyTrue.speed; // 同速：敌先手成立（随机序不可区分）
const spdCands = glue.reverse_speed_candidates(enemyBase.speed, ourSpeed, 'enemy_first', 'normal', IV_MAX);
check(
  spdCands.some((c) => c.iv === trueIvs.speed && c.direction === 'neutral'),
  `速度维真值 (iv=${trueIvs.speed}, neutral) 存活（同速闭区间语义）`,
);
const filtered2 = glue.reverse_filter_solutions(filtered, 'speed', spdCands);
check(
  filtered2.length === 1 && filtered2[0].per_stat_ivs[5].includes(trueIvs.speed),
  '速度观测过滤后真值解仍存活且 speed 维含真值 iv',
);
check(
  filtered2[0].per_stat_ivs[5].every((iv) => iv >= trueIvs.speed),
  `敌先手 ⇒ speed 可行 iv 收窄为 ≥ 真值速度 iv（闭区间）`,
);

// ── ⑤ 两极区间：包含真值六维 ──
const ext = glue.reverse_belief_extremes(enemyBase, filtered2, 'normal');
check(!!ext && !!ext.min && !!ext.max, '非空信念出两极区间');
if (ext) {
  check(
    ext.min.attack <= enemyTrue.attack && enemyTrue.attack <= ext.max.attack,
    `attack 真值 ${enemyTrue.attack} ∈ [${ext.min.attack}, ${ext.max.attack}]`,
  );
  check(
    ext.min.defense <= enemyTrue.defense && enemyTrue.defense <= ext.max.defense,
    `defense 真值 ${enemyTrue.defense} ∈ [${ext.min.defense}, ${ext.max.defense}]`,
  );
  check(ext.min.hp <= ext.max.hp && ext.min.speed <= ext.max.speed, '两极区间自洽（min ≤ max）');
}

// ── ⑥ 矛盾口径：观测矛盾 → 空候选/空解集 → 两极 null（禁兜底） ──
const impossible = glue.reverse_attacker_stat_from_damage(
  enemyBase, myStats, physSkill, ctx, 1, IV_MAX,
);
check(Array.isArray(impossible) && impossible.length === 0, '不可复现观测 → 空候选（无兜底）');
const extEmpty = glue.reverse_belief_extremes(enemyBase, [], 'normal');
check(extEmpty === null || extEmpty === undefined, '空信念两极 → null（调用方留痕，禁兜底值）');

// ── ⑦ 入参语义错误必须显式报错（观测方向/维度名不可兜错） ──
let threwOrdering = false;
try { glue.reverse_speed_candidates(100, 150, 'bogus', 'normal', 60); } catch { threwOrdering = true; }
check(threwOrdering, "未知 ordering（应报错非兜底）");
let threwStat = false;
try { glue.reverse_lift_solutions('bogus', [], 60); } catch { threwStat = true; }
check(threwStat, '未知 stat 名应报错');

console.log(failed === 0 ? 'ALL PASS' : `FAILED ${failed}`);
process.exit(failed === 0 ? 0 : 1);
