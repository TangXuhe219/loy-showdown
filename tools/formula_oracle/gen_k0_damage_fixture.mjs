#!/usr/bin/env node
// k0 伤害公式 golden 夹具生成器（ADR-423 D5 · 公式 oracle 的「上游真值」）。
//
// 为什么是 JS 生成、Rust 只读快照：
//   游戏伤害公式的唯一可信来源是客户端 runtime.js L2734 的 `Xo`（同行 k0-damage.js
//   逐字照抄，含 Math.fround 精度链）。本脚本直接执行那份 JS 产出期望值，Rust 侧
//   `game_formula` 是它的忠实移植；对拍测试断言「移植 vs JS 快照」逐条 0 差异。
//   不把 JS 放进 CI 运行路径（node 非构建依赖），只把**快照 + 源文件 SHA-256** 入库。
//
// 复现：
//   node tools/formula_oracle/gen_k0_damage_fixture.mjs \
//     --k0 "temp_references/同行项目/电工/洛克PVP助手/洛克PVP助手/app/hud-compute/kernel/k0-damage.js" \
//     --out core/battle-core/tests/golden/k0_damage_parity.json
//
// 夹具口径：
//   - 只覆盖 `damage()` 本体（公式），不含 K3 克制表查询/取整外逻辑；
//   - 随机样本 + 边界样本，种子固定（可复现），每条带全部输入；
//   - `engineComparable=true` = 我方 `damage_core::calculate_damage` 能无损映射的子集
//     （单段/无 extra/无 uses/无攻防百分比/无额外乘区步骤/威力百分比非负）。
//     其余行只验移植保真度，不参与引擎差异统计（映射不了就不硬比，L1-019）。

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    out[key.slice(2)] = argv[i + 1];
    i += 1;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.k0 || !args.out) {
  console.error("用法: node gen_k0_damage_fixture.mjs --k0 <k0-damage.js> --out <fixture.json>");
  process.exit(2);
}

const k0Path = path.resolve(args.k0);
const outPath = path.resolve(args.out);
const sourceBytes = fs.readFileSync(k0Path);
const sourceSha256 = crypto.createHash("sha256").update(sourceBytes).digest("hex");

const k0 = require(k0Path);
if (!k0 || typeof k0.damage !== "function") {
  console.error("k0 模块未导出 damage()，拒绝生成");
  process.exit(2);
}

const SEED = 20261128;
const RANDOM_CASES = 3000;

/** mulberry32：小而稳定的确定性 PRNG（不依赖 node 版本）。 */
function makeRng(seed) {
  let state = seed >>> 0;
  return function rng() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

function defaults(overrides = {}) {
  return {
    attack: 300,
    defense: 250,
    power: 80,
    effectiveness: 1,
    stab: false,
    level: 60,
    flatPowerBonus: 0,
    effectivePowerPercent: 0,
    powerPercent: 0,
    attackModifierPercent: 0,
    defenseModifierPercent: 0,
    hitCount: 1,
    extraDamage: 0,
    uses: 1,
    displayMiscMultiplier: 1,
    attackerIndependentMultiplier: 1,
    defenderIndependentMultiplier: 1,
    damageMultiplierPercents: [],
    ...overrides,
  };
}

const boundaryInputs = [
  // 常规 PVP 量级
  defaults({ attack: 380, defense: 300, power: 80, effectiveness: 2, stab: true }),
  defaults({ attack: 380, defense: 300, power: 80, effectiveness: 0.5, stab: true }),
  defaults({ attack: 760, defense: 520, power: 120, effectiveness: 1, stab: false }),
  // 威力百分比：k0 先 floor 有效威力；我方引擎保留精确值（预期分歧点）
  defaults({ power: 45, effectivePowerPercent: 10 }),
  defaults({ power: 50, effectivePowerPercent: 15 }),
  defaults({ power: 150, effectivePowerPercent: 25 }),
  defaults({ power: 1, effectivePowerPercent: 100 }),
  // 负威力百分比：k0 走乘区步骤（h=max(0,y)），不缩威力
  defaults({ power: 80, effectivePowerPercent: -30 }),
  // 固定威力增减把 z 压到 <=0：k0 clamp 到 1；我方引擎返回 0（预期分歧点）
  defaults({ power: 20, flatPowerBonus: -50 }),
  defaults({ power: 0 }),
  defaults({ power: 1 }),
  // 极值属性 / 等级
  defaults({ attack: 1, defense: 1500, power: 1 }),
  defaults({ attack: 1500, defense: 1, power: 250 }),
  defaults({ level: 1 }),
  defaults({ level: 50 }),
  defaults({ level: 100 }),
  // 多段 / extra / uses / 独立乘区（只验移植）
  defaults({ hitCount: 2 }),
  defaults({ hitCount: 5, extraDamage: 13 }),
  defaults({ uses: 3 }),
  defaults({ displayMiscMultiplier: 1.1 }),
  defaults({ attackerIndependentMultiplier: 1.2 }),
  defaults({ defenderIndependentMultiplier: 0.85 }),
  defaults({ damageMultiplierPercents: [10, 20] }),
  defaults({ damageMultiplierPercents: [-30] }),
  // 攻/防百分比（k0 的 canonicalPercentValue；我方引擎无独立通道）
  defaults({ attackModifierPercent: 10 }),
  defaults({ defenseModifierPercent: -10 }),
];

/** 一行输入 → 调 JS 公式 → 完整期望值。 */
function evaluate(input) {
  const opts = {
    flatPowerBonus: input.flatPowerBonus,
    effectivePowerPercent: input.effectivePowerPercent,
    powerPercent: input.powerPercent,
    attackModifierPercent: input.attackModifierPercent,
    defenseModifierPercent: input.defenseModifierPercent,
    hitCount: input.hitCount,
    extraDamage: input.extraDamage,
    uses: input.uses,
    displayMiscMultiplier: input.displayMiscMultiplier,
    attackerIndependentMultiplier: input.attackerIndependentMultiplier,
    defenderIndependentMultiplier: input.defenderIndependentMultiplier,
    damageMultiplierPercents: input.damageMultiplierPercents,
    attackerLevel: input.level,
  };
  const result = k0.damage(
    input.attack,
    input.defense,
    input.power,
    input.effectiveness,
    input.stab,
    opts,
  );
  return {
    total: result.min,
    perHit: result.perHit,
    segmentDamages: result.segmentDamages,
    effectivePower: result.effectivePower,
    attack: result.attack,
    defense: result.defense,
  };
}

/** 我方 `damage_core::calculate_damage` 能否无损表达这一行。 */
function engineComparable(input) {
  return (
    input.attackModifierPercent === 0 &&
    input.defenseModifierPercent === 0 &&
    input.hitCount === 1 &&
    input.extraDamage === 0 &&
    input.uses === 1 &&
    input.damageMultiplierPercents.length === 0 &&
    input.powerPercent === 0 &&
    input.effectivePowerPercent >= 0 &&
    Number.isInteger(input.attack) &&
    Number.isInteger(input.defense) &&
    Number.isInteger(input.power) &&
    Number.isInteger(input.flatPowerBonus) &&
    input.attack >= 1 &&
    input.defense >= 1 &&
    input.power + input.flatPowerBonus >= 1 &&
    Number.isInteger(input.level) &&
    input.level >= 1
  );
}

const rng = makeRng(SEED);
const cases = new Map();

function addCase(input) {
  const evaluated = evaluate(input);
  const key = JSON.stringify(input);
  if (cases.has(key)) return;
  cases.set(key, {
    ...input,
    engineComparable: engineComparable(input),
    expected: evaluated,
  });
}

for (const input of boundaryInputs) addCase(input);

const attackPool = [1, 2, 50, 90, 150, 240, 380, 520, 760, 1000, 1500];
const defensePool = [1, 2, 50, 90, 150, 240, 380, 520, 760, 1000, 1500];
const powerPool = [0, 1, 2, 10, 20, 45, 60, 80, 100, 120, 150, 200, 250];
const effectivenessPool = [0, 0.25, 0.5, 1, 1.25, 2, 4];
const levelPool = [1, 50, 60, 100];
const flatPool = [-60, -20, 0, 10, 30, 80];
const effPctPool = [-30, 0, 5, 10, 15, 25, 50];
const powerPctPool = [-30, 0, 10, 20];

for (let i = 0; i < RANDOM_CASES; i += 1) {
  const level = pick(rng, levelPool);
  addCase(
    defaults({
      attack: rng() < 0.5 ? pick(rng, attackPool) : 1 + Math.floor(rng() * 1500),
      defense: rng() < 0.5 ? pick(rng, defensePool) : 1 + Math.floor(rng() * 1500),
      power: rng() < 0.6 ? pick(rng, powerPool) : Math.floor(rng() * 300),
      effectiveness: pick(rng, effectivenessPool),
      stab: rng() < 0.5,
      level,
      flatPowerBonus: pick(rng, flatPool),
      effectivePowerPercent: pick(rng, effPctPool),
      powerPercent: rng() < 0.8 ? 0 : pick(rng, powerPctPool),
      attackModifierPercent: rng() < 0.85 ? 0 : pick(rng, [-10, 0, 10, 20]),
      defenseModifierPercent: rng() < 0.85 ? 0 : pick(rng, [-10, 0, 10, 20]),
      hitCount: rng() < 0.8 ? 1 : pick(rng, [2, 3, 5]),
      extraDamage: rng() < 0.85 ? 0 : pick(rng, [7, 25, 60]),
      uses: rng() < 0.9 ? 1 : pick(rng, [2, 3]),
      displayMiscMultiplier: rng() < 0.85 ? 1 : pick(rng, [0.9, 1.1, 1.5]),
      attackerIndependentMultiplier: rng() < 0.9 ? 1 : pick(rng, [1.2, 0.8]),
      defenderIndependentMultiplier: rng() < 0.9 ? 1 : pick(rng, [0.85, 1.15]),
      damageMultiplierPercents: rng() < 0.9 ? [] : pick(rng, [[10], [-30], [10, 20]]),
    }),
  );
}

const ordered = [...cases.values()].sort((a, b) =>
  JSON.stringify(a) < JSON.stringify(b) ? -1 : 1,
);

const meta = {
  schema: "k0_damage_parity/v1",
  generated_at: "2026-11-28",
  generator: "tools/formula_oracle/gen_k0_damage_fixture.mjs",
  seed: SEED,
  random_cases_requested: RANDOM_CASES,
  case_count: ordered.length,
  engine_comparable_count: ordered.filter((c) => c.engineComparable).length,
  source: {
    file: "temp_references/同行项目/电工/洛克PVP助手/洛克PVP助手/app/hud-compute/kernel/k0-damage.js",
    sha256: sourceSha256,
    module_revision: k0.SOURCE_REVISION,
    source_location: k0.SOURCE_LOCATION,
    note: "k0-damage.js 头注：逐字照抄游戏客户端 runtime.js L2734 的 Xo（含 Math.fround 精度链）",
  },
  mapping_note:
    "engineComparable=true 的行可无损映射到 damage_core::calculate_damage（final_modifier = displayMisc*atkInd*defInd；same_type_modifier=1.25 或 1；type_modifier=effectiveness；fixed_power_delta=flatPowerBonus；power_percent_delta=effectivePowerPercent/100；trait_power_percent_delta=0）",
};

const lines = [
  "{",
  ...Object.entries(meta).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`),
  '  "cases": [',
  ordered.map((c) => `    ${JSON.stringify(c)}`).join(",\n"),
  "  ]",
  "}",
  "",
];
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, lines.join("\n"), "utf8");

console.error(
  `[k0-fixture] cases=${ordered.length} engine_comparable=${meta.engine_comparable_count} sha256=${sourceSha256.slice(0, 12)} -> ${outPath}`,
);
