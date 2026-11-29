// Loy Showdown · 公式 v2 新导出验证（Node 冒烟，2026-10-25）
//
// 验证本批新增三个 wasm 导出的端到端行为：
// 1. cultivation_rules：培养域常量（PVP 等级/突破带/个体域/成长表）
// 2. calculate_pet_stats_at：培养参数化属性计算（原始个体 0~10 口径）
// 3. infer_wild_nature：PVE 野怪性格推算（真值回路）
//
// 运行：node verify_formula_v2.mjs（需在 core/wasm 目录下）

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmDir = path.resolve(__dirname, '../../desktop/web/packages/web-app/public/wasm');

const glue = await import(pathToFileURL(path.join(wasmDir, 'damage-core.js')).href);
const bytes = readFileSync(path.join(wasmDir, 'damage-core_bg.wasm'));
glue.initSync({ module: bytes });

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`PASS: ${name}`);
  else {
    failed++;
    console.error(`FAIL: ${name} ${detail}`);
  }
}

// ── 1. cultivation_rules ──
const rules = glue.cultivation_rules();
check('cultivation_rules.pvp_level = 60', rules.pvp_level === 60);
check('cultivation_rules.raw_iv_values = [0,7,8,9,10]', JSON.stringify(rules.raw_iv_values) === '[0,7,8,9,10]');
check(
  'cultivation_rules 上限：8 星 / 成长 80 / 9 项门槛',
  rules.max_breakthrough_stage === 8 &&
    rules.max_growth_level === 80 &&
    rules.growth_level_per_stage === 10 &&
    rules.stage_requirements.length === 9 &&
    rules.stage_requirements[8].stage === 8 &&
    rules.stage_requirements[8].min_grow_times === 80,
);
check(
  'cultivation_rules 无等级门槛（门槛表不含 min_level）',
  rules.stage_requirements.every((r) => !('min_level' in r) && !('max_level' in r)),
);
check('cultivation_rules.pvp_standard_stage = 5', rules.pvp_standard_stage === 5);
check('cultivation_rules.growth hp=20/other=10', rules.growth_per_stage.hp === 20 && rules.growth_per_stage.other === 10);
check('cultivation_rules.pvp_effective_iv_candidates', JSON.stringify(rules.pvp_effective_iv_candidates) === '[0,42,48,54,60]');

// ── 2. calculate_pet_stats_at ──
// L=60/5星/原始个体 7（公式个体 42）：非HP = (2R+42)×110/200+10 → ×1（中性）→ +50
const base = { hp: 300, attack: 250, magic_attack: 200, defense: 180, magic_defense: 170, speed: 220 };
const raw7 = { hp: 7, attack: 7, magic_attack: 7, defense: 7, magic_defense: 7, speed: 7 };
const neutral = { increased: null, decreased: null };
const st60 = glue.calculate_pet_stats_at(base, raw7, neutral, 60, 5, 'normal');
// HP = (600+42)×85/100+70 = 615.7 → 616 ×1 +100 = 716
check('calculate_pet_stats_at L60/5星/HP', st60.hp === 716, `实际 ${st60.hp}`);
// 物攻 = (500+42)×110/200+10 = 308.1 → 308 +50 = 358
check('calculate_pet_stats_at L60/5星/物攻', st60.attack === 358, `实际 ${st60.attack}`);
// 0星/L25/原始个体 7（公式个体 7）：HP = (600+7)×50/100+35 = 338.5 → UE4 取 338
const st25 = glue.calculate_pet_stats_at(base, raw7, neutral, 25, 0, 'normal');
check('calculate_pet_stats_at L25/0星/HP 恰.5 向下', st25.hp === 338, `实际 ${st25.hp}`);

// ── 3. infer_wild_nature（真值回路：速度↑/物攻↓ 野怪）──
const wildBase = { hp: 95, attack: 110, magic_attack: 70, defense: 90, magic_defense: 88, speed: 100 };
const truthRaw = { hp: 8, attack: 9, magic_attack: 0, defense: 7, magic_defense: 10, speed: 8 };
const truthNature = { increased: 'speed', decreased: 'attack' };
const wildLevel = 25;
const wildTruth = glue.calculate_pet_stats_at(wildBase, truthRaw, truthNature, wildLevel, 0, 'normal');
// 我方打野怪（60级物攻 400，威力90 本系物攻技）→ 观测伤害
const atkProbe = { hp: 1000, attack: 400, magic_attack: 1, defense: 1, magic_defense: 1, speed: 1 };
const skillCtx = { attacker_level: 60, fixed_power_delta: 0, power_percent_delta: 0, trait_power_percent_delta: 0, same_type_modifier: 1.25, type_modifier: 1.0, attack_defense_rank_modifier: 1.0, final_modifier: 1.0, rounding_mode: 'normal' };
const obs = glue.calculate_damage(atkProbe, wildTruth, { name: '测试技', base_power: 90, category: 'physical' }, skillCtx);
// 野怪打我方（威力90 本系物攻技，我方物防 200）
const defProbe = { hp: 1000, attack: 1, magic_attack: 1, defense: 200, magic_defense: 1, speed: 1 };
const wildCtx = { ...skillCtx, attacker_level: wildLevel };
const obsWild = glue.calculate_damage(wildTruth, defProbe, { name: '测试技', base_power: 90, category: 'physical' }, wildCtx);
const input = {
  wild_base: wildBase,
  wild_level: wildLevel,
  observations: [
    { kind: 'our_skill_damage', our_level: 60, our_offensive_stat: 400, skill: { name: '测试技', power: 90, category: 'physical', same_type: true, type_modifier: 1.0 }, observed_damage: obs.damage },
    { kind: 'wild_skill_damage', our_defensive_stat: 200, skill: { name: '测试技', power: 90, category: 'physical', same_type: true, type_modifier: 1.0 }, observed_damage: obsWild.damage },
    { kind: 'wild_hp_total', observed_hp: wildTruth.hp },
  ],
};
const out = glue.infer_wild_nature(input);
check('infer_wild_nature 无矛盾诊断', out.observation_diagnostics.length === 0, JSON.stringify(out.observation_diagnostics));
const truth = out.verdicts.find((v) => v.nature.increased === 'speed' && v.nature.decreased === 'attack');
check('infer_wild_nature 真值性格兼容', Boolean(truth?.compatible));
const opposite = out.verdicts.find((v) => v.nature.increased === 'attack' && v.nature.decreased === 'speed');
check('infer_wild_nature 相反性格被排除', opposite ? !opposite.compatible : false);
const compatCount = out.verdicts.filter((v) => v.compatible).length;
check('infer_wild_nature 多观测收窄（兼容 < 31）', compatCount < 31, `兼容 ${compatCount}`);

console.log(failed === 0 ? '\n✅ 公式 v2 新导出验证全部通过' : `\n❌ ${failed} 项失败`);
// ── 4. plan_nature_verification（2026-10-26 验证规划器）──
const rawZero = { hp: 0, attack: 0, magic_attack: 0, defense: 0, magic_defense: 0, speed: 0 };
const planner = glue.plan_nature_verification({
  wild_base: wildBase,
  wild_level: 30,
  target_nature: { increased: 'speed', decreased: 'attack' },
  candidates: [
    {
      id: 'too-fast',
      name: 'too-fast',
      base: { ...wildBase, speed: 200 },
      level: 60,
      breakthrough_stage: 5,
      growth_level: 50,
      nature: neutral,
      raw_ivs: rawZero,
      skills: [],
    },
    {
      id: 'in-window',
      name: 'in-window',
      base: { ...wildBase, speed: 11 },
      level: 60,
      breakthrough_stage: 5,
      growth_level: 50,
      nature: neutral,
      raw_ivs: { ...rawZero, speed: 10 },
      skills: [],
    },
  ],
});
check('plan_nature_verification 返回六维区间', planner.wild_ranges.length === 6);
const topRec = planner.recommendations[0];
check('plan_nature_verification 推荐窗口命中候选', topRec?.candidate_id === 'in-window', `实际 ${topRec?.candidate_id}`);
check('plan_nature_verification 覆盖速度↑', topRec?.covers_increased === true);
const speedPlan = topRec?.plans.find((p) => p.stat === 'speed');
check('plan_nature_verification 速度窗口 [95,108]', JSON.stringify(speedPlan?.our_speed_window) === '[95,108]', JSON.stringify(speedPlan?.our_speed_window));
check('plan_nature_verification 我方速度 105', topRec?.stats.speed === 105, `实际 ${topRec?.stats.speed}`);
check('plan_nature_verification 方法/降低项标记', speedPlan?.method === 'speed_ordering' && topRec?.covers_decreased === false);

process.exit(failed === 0 ? 0 : 1);
